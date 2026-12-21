// Headless browser integration checks for the Feature #1079 strict managed
// SimX session bind/ack handshake against the production build.
//
// Verifies exact 8-key ack echo, generation reset, duplicate/malformed bind
// rejection with zero state mutation, strict managed inner-message schema
// sequencing and fail-closed newer-protocol handling. Legacy/#937 behavior is
// covered by test/browser.mjs and unchanged.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { preview } from "vite"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const EVIDENCE = path.resolve(process.env.EVIDENCE_DIR || path.join(ROOT, "test-artifacts"))
const CHANNEL = "unb-ece/pxt-unbdev-board"
const FRAME_ID = "sim-frame-managed"
const ARTIFACT_DIGEST = "sha256:" + "a".repeat(64)
const TARGET_BUILD_DIGEST = "sha256:" + "b".repeat(64)
const BOUND_KEYS = [
    "type", "v", "sessionId", "generation", "contextSeq", "channel",
    "protocolVersion", "frameId",
]
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Load puppeteer (or puppeteer-core) from env, platform checkout or node_modules. */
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
            const puppeteer = mod.default || mod
            if (typeof puppeteer.launch === "function") return puppeteer
        } catch {
            // Try the next candidate.
        }
    }
    return null
}

/** Find a local Chrome executable. */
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
#panel{width:100%;height:100%;border:0;display:block}
</style></head><body>
<iframe id="panel" name="panel" src="/#${FRAME_ID}" title="UNB panel"></iframe>
<script>
window.__messages = [];
window.addEventListener("message", event => {
    const data = event.data || {};
    let copy;
    try { copy = JSON.parse(JSON.stringify(data)); } catch { copy = null; }
    const record = { origin: event.origin, data: copy };
    if (data.type === "messagepacket") {
        try { record.text = new TextDecoder().decode(new Uint8Array(data.data)); } catch { record.text = null; }
    }
    window.__messages.push(record);
});
</script></body></html>`

/** Build one strict v1 managed bind fixture. */
function bindMessage(overrides = {}) {
    return {
        type: "simx-session-bind",
        v: 1,
        sessionId: "session-1-1",
        generation: 1,
        contextSeq: 1,
        channel: CHANNEL,
        protocolVersion: 1,
        frameId: FRAME_ID,
        artifactDigest: ARTIFACT_DIGEST,
        targetBuildDigest: TARGET_BUILD_DIGEST,
        usage: "used",
        layout: "landscape",
        runState: "live",
        ...overrides,
    }
}

/** Build one presentation context for the given managed generation. */
function contextMessage(overrides = {}) {
    return {
        type: "simx-presentation-context",
        v: 1,
        channel: CHANNEL,
        frameId: FRAME_ID,
        programGeneration: 1,
        contextSeq: 2,
        usage: "used",
        layout: "landscape",
        runState: "live",
        ...overrides,
    }
}

/** Build one fenced messagepacket carrying a JSON inner board message. */
function packetMessage(inner, seq, overrides = {}) {
    const generation = overrides.programGeneration || 1
    return page => page.evaluate(({ channel, frameId, generation, seq, text, fenceOverrides }) => {
        document.getElementById("panel").contentWindow.postMessage({
            type: "messagepacket",
            channel,
            data: new TextEncoder().encode(text),
            srcFrameIndex: 0,
            simxFence: {
                v: 1,
                channel,
                frameId,
                programGeneration: generation,
                seq,
                emitterEpoch: `native-${generation}`,
                ...fenceOverrides,
            },
        }, window.location.origin)
    }, {
        channel: CHANNEL,
        frameId: FRAME_ID,
        generation,
        seq,
        text: JSON.stringify(inner),
        fenceOverrides: overrides.fence || {},
    })
}

/** Run the focused managed session browser checks. */
async function main() {
    const puppeteer = await loadPuppeteer()
    if (!puppeteer) {
        const message = "puppeteer is not installed (set PUPPETEER_MODULE)"
        if (process.env.REQUIRE_BROWSER) throw new Error(`browser checks required: ${message}`)
        console.log(`managed session browser checks skipped: ${message}`)
        return
    }
    const executablePath = await findChrome(puppeteer)
    if (!executablePath) {
        const message = "Chrome executable not found (set CHROME_PATH)"
        if (process.env.REQUIRE_BROWSER) throw new Error(`browser checks required: ${message}`)
        console.log(`managed session browser checks skipped: ${message}`)
        return
    }
    const browser = await puppeteer.launch({
        headless: "new",
        executablePath,
        args: [
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
            "--no-zygote",
            "--disable-setuid-sandbox",
        ],
    })
    const server = await preview({
        root: ROOT,
        logLevel: "silent",
        preview: { host: "127.0.0.1", port: 4198, strictPort: false },
    })
    const base = server.resolvedUrls.local[0].replace(/\/$/, "")
    const pageErrors = []
    const checks = []
    const page = await browser.newPage()
    await page.setViewport({ width: 480, height: 924, deviceScaleFactor: 1 })
    await page.setRequestInterception(true)
    page.on("pageerror", error => pageErrors.push(error.message))
    page.on("request", request => {
        const url = new URL(request.url())
        if (url.origin === new URL(base).origin && url.pathname === "/__host.html") {
            return request.respond({ status: 200, contentType: "text/html", body: hostHtml })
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
        assert.ok(panel, "panel iframe did not load")
        await sleep(350)

        const hostMessages = () => page.evaluate(() => window.__messages.slice())
        const rawMessages = async type => (await hostMessages())
            .filter(record => record.data && record.data.type === type)
        const postToPanel = message => page.evaluate(msg => {
            document.getElementById("panel").contentWindow.postMessage(msg, window.location.origin)
        }, message)
        const sceneState = () => panel.evaluate(() => {
            const root = document.querySelector(".panel")
            const svg = document.querySelector(".board-scene")
            return {
                layout: root?.dataset.layout,
                usage: root?.dataset.motorUsage,
                showMotors: svg?.dataset.showMotors,
                litPixels: document.querySelectorAll(".blixel-light").length,
                statusText: document.querySelector(".sr-only")?.textContent?.trim(),
            }
        })
        const waitFor = async (fn, label, timeout = 5000) => {
            const started = Date.now()
            for (;;) {
                if (await fn()) return
                if (Date.now() - started > timeout) throw new Error(`timeout waiting for ${label}`)
                await sleep(40)
            }
        }
        const waitAcks = async count => {
            await waitFor(async () => (await rawMessages("simx-session-bound")).length >= count, `${count} bound ack(s)`)
            return rawMessages("simx-session-bound")
        }

        // Baseline legacy ready handshake and board-only portrait state.
        const baseline = await sceneState()
        assert.equal(baseline.layout, "portrait")
        assert.equal(baseline.usage, "unknown")
        assert.equal(baseline.litPixels, 0)
        assert.equal((await rawMessages("simx-session-bound")).length, 0)
        const boot = await hostMessages()
        assert.ok(boot.some(record => record.data && record.data.type === "simx-ready"), "panel ready missing")
        checks.push("legacy baseline ready and portrait board-only before bind PASS")

        // Malformed/extra-key and wrong-frame binds are rejected with zero mutation.
        await postToPanel({ ...bindMessage(), extra: true })
        await postToPanel(bindMessage({ frameId: "other-frame" }))
        await sleep(180)
        assert.equal((await rawMessages("simx-session-bound")).length, 0)
        assert.deepEqual(await sceneState(), baseline)
        checks.push("malformed/extra/wrong-frame bind rejected with zero state PASS")

        // Valid gen1 bind returns the exact 8-key raw ack and applies hints.
        await postToPanel(bindMessage())
        const acks1 = await waitAcks(1)
        const ack1 = acks1[0].data
        assert.deepEqual(Object.keys(ack1).sort(), [...BOUND_KEYS].sort())
        assert.deepEqual(ack1, {
            type: "simx-session-bound",
            v: 1,
            sessionId: "session-1-1",
            generation: 1,
            contextSeq: 1,
            channel: CHANNEL,
            protocolVersion: 1,
            frameId: FRAME_ID,
        })
        assert.equal(acks1[0].origin, new URL(base).origin)
        await waitFor(async () => {
            const state = await sceneState()
            return state.layout === "landscape" && state.usage === "used" && state.showMotors === "true"
        }, "bound presentation hints")
        checks.push("valid gen1 bind exact 8-key ack and presentation hints PASS")

        // Duplicate active generation bind is rejected without ack/state mutation.
        await postToPanel(bindMessage({ layout: "portrait", usage: "unused" }))
        await sleep(150)
        assert.equal((await rawMessages("simx-session-bound")).length, 1)
        assert.equal((await sceneState()).layout, "landscape")
        assert.equal((await sceneState()).usage, "used")
        checks.push("duplicate generation bind rejected with zero mutation PASS")

        // Managed context + strict inner schema sequencing.
        await postToPanel(contextMessage())
        await sleep(80)
        const litPacket = { v: 1, type: "blixel", pixels: [0xff0000, 0, 0, 0, 0], brightness: 200 }
        await (await packetMessage(litPacket, 1))(page)
        await waitFor(async () => (await sceneState()).litPixels === 1, "valid blixel packet applied")
        // Malformed extra-key packet at seq 2 is rejected and does not consume
        // the sequence; the next valid seq 2 packet is still accepted.
        await (await packetMessage({ ...litPacket, extra: true }, 2))(page)
        await sleep(160)
        assert.equal((await sceneState()).litPixels, 1)
        const secondPacket = { v: 1, type: "blixel", pixels: [0xff0000, 0x00ff00, 0, 0, 0], brightness: 255 }
        await (await packetMessage(secondPacket, 2))(page)
        await waitFor(async () => (await sceneState()).litPixels === 2, "valid seq 2 after malformed rejected packet")
        checks.push("managed context and strict inner schema preserve seq on malformed PASS")

        // Newer generation bind resets transient state and advances generation.
        await postToPanel(bindMessage({
            sessionId: "session-2-2",
            generation: 2,
            contextSeq: 1,
            usage: "unused",
            layout: "portrait",
            runState: "waiting",
        }))
        const acks2 = await waitAcks(2)
        assert.equal(acks2[1].data.generation, 2)
        assert.equal(acks2[1].data.sessionId, "session-2-2")
        await waitFor(async () => {
            const state = await sceneState()
            return state.layout === "portrait" && state.usage === "unused" && state.litPixels === 0
        }, "generation 2 transient reset")
        checks.push("newer generation bind resets transient state and echoes gen2 PASS")

        // Stale/retired generation bind is rejected with zero mutation.
        await postToPanel(bindMessage({ generation: 1 }))
        await sleep(150)
        assert.equal((await rawMessages("simx-session-bound")).length, 2)
        assert.equal((await sceneState()).layout, "portrait")
        checks.push("retired generation bind rejected with zero mutation PASS")

        // Newer protocol bind fails closed: no ack, unavailable notice, no
        // further managed state changes even when a valid-structure bind follows.
        const beforeFail = await sceneState()
        const unavailableBefore = (await rawMessages("simx-unavailable")).length
        await postToPanel(bindMessage({ generation: 3, sessionId: "session-3-3", v: 2 }))
        await waitFor(async () => (await rawMessages("simx-unavailable")).length > unavailableBefore,
            "fail-closed unavailable notice")
        await sleep(120)
        assert.equal((await rawMessages("simx-session-bound")).length, 2)
        assert.deepEqual(await sceneState(), beforeFail)
        await postToPanel(bindMessage({ generation: 4, sessionId: "session-4-4" }))
        await sleep(140)
        assert.equal((await rawMessages("simx-session-bound")).length, 2)
        assert.deepEqual(await sceneState(), beforeFail)
        checks.push("newer protocol bind fails closed with unavailable and zero mutation PASS")

        assert.deepEqual(pageErrors, [], `panel page errors: ${pageErrors.join("; ")}`)
        fs.mkdirSync(EVIDENCE, { recursive: true })
        fs.writeFileSync(path.join(EVIDENCE, "managed-session-evidence.json"), JSON.stringify({
            channel: CHANNEL,
            frameId: FRAME_ID,
            checks,
            pageErrors,
            hostMessageCount: (await hostMessages()).length,
        }, null, 2) + "\n")
        console.log(`managed session browser checks PASS (${checks.length} checks)`)
        for (const check of checks) console.log(`  - ${check}`)
    } finally {
        await browser.close()
        await server.close()
    }
}

main().catch(error => {
    console.error(error)
    process.exit(1)
})
