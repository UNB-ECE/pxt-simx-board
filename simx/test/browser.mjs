// Headless browser integration checks for the Feature #937 UNB Dev Board panel.
//
// Covers the responsive single-scene SVG presentation, presentation-context
// and fenced-command contracts, conditional TT motor dock, illustrative wire
// anchors, independent SVG motor motion, resource/RAF bounds, fallback
// fixtures, legacy #875 LED/control mirroring and the #900 white presentation
// surface against the production build.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { preview } from "vite"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const EVIDENCE = path.resolve(process.env.EVIDENCE_DIR || path.join(ROOT, "test-artifacts"))
const CHANNEL = "unb-ece/pxt-unbdev-board"
const FRAME_ID = "sim-frame-panel"
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function loadPuppeteer() {
    const candidates = [
        process.env.PUPPETEER_MODULE,
        path.resolve(ROOT, "../../pxt-microbit/node_modules/puppeteer/lib/esm/puppeteer/puppeteer.js"),
        "puppeteer",
    ].filter(Boolean)
    for (const candidate of candidates) {
        try {
            const target = candidate.startsWith("/") ? pathToFileURL(candidate).href : candidate
            const mod = await import(target)
            return mod.default || mod
        } catch {
            // Try the next candidate.
        }
    }
    return null
}

async function findChrome(puppeteer) {
    if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH
    try {
        const executable = await puppeteer.executablePath()
        if (executable && fs.existsSync(executable)) return executable
    } catch {
        // Fall back to well-known local caches.
    }
    const cache = path.join(process.env.HOME || "", ".cache/puppeteer/chrome")
    if (fs.existsSync(cache)) {
        for (const version of fs.readdirSync(cache).sort().reverse()) {
            const candidate = path.join(cache, version, "chrome-linux64/chrome")
            if (fs.existsSync(candidate)) return candidate
        }
    }
    return undefined
}

const hostHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fff}
#simulators{width:100vw;height:100vh;position:relative}
#main{display:none}
#panel{width:100%;height:100%;border:0;display:block}
</style></head><body><div id="simulators">
<iframe id="main" src="/simulator.html" title="mock main simulator"></iframe>
<iframe id="panel" name="panel" src="/#${FRAME_ID}" title="UNB panel"></iframe>
</div>
<script>
window.__hostMessages = [];
window.addEventListener("message", event => {
    const data = event.data || {};
    const record = { origin: event.origin, type: data.type };
    if (data.type === "aspectratio") record.value = data.value;
    if (data.type === "messagepacket") {
        record.channel = data.channel;
        try { record.text = new TextDecoder().decode(new Uint8Array(data.data)); } catch { record.text = null; }
    }
    if (data.type === "simx-ready" || data.type === "simx-unavailable") record.channel = data.channel;
    window.__hostMessages.push(record);
});
</script></body></html>`

const mockSimulatorHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body>
${Array.from({ length: 25 }, (_, i) => `<span class="sim-led" data-index="${i}" style="opacity:0"></span>`).join("")}
<div aria-label="A" role="button" style="visibility:visible">A</div>
<div aria-label="B" role="button" style="visibility:visible">B</div>
<div aria-label="A+B" role="button" style="visibility:visible">A+B</div>
<div class="sim-shake" aria-label="Shake" role="button" style="visibility:hidden">Shake</div>
<script>
window.__events = [];
for (const [selector, name] of [["[aria-label='A']","A"],["[aria-label='B']","B"],["[aria-label='A+B']","A+B"],[".sim-shake","Shake"]]) {
  const el = document.querySelector(selector);
  for (const type of ["pointerdown","pointerup"]) {
    el.addEventListener(type, () => window.__events.push(name + ":" + type));
  }
}
</script></body></html>`

function installInstrumentation() {
    window.__webglCalls = 0
    const originalGetContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        if (/webgl/i.test(String(type))) window.__webglCalls += 1
        return originalGetContext.call(this, type, ...args)
    }
    const nativeRAF = window.requestAnimationFrame.bind(window)
    const nativeCancel = window.cancelAnimationFrame.bind(window)
    const pending = new Map()
    let nextId = 1
    window.__raf = {
        requests: 0,
        pending,
        active() { return pending.size },
    }
    window.requestAnimationFrame = callback => {
        window.__raf.requests += 1
        const id = nextId++
        const wrapped = timestamp => {
            pending.delete(id)
            callback(timestamp)
        }
        pending.set(id, wrapped)
        return nativeRAF(wrapped)
    }
    window.cancelAnimationFrame = id => {
        pending.delete(id)
        nativeCancel(id)
    }
    window.__uncaught = []
    window.addEventListener("error", event => window.__uncaught.push(String(event.message || event.error)))
    window.addEventListener("unhandledrejection", event => window.__uncaught.push(String(event.reason)))
}

function contextMessage(overrides = {}) {
    return {
        type: "simx-presentation-context",
        v: 1,
        channel: CHANNEL,
        frameId: FRAME_ID,
        programGeneration: 1,
        contextSeq: 1,
        usage: "unknown",
        layout: "portrait",
        runState: "waiting",
        ...overrides,
    }
}

async function main() {
    const puppeteer = await loadPuppeteer()
    if (!puppeteer) {
        const message = "puppeteer is not installed (set PUPPETEER_MODULE or run from the platform checkout)"
        if (process.env.REQUIRE_BROWSER) throw new Error(`browser checks required: ${message}`)
        console.log(`browser checks skipped: ${message}`)
        return
    }
    fs.mkdirSync(EVIDENCE, { recursive: true })
    const executablePath = await findChrome(puppeteer)
    if (!executablePath) {
        const message = "Chrome executable not found (set CHROME_PATH or install the pinned browser)"
        if (process.env.REQUIRE_BROWSER) throw new Error(`browser checks required: ${message}`)
        console.log(`browser checks skipped: ${message}`)
        return
    }
    const browser = await puppeteer.launch({
        headless: "new",
        executablePath,
        args: [
            "--no-sandbox",
            "--disable-dev-shm-usage",
        ],
    })
    const server = await preview({
        root: ROOT,
        logLevel: "silent",
        preview: { host: "127.0.0.1", port: 4199, strictPort: false },
    })
    const base = server.resolvedUrls.local[0].replace(/\/$/, "")
    const origin = new URL(base).origin
    const checks = []
    const measurements = {}
    const requests = []
    const pageErrors = []

    const page = await browser.newPage()
    await page.evaluateOnNewDocument(installInstrumentation)
    await page.setViewport({ width: 480, height: 924, deviceScaleFactor: 1 })
    await page.setRequestInterception(true)
    page.on("pageerror", error => pageErrors.push(error.message))
    page.on("request", request => {
        const url = new URL(request.url())
        requests.push(`${url.origin}${url.pathname}`)
        if (url.origin === origin && url.pathname === "/__host.html") {
            return request.respond({ status: 200, contentType: "text/html", body: hostHtml })
        }
        if (url.origin === origin && url.pathname === "/simulator.html") {
            return request.respond({ status: 200, contentType: "text/html", body: mockSimulatorHtml })
        }
        return request.continue()
    })
    try {
        await page.goto(`${base}/__host.html`, { waitUntil: "domcontentloaded", timeout: 30000 })
        await page.waitForFunction(() => {
            const frame = document.querySelector("#panel")
            try {
                return Boolean(frame && frame.contentDocument && frame.contentDocument.querySelector(".panel"))
            } catch {
                return false
            }
        }, { timeout: 30000 })
        const panelHandle = await page.$("#panel")
        const panel = await panelHandle.contentFrame()
        const mock = page.frames().find(frame => frame.url().includes("/simulator.html"))
        assert.ok(panel, "panel iframe did not load")
        assert.ok(mock, "mock main simulator iframe did not load")
        await sleep(350)

        const hostMessages = () => page.evaluate(() => window.__hostMessages.slice())
        const postToPanel = message => page.evaluate(msg => {
            document.getElementById("panel").contentWindow.postMessage(msg, window.location.origin)
        }, message)
        const sendContext = async overrides => {
            const ctx = contextMessage(overrides)
            await postToPanel(ctx)
            await sleep(90)
            return ctx
        }
        const sendInner = async (message, seq, { generation = 1, frameId = FRAME_ID, channel = CHANNEL, emitterEpoch = "native-1" } = {}) => {
            await page.evaluate(({ channel, frameId, generation, seq, text, emitterEpoch }) => {
                const data = new TextEncoder().encode(text)
                document.getElementById("panel").contentWindow.postMessage({
                    type: "messagepacket",
                    channel,
                    data,
                    srcFrameIndex: 0,
                    simxFence: {
                        v: 1,
                        channel,
                        frameId,
                        programGeneration: generation,
                        seq,
                        emitterEpoch,
                    },
                }, window.location.origin)
            }, {
                channel,
                frameId,
                generation,
                seq,
                text: JSON.stringify(message),
                emitterEpoch,
            })
            await sleep(120)
        }
        const sendLifecycle = async (kind, seq, generation = 1) => {
            await postToPanel({
                type: "simx-fenced",
                v: 1,
                channel: CHANNEL,
                frameId: FRAME_ID,
                programGeneration: generation,
                seq,
                kind,
                payload: null,
            })
            await sleep(120)
        }
        const waitForPanel = async (fn, ...args) => {
            const started = Date.now()
            for (;;) {
                const value = await panel.evaluate(fn, ...args)
                if (value) return value
                if (Date.now() - started > 6000) throw new Error(`panel condition timeout: ${fn}`)
                await sleep(30)
            }
        }
        const sceneState = () => panel.evaluate(() => {
            const svg = document.querySelector(".board-scene")
            const rect = el => {
                if (!el) return null
                const r = el.getBoundingClientRect()
                return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
            }
            return {
                layout: svg?.dataset.layout,
                usage: svg?.dataset.motorUsage,
                showMotors: svg?.dataset.showMotors,
                viewBox: svg?.getAttribute("viewBox"),
                desc: svg?.querySelector("desc")?.textContent || "",
                motors: document.querySelectorAll(".tt-motor-assembly").length,
                wires: document.querySelectorAll("path.illustrative-wire").length,
                wheels: document.querySelectorAll(".tt-motor-wheel").length,
                disclaimer: document.querySelector(".illustrative-disclaimer")?.textContent || null,
                disclaimerRect: rect(document.querySelector(".illustrative-disclaimer")),
                motorDock: rect(document.querySelector(".motor-dock")),
                board: rect(document.querySelector(".board-art-group")),
                leftMotor: rect(document.querySelector(".tt-motor-left")),
                rightMotor: rect(document.querySelector(".tt-motor-right")),
                controls: [...document.querySelectorAll(".scene-control")].map(el => ({
                    label: el.getAttribute("aria-label"),
                    rect: rect(el),
                })),
                canvases: document.querySelectorAll("canvas").length,
                webglCalls: window.__webglCalls,
                rafActive: window.__raf.active(),
                rafRequests: window.__raf.requests,
                statusTexts: [...document.querySelectorAll(".motor-state")].map(el => el.textContent),
                labels: [...document.querySelectorAll(".motor-label")].map(el => ({
                    text: el.textContent,
                    transform: el.getAttribute("transform"),
                })),
                background: getComputedStyle(document.querySelector(".panel")).backgroundColor,
                panelBackground: getComputedStyle(document.querySelector(".board-panel")).backgroundColor,
            }
        })
        const getRotorDegrees = () => panel.evaluate(() => {
            const parse = selector => {
                const el = document.querySelector(selector)
                const m = /rotate\(([-\d.]+)/.exec(el?.getAttribute("transform") || "")
                return m ? parseFloat(m[1]) : null
            }
            return {
                left: parse(".tt-motor-left .tt-motor-rotor"),
                right: -(parse(".tt-motor-right .tt-motor-rotor") ?? NaN),
            }
        })

        // Baseline: no context yet — board-only, portrait, no motor group/deck.
        const baseline = await sceneState()
        assert.equal(baseline.layout, "portrait")
        assert.equal(baseline.usage, "unknown")
        assert.equal(baseline.showMotors, "false")
        assert.equal(baseline.viewBox, "0 0 613.445 1140")
        assert.equal(baseline.motors, 0)
        assert.equal(baseline.wires, 0)
        assert.equal(baseline.disclaimer, null)
        assert.equal(baseline.motorDock, null)
        assert.equal(baseline.canvases, 0)
        assert.equal(baseline.webglCalls, 0)
        assert.equal(baseline.background, "rgb(255, 255, 255)")
        assert.equal(baseline.panelBackground, "rgb(255, 255, 255)")
        assert.equal(baseline.controls.length, 2)
        assert.equal(await panel.evaluate(() => document.querySelectorAll("button, .motor3d-toolbar").length), 0)
        assert.equal(await panel.evaluate(() => document.querySelectorAll(".unsupported").length), 0)
        await sleep(250)
        const bootMessages = await hostMessages()
        assert.ok(bootMessages.some(m => m.channel === CHANNEL && (m.type === "simx-ready" || (m.type === "messagepacket" && m.text === '{"v":1,"type":"ready"}'))), "panel ready handshake missing")
        assert.equal(bootMessages.some(m => m.type === "aspectratio"), false, "aspectratio must wait for accepted presentation context")
        checks.push("board-only portrait baseline, no motor deck/WebGL/GLB, white surface, bounded ready handshake, no aspectratio before context PASS")

        // #875 LED mirror and native control forwarding (preserved behavior).
        const setLeds = async opacities => {
            await mock.evaluate(values => {
                document.querySelectorAll(".sim-led").forEach((led, index) => {
                    led.style.opacity = String(values[index] || 0)
                })
            }, opacities)
            await sleep(320)
        }
        const opacityForBrightness = value => (value * 155 + 100) / 255
        const readMatrix = () => panel.evaluate(() => ({
            lit: [...document.querySelectorAll(".microbit-led-pixel")].length,
            cores: [...document.querySelectorAll(".microbit-led-on")].map(el => parseFloat(el.getAttribute("opacity") || "0")),
            halos: [...document.querySelectorAll(".microbit-led-halo")].map(el => parseFloat(el.getAttribute("opacity") || "0")),
        }))
        await setLeds([opacityForBrightness(0.2)])
        const single = await readMatrix()
        assert.equal(single.lit, 1)
        assert.ok(Math.abs(single.halos[0] - 0.2) < 0.01)
        assert.ok(Math.abs(single.cores[0] - 0.36) < 0.02)
        await page.screenshot({ path: path.join(EVIDENCE, "feature937-led-single-20pct.png") })
        await setLeds(Array.from({ length: 25 }, () => 1))
        const full = await readMatrix()
        assert.equal(full.lit, 25)
        await setLeds([0.1, 0.25, 0.5, 0.75, 1].map(opacityForBrightness))
        const ramp = await readMatrix()
        assert.equal(ramp.lit, 5)
        const rampValues = [0.1, 0.25, 0.5, 0.75, 1]
        rampValues.forEach((value, index) => {
            assert.ok(Math.abs(ramp.halos[index] - value) < 0.02)
            assert.ok(Math.abs(ramp.cores[index] - (0.2 + 0.8 * value)) < 0.03)
        })
        await setLeds([])
        assert.equal((await readMatrix()).lit, 0)
        checks.push("#875 LED single/full/ramp/clear mirroring PASS")

        const shakeDisabled = await panel.evaluate(() => document.querySelector(".scene-control-shake")?.getAttribute("aria-disabled"))
        assert.equal(shakeDisabled, "true")
        await mock.evaluate(() => { document.querySelector(".sim-shake").style.visibility = "visible" })
        await sleep(320)
        assert.equal(await panel.evaluate(() => document.querySelector(".scene-control-shake")?.getAttribute("aria-disabled")), "false")
        const clickControl = async selector => {
            const box = await panel.evaluate(sel => {
                const rect = document.querySelector(sel).getBoundingClientRect()
                return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
            }, selector)
            await page.mouse.click(box.x, box.y)
            await sleep(160)
        }
        const boxFor = async label => panel.evaluate(lbl => {
            const rect = document.querySelector(`[aria-label="${lbl}"]`).getBoundingClientRect()
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
        }, label)
        await mock.evaluate(() => { window.__events = [] })
        await clickControl(".scene-control-shake")
        assert.deepEqual(await panel.evaluate(() => [...document.querySelectorAll(".simulator-panel")].map(el => el.classList.contains("is-shaking"))), [true])
        await sleep(750)
        assert.deepEqual(await panel.evaluate(() => [...document.querySelectorAll(".simulator-panel")].map(el => el.classList.contains("is-shaking"))), [false])
        await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
        await panel.evaluate(() => document.querySelector(".board-panel")?.classList.add("is-shaking"))
        assert.equal(await panel.evaluate(() => getComputedStyle(document.querySelector(".board-panel")).animationName), "none")
        await panel.evaluate(() => document.querySelector(".board-panel")?.classList.remove("is-shaking"))
        await page.emulateMediaFeatures([])
        await clickControl(".scene-control-ab")
        const firstEvents = await mock.evaluate(() => window.__events)
        assert.ok(firstEvents.includes("Shake:pointerup"))
        assert.ok(firstEvents.includes("A+B:pointerdown") && firstEvents.includes("A+B:pointerup"))
        await mock.evaluate(() => { window.__events = [] })
        const aBox = await boxFor("Press A button")
        await page.mouse.move(aBox.x, aBox.y)
        await sleep(100)
        await page.mouse.move(aBox.x - 100, aBox.y)
        await sleep(120)
        assert.deepEqual(await mock.evaluate(() => window.__events), [])
        await page.mouse.click(aBox.x, aBox.y)
        await sleep(120)
        await page.mouse.move(aBox.x - 100, aBox.y)
        await sleep(120)
        assert.deepEqual(await mock.evaluate(() => window.__events), ["A:pointerdown", "A:pointerup"])
        const bBox = await boxFor("Press B button")
        await page.mouse.click(bBox.x, bBox.y)
        await sleep(120)
        const bEvents = await mock.evaluate(() => window.__events)
        assert.ok(bEvents.includes("B:pointerdown") && bEvents.includes("B:pointerup"))
        checks.push("#875 SHAKE/A+B/A/B forwarding, availability, reduced-motion shake and F-875-01 hover guard PASS")

        // Prior to any valid context, an unfenced state packet must be ignored.
        await page.evaluate(({ channel }) => {
            const data = new TextEncoder().encode(JSON.stringify({ v: 1, type: "blixel", pixels: [0x00ff00] }))
            document.getElementById("panel").contentWindow.postMessage({
                type: "messagepacket", channel, data,
            }, window.location.origin)
        }, { channel: CHANNEL })
        await sleep(120)
        assert.equal(await panel.evaluate(() => document.querySelectorAll(".blixel-light").length), 0)

        // Negative context schemas/mismatches do not mutate a fresh panel.
        for (const bad of [
            contextMessage({ channel: "wrong/channel" }),
            contextMessage({ frameId: "other-frame" }),
            contextMessage({ usage: "maybe" }),
            contextMessage({ layout: "diagonal" }),
            contextMessage({ programGeneration: 0 }),
            contextMessage({ contextSeq: -2 }),
            { ...contextMessage(), extra: "field" },
        ]) {
            await postToPanel(bad)
        }
        await sleep(120)
        assert.equal((await sceneState()).usage, "unknown")
        assert.equal((await sceneState()).layout, "portrait")

        // Valid context gen1 used portrait waiting: motor dock appears before any command.
        await sendContext({ usage: "used", layout: "portrait", runState: "waiting", programGeneration: 1, contextSeq: 1 })
        await waitForPanel(() => document.querySelectorAll(".tt-motor-assembly").length === 2)
        const usedPortrait = await sceneState()
        assert.equal(usedPortrait.usage, "used")
        assert.equal(usedPortrait.showMotors, "true")
        assert.equal(usedPortrait.layout, "portrait")
        assert.equal(usedPortrait.viewBox, "0 0 613.445 1364")
        assert.equal(usedPortrait.motors, 2)
        assert.equal(usedPortrait.wires, 4)
        assert.equal(usedPortrait.wheels, 2)
        assert.equal(usedPortrait.disclaimer, null)
        assert.doesNotMatch(usedPortrait.desc, /Illustrative connections/)
        assert.deepEqual(usedPortrait.labels.map(l => l.text), ["Motor 1 / Left", "Motor 2 / Right"])
        assert.deepEqual(usedPortrait.labels.map(l => l.transform), [null, null], "labels must stay upright")
        assert.deepEqual(usedPortrait.statusTexts, ["stopped", "stopped"])
        assert.equal(usedPortrait.canvases, 0)
        assert.equal(usedPortrait.webglCalls, 0)
        assert.ok(usedPortrait.board.bottom <= usedPortrait.leftMotor.y + 1, "motors must sit below board")
        assert.ok(usedPortrait.board.bottom <= usedPortrait.rightMotor.y + 1)
        assert.ok(usedPortrait.leftMotor.right <= usedPortrait.rightMotor.x, "motors must sit side by side")
        const usedAspect = (await hostMessages()).filter(m => m.type === "aspectratio").at(-1).value
        assert.ok(Math.abs(usedAspect - 613.445 / 1364) < 0.01)
        await page.screenshot({ path: path.join(EVIDENCE, "feature937-portrait-motors-idle.png") })

        // Endpoint attachment and channel pairing within 2 CSS px.
        const anchorCheck = await panel.evaluate(() => {
            const svg = document.querySelector(".board-scene")
            const boardGroup = svg.querySelector("g.board-art-group").parentElement
            const boardCtm = boardGroup.getScreenCTM()
            const toCss = (x, y, ctm) => {
                const p = svg.createSVGPoint()
                p.x = x
                p.y = y
                const q = p.matrixTransform(ctm)
                return { x: q.x, y: q.y }
            }
            const declared = {
                left: [[0.06387, 0.63058], [0.06387, 0.66258]],
                right: [[0.06387, 0.88537], [0.06387, 0.91737]],
            }
            const expectedStart = {}
            for (const side of ["left", "right"]) {
                declared[side].forEach((anchor, index) => {
                    // Canonical V4 coordinates: x = norm*1000, y = norm*613.445.
                    expectedStart[`${side}-${index}`] = toCss(anchor[0] * 1000, anchor[1] * 613.445, boardCtm)
                })
            }
            const motorAnchors = {}
            for (const circle of svg.querySelectorAll(".tt-motor-anchor")) {
                const r = circle.getBoundingClientRect()
                motorAnchors[circle.getAttribute("data-anchor")] = {
                    x: r.x + r.width / 2,
                    y: r.y + r.height / 2,
                }
            }
            const paths = [...svg.querySelectorAll("path.illustrative-wire")].map(p => {
                const ctm = p.getScreenCTM()
                const start = p.getPointAtLength(0)
                const end = p.getPointAtLength(p.getTotalLength())
                const title = p.querySelector("title")?.textContent || ""
                const side = /Left/.test(title) ? "left" : "right"
                const index = parseInt(title.slice(-1), 10) - 1
                const startCss = { x: start.x, y: start.y }
                const s = toCss(startCss.x, startCss.y, ctm)
                const e = toCss(end.x, end.y, ctm)
                return {
                    key: `${side}-${index}`,
                    d: p.getAttribute("d"),
                    stroke: p.getAttribute("stroke"),
                    start: s,
                    end: e,
                }
            })
            const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
            let maxStart = 0
            let maxEnd = 0
            const colors = new Set()
            for (const path of paths) {
                maxStart = Math.max(maxStart, dist(path.start, expectedStart[path.key]))
                maxEnd = Math.max(maxEnd, dist(path.end, motorAnchors[path.key]))
                colors.add(path.stroke)
            }
            const dSet = new Set(paths.map(p => p.d))
            return { count: paths.length, maxStart, maxEnd, distinctPaths: dSet.size, distinctColors: colors.size }
        })
        assert.equal(anchorCheck.count, 4)
        assert.equal(anchorCheck.distinctPaths, 4)
        assert.ok(anchorCheck.distinctColors >= 2)
        assert.ok(anchorCheck.maxStart <= 2, `board anchor discrepancy ${anchorCheck.maxStart} CSS px`)
        assert.ok(anchorCheck.maxEnd <= 2, `motor anchor discrepancy ${anchorCheck.maxEnd} CSS px`)
        checks.push("motor dock layout, labels, wires (4 distinct, endpoints <=2 CSS px, channel pairing) and wheels PASS")

        // Untrusted sibling window source is rejected (parent-source check).
        await page.evaluate(() => new Promise(resolve => {
            const sib = document.createElement("iframe")
            sib.id = "sibling"
            sib.style.display = "none"
            sib.srcdoc = "<script>window.send = msg => parent.frames['panel'].postMessage(msg, '*')<\/script>"
            sib.onload = () => {
                const ctx = {
                    type: "simx-presentation-context", v: 1, channel: "unb-ece/pxt-unbdev-board",
                    frameId: "sim-frame-panel", programGeneration: 9, contextSeq: 1,
                    usage: "unused", layout: "landscape", runState: "live",
                }
                sib.contentWindow.send(ctx)
                setTimeout(resolve, 150)
            }
            document.body.appendChild(sib)
        }))
        const afterSibling = await sceneState()
        assert.equal(afterSibling.usage, "used")
        assert.equal(afterSibling.layout, "portrait")
        await page.evaluate(() => document.getElementById("sibling")?.remove())
        checks.push("non-parent source presentation message rejected without mutation PASS")

        // Fenced commands: unfenced/wrong fields/stale seq rejected.
        await sendInner({ v: 1, type: "blixel", pixels: [0x112233, 0, 0, 0, 0], brightness: 200 }, 5, { emitterEpoch: "" })
        await sendInner({ v: 1, type: "blixel", pixels: [0x112233, 0, 0, 0, 0], brightness: 200 }, 5, { frameId: "other" })
        await sendInner({ v: 1, type: "blixel", pixels: [0x112233, 0, 0, 0, 0], brightness: 200 }, 5, { generation: 7 })
        await page.evaluate(({ channel, frameId }) => {
            const data = new TextEncoder().encode(JSON.stringify({ v: 1, type: "blixel", pixels: [0x112233] }))
            document.getElementById("panel").contentWindow.postMessage({
                type: "messagepacket", channel, data,
                simxFence: { v: 1, channel, frameId, programGeneration: 1, seq: 1, emitterEpoch: "x", extra: 1 },
            }, window.location.origin)
        }, { channel: CHANNEL, frameId: FRAME_ID })
        await sleep(120)
        assert.equal(await panel.evaluate(() => document.querySelectorAll(".blixel-light").length), 0)

        // Fenced run lifecycle, then independent commanded motion: forward 100% vs backward 50%.
        await sendLifecycle("run", 1)
        await sendInner({
            v: 1, type: "state",
            blixel: { pixels: [0xff0000, 0x00ff00, 0, 0, 0x0000ff], brightness: 255 },
            motors: { enabled: true, left: { direction: "forward", speed: 100 }, right: { direction: "backward", speed: 50 } },
        }, 2)
        await waitForPanel(() => document.querySelector(".tt-motor-left .motor-state")?.textContent === "forward 100%")
        const movingState = await sceneState()
        assert.deepEqual(movingState.statusTexts, ["forward 100%", "backward 50%"])
        assert.equal(await panel.evaluate(() => document.querySelectorAll(".blixel-light").length), 3)
        const rafRunning = await panel.evaluate(() => window.__raf.active())
        assert.ok(rafRunning <= 1, `motor scheduler should be <=1, got ${rafRunning}`)
        const startAngles = await getRotorDegrees()
        await sleep(600)
        const midAngles = await getRotorDegrees()
        assert.ok(midAngles.left > startAngles.left, "forward left did not rotate forward")
        assert.ok(midAngles.right < startAngles.right, "backward right did not rotate backward")
        const leftDelta = midAngles.left - startAngles.left
        const rightDelta = midAngles.right - startAngles.right
        assert.ok(Math.abs(Math.abs(leftDelta / rightDelta) - 2) < 0.45, `speed ratio not ~2x: ${leftDelta}/${rightDelta}`)
        const stillOne = await panel.evaluate(() => window.__raf.active())
        assert.ok(stillOne <= 1)
        await page.screenshot({ path: path.join(EVIDENCE, "feature937-portrait-motors-running.png") })
        measurements.motion = { rafRunning, stillOne, leftDelta, rightDelta }

        // Per-channel stop/brake/disabled behavior; scheduler halts when no active motor.
        await sendInner({ v: 1, type: "motor", motor: "left", direction: "brake", speed: 90 }, 3)
        assert.deepEqual((await sceneState()).statusTexts, ["stopped", "backward 50%"])
        assert.ok(await panel.evaluate(() => window.__raf.active()) <= 1)
        await sendInner({ v: 1, type: "motor", motor: "right", direction: "forward", speed: 0 }, 4)
        assert.deepEqual((await sceneState()).statusTexts, ["stopped", "stopped"])
        await sleep(250)
        assert.equal(await panel.evaluate(() => window.__raf.active()), 0, "motor scheduler must stop at zero/brake")
        const haltedA = await getRotorDegrees()
        await sleep(300)
        assert.deepEqual(await getRotorDegrees(), haltedA)
        await sendInner({ v: 1, type: "motor", motor: "left", direction: "forward", speed: 40 }, 5)
        await waitForPanel(() => document.querySelector(".tt-motor-left .motor-state")?.textContent === "forward 40%")
        await sendInner({ v: 1, type: "motor-enable", enabled: false }, 6)
        assert.deepEqual((await sceneState()).statusTexts, ["driver disabled", "driver disabled"])
        await sleep(250)
        assert.equal(await panel.evaluate(() => window.__raf.active()), 0)
        checks.push("independent direction/speed motion, brake/zero/disable halt, <=1 scheduler and 0 residual RAF PASS")

        // View-only orientation toggle: same generation, commands/angles preserved, no restart.
        await sendInner({ v: 1, type: "motor-enable", enabled: true }, 7)
        await sendInner({ v: 1, type: "state", blixel: { pixels: [0xff0000, 0, 0, 0, 0], brightness: 255 }, motors: { enabled: true, left: { direction: "forward", speed: 60 }, right: { direction: "backward", speed: 30 } } }, 8)
        await sleep(220)
        const preToggle = await getRotorDegrees()
        await sendContext({ usage: "used", layout: "landscape", runState: "live", programGeneration: 1, contextSeq: 2 })
        const landscape = await sceneState()
        assert.equal(landscape.layout, "landscape")
        assert.equal(landscape.usage, "used")
        assert.equal(landscape.viewBox, "0 0 1000 921.445")
        const transform = await panel.evaluate(() => document.querySelector(".board-art-group").parentElement.getAttribute("transform"))
        assert.match(transform, /translate\(0 84\)/)
        assert.equal(/rotate/.test(transform), false)
        assert.deepEqual(landscape.statusTexts, ["forward 60%", "backward 30%"])
        assert.equal(landscape.wires, 4)
        assert.equal(landscape.motors, 2)
        assert.ok(landscape.board.bottom <= landscape.leftMotor.y + 1)
        assert.ok(landscape.leftMotor.right <= landscape.rightMotor.x)
        const postToggle = await getRotorDegrees()
        assert.ok(postToggle.left >= preToggle.left, "orientation toggle reset left angle")
        assert.ok(postToggle.right <= preToggle.right, "orientation toggle reset right angle")
        const landscapeAspect = (await hostMessages()).filter(m => m.type === "aspectratio").at(-1).value
        assert.ok(Math.abs(landscapeAspect - 1000 / 921.445) < 0.01)
        await page.screenshot({ path: path.join(EVIDENCE, "feature937-landscape-motors.png") })

        // Invalid host layout mode is rejected without mutation; valid portrait recovers.
        await sendContext({ usage: "used", layout: "sideways", runState: "live", programGeneration: 1, contextSeq: 3 })
        assert.equal((await sceneState()).layout, "landscape")
        assert.deepEqual((await sceneState()).statusTexts, ["forward 60%", "backward 30%"])
        await sendContext({ usage: "used", layout: "portrait", runState: "live", programGeneration: 1, contextSeq: 4 })
        assert.equal((await sceneState()).layout, "portrait")
        assert.deepEqual((await sceneState()).statusTexts, ["forward 60%", "backward 30%"])
        checks.push("fullscreen/exit orientation toggle preserves generation/commands/angles; invalid mode rejected then recovers PASS")

        // Fenced lifecycle stop clears pending RAF batch and halts motion; eligibility retained.
        await sendInner({ v: 1, type: "state", blixel: { pixels: [0xff0000, 0, 0, 0, 0], brightness: 255 }, motors: { enabled: true, left: { direction: "forward", speed: 80 }, right: { direction: "brake", speed: 0 } } }, 9)
        await waitForPanel(() => document.querySelector(".tt-motor-left .motor-state")?.textContent === "forward 80%")
        await sendLifecycle("stop", 10)
        const stopped = await sceneState()
        assert.deepEqual(stopped.statusTexts, ["stopped", "stopped"])
        assert.equal(stopped.motors, 2)
        assert.equal(stopped.usage, "used")
        await sleep(250)
        assert.equal(await panel.evaluate(() => window.__raf.active()), 0)
        const stoppedAngles = await getRotorDegrees()
        // Stop before pending RAF flush: a state packet followed immediately by stop must not apply.
        await page.evaluate(({ channel, frameId }) => {
            const frame = document.getElementById("panel").contentWindow
            const data = new TextEncoder().encode(JSON.stringify({
                v: 1, type: "state",
                blixel: { pixels: [0x00ff00, 0x00ff00, 0x00ff00, 0x00ff00, 0x00ff00], brightness: 255 },
                motors: { enabled: true, left: { direction: "backward", speed: 90 }, right: { direction: "backward", speed: 90 } },
            }))
            frame.postMessage({
                type: "messagepacket", channel, data,
                simxFence: { v: 1, channel, frameId, programGeneration: 1, seq: 11, emitterEpoch: "native-1" },
            }, window.location.origin)
            frame.postMessage({
                type: "simx-fenced", v: 1, channel, frameId, programGeneration: 1, seq: 12, kind: "stop", payload: null,
            }, window.location.origin)
        }, { channel: CHANNEL, frameId: FRAME_ID })
        await sleep(220)
        assert.deepEqual((await sceneState()).statusTexts, ["stopped", "stopped"])
        assert.equal(await panel.evaluate(() => document.querySelectorAll(".blixel-light").length), 1, "pending packet flushed after stop")
        assert.deepEqual(await getRotorDegrees(), stoppedAngles)
        // Legacy unfenced packet and stale seq rejected.
        await sendInner({ v: 1, type: "motor", motor: "left", direction: "forward", speed: 10 }, 12)
        assert.deepEqual((await sceneState()).statusTexts, ["stopped", "stopped"])
        checks.push("stop lifecycle clears pending RAF batch, halts motion, retains eligibility; stale seq rejected PASS")

        // Restart/new run generation: fresh context resets transient state and old generation packets are rejected.
        await sendContext({ usage: "used", layout: "portrait", runState: "live", programGeneration: 2, contextSeq: 1 })
        const restarted = await sceneState()
        assert.deepEqual(restarted.statusTexts, ["stopped", "stopped"])
        assert.equal(await panel.evaluate(() => document.querySelectorAll(".blixel-light").length), 0)
        assert.deepEqual(await getRotorDegrees(), { left: 0, right: 0 })
        await sendInner({ v: 1, type: "motor-enable", enabled: true }, 12, { generation: 1 })
        await sendInner({ v: 1, type: "motor", motor: "left", direction: "forward", speed: 90 }, 13, { generation: 1 })
        assert.deepEqual((await sceneState()).statusTexts, ["stopped", "stopped"])
        await sendInner({ v: 1, type: "motor-enable", enabled: true }, 1, { generation: 2 })
        await sendInner({ v: 1, type: "motor", motor: "left", direction: "forward", speed: 90 }, 2, { generation: 2, emitterEpoch: "native-2" })
        assert.deepEqual((await sceneState()).statusTexts, ["forward 90%", "stopped"])
        await sendInner({ v: 1, type: "motor", motor: "right", direction: "backward", speed: 20 }, 2, { generation: 2 })
        assert.deepEqual((await sceneState()).statusTexts, ["forward 90%", "stopped"], "seq replay in current generation rejected")
        checks.push("restart generation reset, fresh commands accepted, stale generation/seq rejected PASS")

        // Reduced motion: readable status, zero scheduler, reset static angle.
        await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
        await sleep(260)
        const reduced = await sceneState()
        assert.deepEqual(reduced.statusTexts, ["forward 90%", "stopped"])
        assert.equal(await panel.evaluate(() => window.__raf.active()), 0, "reduced motion must not run motor RAF")
        assert.deepEqual(await getRotorDegrees(), { left: 0, right: 0 })
        await sendInner({ v: 1, type: "motor", motor: "left", direction: "forward", speed: 35 }, 3, { generation: 2, emitterEpoch: "native-2" })
        await sleep(260)
        assert.deepEqual((await sceneState()).statusTexts, ["forward 35%", "stopped"])
        assert.equal(await panel.evaluate(() => window.__raf.active()), 0)
        await page.emulateMediaFeatures([])
        await sleep(220)
        assert.ok(await panel.evaluate(() => window.__raf.active()) <= 1, "RAF should resume after reduced motion clears")
        await page.screenshot({ path: path.join(EVIDENCE, "feature937-reduced-motion.png") })
        checks.push("reduced motion exposes status with zero scheduler, bounded default angle PASS")

        // A stale old-generation context must not clear a pending current
        // generation command or its fence baseline before RAF flush.
        await page.evaluate(({ channel, frameId }) => {
            const frame = document.getElementById("panel").contentWindow
            const data = new TextEncoder().encode(JSON.stringify({
                v: 1, type: "state",
                blixel: { pixels: [0, 0, 0, 0, 0], brightness: 255 },
                motors: { enabled: true, left: { direction: "forward", speed: 65 }, right: { direction: "brake", speed: 0 } },
            }))
            frame.postMessage({
                type: "messagepacket", channel, data,
                simxFence: { v: 1, channel, frameId, programGeneration: 2, seq: 4, emitterEpoch: "native-2" },
            }, window.location.origin)
            // Schema-valid stale generation context replayed immediately after.
            frame.postMessage({
                type: "simx-presentation-context", v: 1, channel, frameId,
                programGeneration: 1, contextSeq: 99,
                usage: "unused", layout: "landscape", runState: "live",
            }, window.location.origin)
        }, { channel: CHANNEL, frameId: FRAME_ID })
        await sleep(220)
        const afterStaleContext = await sceneState()
        assert.deepEqual(afterStaleContext.statusTexts, ["forward 65%", "stopped"], "stale context cleared pending command")
        assert.equal(afterStaleContext.usage, "used")
        assert.equal(afterStaleContext.layout, "portrait")
        checks.push("stale old-generation context rejected before clearing pending command/fence state PASS")

        // Unused/unknown usage hides both motors, wires and reserved deck space.
        await sendContext({ usage: "unused", layout: "portrait", runState: "live", programGeneration: 3, contextSeq: 1 })
        const unused = await sceneState()
        assert.equal(unused.usage, "unused")
        assert.equal(unused.showMotors, "false")
        assert.equal(unused.motors, 0)
        assert.equal(unused.wires, 0)
        assert.equal(unused.disclaimer, null)
        assert.equal(unused.motorDock, null)
        assert.equal(unused.viewBox, "0 0 613.445 1140")
        await sleep(220)
        assert.equal(await panel.evaluate(() => window.__raf.active()), 0)
        await page.screenshot({ path: path.join(EVIDENCE, "feature937-portrait-hidden.png") })
        await sendContext({ usage: "unknown", layout: "landscape", runState: "waiting", programGeneration: 4, contextSeq: 1 })
        const unknownLandscape = await sceneState()
        assert.equal(unknownLandscape.viewBox, "0 0 1000 697.445")
        assert.equal(unknownLandscape.motors, 0)
        assert.equal(unknownLandscape.wires, 0)
        await page.screenshot({ path: path.join(EVIDENCE, "feature937-landscape-hidden.png") })
        checks.push("unused/unknown usage hides motors, wires and deck space in both layouts PASS")

        // Responsive viewport and zoom checks in both layouts with motors shown.
        await sendContext({ usage: "used", layout: "portrait", runState: "live", programGeneration: 5, contextSeq: 1 })
        await sendInner({ v: 1, type: "motor-enable", enabled: true }, 1, { generation: 5, emitterEpoch: "native-5" })
        await sendInner({ v: 1, type: "motor", motor: "left", direction: "forward", speed: 100 }, 2, { generation: 5, emitterEpoch: "native-5" })
        await sendInner({ v: 1, type: "motor", motor: "right", direction: "backward", speed: 50 }, 3, { generation: 5, emitterEpoch: "native-5" })
        const responsiveFailures = []
        const viewports = [
            { width: 320, height: 640 },
            { width: 768, height: 1024 },
            { width: 1024, height: 768 },
            { width: 1440, height: 900 },
        ]
        let contextSeq = 1
        for (const viewport of viewports) {
            await page.setViewport({ ...viewport, deviceScaleFactor: 1 })
            await sleep(140)
            for (const layout of ["portrait", "landscape"]) {
                contextSeq += 1
                await sendContext({ usage: "used", layout, runState: "live", programGeneration: 5, contextSeq })
                await sleep(90)
                const audit = await panel.evaluate(() => {
                    const rect = el => el.getBoundingClientRect()
                    const svg = document.querySelector(".board-scene")
                    const controls = [
                        ...["Press A button", "Press B button", "Press A+B button", "Shake"].map(name => {
                            const el = document.querySelector(`[aria-label="${name}"]`)
                            return { name, rect: el?.getBoundingClientRect(), connected: !!el }
                        }),
                    ]
                    const board = rect(document.querySelector(".board-art-group"))
                    const motors = [...document.querySelectorAll(".tt-motor-assembly")].map(el => rect(el))
                    const labels = [...document.querySelectorAll(".motor-label, .motor-state")].map(el => ({
                        text: el.textContent,
                        rect: el.getBoundingClientRect(),
                    }))
                    const intersects = (a, b, tol = 1) =>
                        !(a.right <= b.left + tol || a.left >= b.right - tol || a.bottom <= b.top + tol || a.top >= b.bottom - tol)
                    const insideViewport = r => r && r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1
                    const insideScene = r => {
                        const s = rect(svg)
                        return r && r.left >= s.left - 1 && r.top >= s.top - 1 && r.right <= s.right + 1 && r.bottom <= s.bottom + 1
                    }
                    const required = controls.map(c => c.rect)
                    const clipped = controls.filter(c => !c.connected || !insideViewport(c.rect) || !insideScene(c.rect)).map(c => c.name)
                    const overlaps = []
                    for (let i = 0; i < required.length; i++) {
                        for (let j = i + 1; j < required.length; j++) {
                            if (intersects(required[i], required[j])) overlaps.push(`control-control ${i}-${j}`)
                        }
                        // A/B are board-linked overlays on the V4 button artwork;
                        // the detached A+B/SHAKE band controls must stay off board/motors.
                        if (!/Press A button|Press B button/.test(controls[i].name) && intersects(required[i], board)) {
                            overlaps.push(`control-board ${i}`)
                        }
                        for (let m = 0; m < motors.length; m++) {
                            if (intersects(required[i], motors[m])) overlaps.push(`control-motor ${i}-${m}`)
                        }
                    }
                    for (const motor of motors) {
                        if (intersects(motor, board)) overlaps.push("motor-board")
                    }
                    const names = controls.map(c => (document.querySelector(`[aria-label="${c.name}"]`)?.getAttribute("aria-label") || "").trim())
                    const labelTexts = labels.map(l => l.text.trim()).filter(Boolean)
                    const engine = navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0]
                    return {
                        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
                        clipped,
                        overlaps,
                        names,
                        labelTexts,
                        zoom: getComputedStyle(document.documentElement).zoom,
                        controlsInsideScene: controls.every(c => insideScene(c.rect)),
                        motorBelowBoard: motors.every(m => m.top >= board.bottom - 1),
                    }
                })
                if (audit.overflow) responsiveFailures.push(`${viewport.width}x${viewport.height} ${layout} overflow`)
                if (audit.clipped.length) responsiveFailures.push(`${viewport.width}x${viewport.height} ${layout} clipped ${audit.clipped.join(",")}`)
                if (audit.overlaps.length) responsiveFailures.push(`${viewport.width}x${viewport.height} ${layout} overlaps ${audit.overlaps.join(",")}`)
                if (!audit.controlsInsideScene) responsiveFailures.push(`${viewport.width}x${viewport.height} ${layout} control outside scene`)
                if (!audit.motorBelowBoard) responsiveFailures.push(`${viewport.width}x${viewport.height} ${layout} motor not below board`)
                if (audit.names.some(n => !n)) responsiveFailures.push(`${viewport.width}x${viewport.height} ${layout} empty accessible name`)
                if (!audit.labelTexts.includes("forward 100%") || !audit.labelTexts.includes("backward 50%")) {
                    responsiveFailures.push(`${viewport.width}x${viewport.height} ${layout} status text missing`)
                }
                if (layout === "portrait" && viewports.indexOf(viewport) === 3) {
                    await page.screenshot({ path: path.join(EVIDENCE, "feature937-portrait-motors.png") })
                }
                if (layout === "landscape" && viewports.indexOf(viewport) === 3) {
                    await page.screenshot({ path: path.join(EVIDENCE, "feature937-landscape-motors.png") })
                }
            }
        }
        assert.deepEqual(responsiveFailures, [], `responsive failures: ${responsiveFailures.join("; ")}`)
        checks.push("responsive viewport matrix (320x640, 768x1024, 1024x768, 1440x900), both layouts, no clipping/overlap PASS")

        // Keyboard operation and focus indicator checks at reference viewport.
        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
        await sendContext({ usage: "used", layout: "portrait", runState: "live", programGeneration: 5, contextSeq: ++contextSeq })
        await sleep(100)
        const keyboard = await panel.evaluate(async () => {
            const results = []
            for (const name of ["Press A button", "Press B button", "Press A+B button", "Shake"]) {
                const el = document.querySelector(`[aria-label="${name}"]`)
                el.focus()
                const focused = document.activeElement === el
                const target = el.querySelector(".scene-control-surface, .board-button-visible")
                const style = target ? getComputedStyle(target) : null
                results.push({
                    name,
                    focused,
                    tabIndex: el.getAttribute("tabindex"),
                    role: el.getAttribute("role"),
                    ariaLabel: el.getAttribute("aria-label"),
                    focusStroke: style ? style.stroke : null,
                })
            }
            return results
        })
        for (const item of keyboard) {
            assert.ok(item.focused, `${item.name} is not focusable`)
            assert.equal(item.role, "button")
            assert.ok(item.tabIndex !== null)
            assert.ok(item.ariaLabel && item.ariaLabel.trim().length > 0)
        }
        await mock.evaluate(() => { window.__events = [] })
        await panel.evaluate(() => document.querySelector('[aria-label="Press A button"]').focus())
        await page.keyboard.down("Enter")
        await page.keyboard.up("Enter")
        await sleep(120)
        let keyEvents = await mock.evaluate(() => window.__events)
        assert.ok(keyEvents.includes("A:pointerdown") && keyEvents.includes("A:pointerup"), "keyboard A activation failed")
        await mock.evaluate(() => { window.__events = [] })
        await panel.evaluate(() => document.querySelector('[aria-label="Press A+B button"]').focus())
        await page.keyboard.press("Space")
        await sleep(120)
        keyEvents = await mock.evaluate(() => window.__events)
        assert.ok(keyEvents.includes("A+B:pointerdown") && keyEvents.includes("A+B:pointerup"), "keyboard A+B activation failed")
        await mock.evaluate(() => { window.__events = [] })
        await panel.evaluate(() => document.querySelector(".scene-control-shake").focus())
        await page.keyboard.press("Space")
        await sleep(120)
        keyEvents = await mock.evaluate(() => window.__events)
        assert.ok(keyEvents.includes("Shake:pointerup"), "keyboard SHAKE activation failed")
        checks.push("keyboard focus, accessible names/roles and Enter/Space operation for A/B/A+B/SHAKE PASS")

        // 200% zoom emulation via CSS zoom on the host document.
        await page.evaluate(() => { document.documentElement.style.zoom = "2" })
        await sleep(200)
        const zoomAudit = await panel.evaluate(() => {
            const controls = [...document.querySelectorAll(".scene-control")].map(el => el.getBoundingClientRect())
            const board = document.querySelector(".board-art-group").getBoundingClientRect()
            const inside = r => r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1
            const intersects = (a, b, tol = 1) => !(a.right <= b.left + tol || a.left >= b.right - tol || a.bottom <= b.top + tol || a.top >= b.bottom - tol)
            return {
                overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
                controlsInside: controls.every(inside),
                overlapBoard: controls.some(c => intersects(c, board)),
            }
        })
        await page.evaluate(() => { document.documentElement.style.zoom = "" })
        assert.equal(zoomAudit.overflow, false, "overflow at 200% zoom")
        assert.equal(zoomAudit.controlsInside, true, "controls clipped at 200% zoom")
        assert.equal(zoomAudit.overlapBoard, false, "controls overlap board at 200% zoom")
        measurements.zoom200 = zoomAudit
        checks.push("200% zoom layout keeps controls and board unclipped PASS")

        // 20 layout transitions responsiveness samples (same generation, p95 <= 250 ms).
        const samples = []
        for (let i = 0; i < 20; i++) {
            const layout = i % 2 === 0 ? "landscape" : "portrait"
            const value = await page.evaluate(async ({ ctx, layout }) => {
                const frame = document.getElementById("panel")
                const started = performance.now()
                frame.contentWindow.postMessage(ctx, window.location.origin)
                const deadline = started + 1500
                while (performance.now() < deadline) {
                    if (frame.contentDocument.querySelector(".board-scene")?.dataset.layout === layout) {
                        await new Promise(resolve => frame.contentWindow.requestAnimationFrame(() => resolve()))
                        await new Promise(resolve => frame.contentWindow.requestAnimationFrame(() => resolve()))
                        return performance.now() - started
                    }
                    await new Promise(resolve => requestAnimationFrame(resolve))
                }
                return -1
            }, {
                ctx: contextMessage({
                    usage: "used",
                    layout,
                    runState: "live",
                    programGeneration: 5,
                    contextSeq: ++contextSeq,
                }),
                layout,
            })
            assert.ok(value >= 0, "layout transition timed out")
            samples.push(Math.round(value * 100) / 100)
            await sleep(25)
        }
        const sorted = [...samples].sort((a, b) => a - b)
        const p95 = sorted[18]
        measurements.responsiveness = { samples, sorted, p95, thresholdMs: 250 }
        assert.ok(p95 <= 250, `p95 layout latency ${p95} ms exceeds 250 ms`)
        checks.push(`20 context/layout transitions sampled, p95 ${p95} ms <= 250 ms PASS`)

        // 30-second live run resource/delta check (accelerated wall-clock run).
        await sendContext({ usage: "used", layout: "portrait", runState: "live", programGeneration: 6, contextSeq: 1 })
        await sendInner({ v: 1, type: "motor-enable", enabled: true }, 1, { generation: 6, emitterEpoch: "native-6" })
        await sendInner({ v: 1, type: "state", blixel: { pixels: [0xff0000, 0, 0, 0, 0], brightness: 255 }, motors: { enabled: true, left: { direction: "forward", speed: 100 }, right: { direction: "backward", speed: 100 } } }, 2, { generation: 6, emitterEpoch: "native-6" })
        const liveStart = Date.now()
        let maxActive = 0
        while (Date.now() - liveStart < 30000) {
            await sleep(1000)
            maxActive = Math.max(maxActive, await panel.evaluate(() => window.__raf.active()))
        }
        const liveElapsed = Date.now() - liveStart
        assert.ok(maxActive <= 1, `long run max active RAF ${maxActive}`)
        const longState = await sceneState()
        assert.deepEqual(longState.statusTexts, ["forward 100%", "backward 100%"])
        assert.equal(longState.canvases, 0)
        assert.equal(longState.webglCalls, 0)
        measurements.liveRun30s = { elapsedMs: liveElapsed, maxActiveRaf: maxActive, statusTexts: longState.statusTexts }
        await sendLifecycle("stop", 3, 6)
        await sleep(300)
        assert.equal(await panel.evaluate(() => window.__raf.active()), 0)
        checks.push(`30 s live run: no WebGL/canvas, max ${maxActive} RAF, clean stop PASS`)

        // Bounded ready retries: count panel ready messagepackets after a quiet period.
        const readyRecords = (await hostMessages()).filter(m => m.type === "messagepacket" && m.channel === CHANNEL && m.text === '{"v":1,"type":"ready"}')
        assert.ok(readyRecords.length <= 20, `unbounded ready retries: ${readyRecords.length}`)
        measurements.readyMessagecount = readyRecords.length
        checks.push("bounded panel ready handshake retries PASS")

        // No new network endpoints or GLB fetches.
        const external = requests.filter(url => !url.startsWith(origin))
        assert.deepEqual(external, [], `external requests: ${external.join(", ")}`)
        assert.equal(requests.some(url => /\.glb($|\?)/i.test(url)), false, "GLB fetched in default view")
        assert.equal(await panel.evaluate(() => window.__webglCalls), 0)
        assert.equal(await panel.evaluate(() => (window.__uncaught || []).length), 0)
        checks.push("no external requests, no GLB fetch, no WebGL contexts, no uncaught panel errors PASS")

        // D16 fixtures: unavailable illustration / invalid anchors fallback and recovery.
        const fixturePage = await browser.newPage()
        fixturePage.on("pageerror", error => pageErrors.push(`fixture: ${error.message}`))
        const fixtureContext = {
            type: "simx-presentation-context", v: 1, channel: CHANNEL,
            frameId: "fixture-frame", programGeneration: 1, contextSeq: 1,
            usage: "used", layout: "portrait", runState: "live",
        }
        const loadFixture = async query => {
            await fixturePage.goto(`${base}/${query}#fixture-frame`, { waitUntil: "domcontentloaded", timeout: 30000 })
            await fixturePage.waitForSelector(".panel", { timeout: 30000 })
            await fixturePage.evaluate(ctx => window.postMessage(ctx, window.location.origin), fixtureContext)
            await sleep(220)
            return fixturePage.evaluate(() => ({
                motors: document.querySelectorAll(".tt-motor-assembly").length,
                wires: document.querySelectorAll(".illustrative-wire").length,
                unavailable: document.querySelector(".motor-dock")?.dataset.illustrationUnavailable,
                anchorsValid: document.querySelector(".motor-dock")?.dataset.anchorsValid,
                notice: document.querySelector(".illustration-unavailable")?.textContent || null,
                disclaimer: document.querySelector(".illustrative-disclaimer")?.textContent || null,
                controls: document.querySelectorAll(".scene-control").length,
                boardButtons: document.querySelectorAll(".board-button-hit").length,
                boardArt: Boolean(document.querySelector(".board-art image")),
            }))
        }
        const illustrationFixture = await loadFixture("?fixture=illustration")
        assert.equal(illustrationFixture.unavailable, "true")
        assert.equal(illustrationFixture.motors, 0)
        assert.equal(illustrationFixture.wires, 0)
        assert.match(illustrationFixture.notice, /Motor illustration unavailable/)
        assert.equal(illustrationFixture.disclaimer, null)
        assert.equal(illustrationFixture.controls, 2)
        assert.equal(illustrationFixture.boardButtons, 2)
        const anchorsFixture = await loadFixture("?fixture=anchors")
        assert.equal(anchorsFixture.anchorsValid, "false")
        assert.equal(anchorsFixture.motors, 2)
        assert.equal(anchorsFixture.wires, 0)
        assert.match(anchorsFixture.notice, /invalid anchors/)
        assert.equal(anchorsFixture.controls, 2)
        assert.equal(anchorsFixture.boardButtons, 2)
        const recoveredFixture = await loadFixture("")
        assert.equal(recoveredFixture.unavailable, "false")
        assert.equal(recoveredFixture.anchorsValid, "true")
        assert.equal(recoveredFixture.motors, 2)
        assert.equal(recoveredFixture.wires, 4)
        assert.equal(recoveredFixture.notice, null)
        await fixturePage.close()
        checks.push("D16 unavailable illustration / invalid anchors fallback preserves controls and recovers on valid asset anchors PASS")

        // Four visual combination screenshots (portrait/landscape x hidden/used).
        await sendContext({ usage: "unused", layout: "landscape", runState: "waiting", programGeneration: 7, contextSeq: 1 })
        await sleep(140)
        await page.screenshot({ path: path.join(EVIDENCE, "feature937-landscape-hidden.png") })
        await sendContext({ usage: "used", layout: "landscape", runState: "live", programGeneration: 8, contextSeq: 1 })
        await sendInner({ v: 1, type: "motor-enable", enabled: true }, 1, { generation: 8, emitterEpoch: "native-8" })
        await sendInner({ v: 1, type: "motor", motor: "left", direction: "forward", speed: 80 }, 2, { generation: 8, emitterEpoch: "native-8" })
        await sendInner({ v: 1, type: "motor", motor: "right", direction: "backward", speed: 40 }, 3, { generation: 8, emitterEpoch: "native-8" })
        await sleep(300)
        await page.screenshot({ path: path.join(EVIDENCE, "feature937-landscape-motors.png") })
        await sendContext({ usage: "used", layout: "portrait", runState: "live", programGeneration: 8, contextSeq: 2 })
        await sleep(300)
        await page.screenshot({ path: path.join(EVIDENCE, "feature937-portrait-motors.png") })
        await sendContext({ usage: "unused", layout: "portrait", runState: "waiting", programGeneration: 9, contextSeq: 1 })
        await sleep(180)
        await page.screenshot({ path: path.join(EVIDENCE, "feature937-portrait-hidden.png") })
        checks.push("four visual combinations captured (portrait/landscape x hidden/motors) PASS")

        assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join("; ")}`)
        const summary = {
            date: new Date().toISOString(),
            feature: "#937 responsive conditional 2D SVG TT motors",
            candidate: "pxt-simx-board feature/937-responsive-svg-motors",
            checks,
            measurements,
            screenshots: fs.readdirSync(EVIDENCE).filter(name => name.endsWith(".png")).sort(),
            requests: [...new Set(requests)].sort(),
            pageErrors,
        }
        fs.writeFileSync(path.join(EVIDENCE, "browser-checks.json"), JSON.stringify(summary, null, 2) + "\n")
        console.log(JSON.stringify(summary, null, 2))
    } finally {
        await browser.close()
        await server.httpServer.close()
    }
}

main().catch(error => {
    console.error(error)
    process.exitCode = 1
})
