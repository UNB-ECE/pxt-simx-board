import test from "node:test"
import assert from "node:assert/strict"

import {
    CHANNEL,
    PROTOCOL_VERSION,
    applyDriverEvent,
    applySessionBind,
    createSessionBoundMessage,
    failManaged,
    initialManaged,
    initialState,
    ledIntensityFromOpacity,
    matrixChanged,
    parseMessage,
    pixelCss,
    reduce,
    resolveParentOrigin,
    SESSION_BIND_KEYS,
    SESSION_BOUND_KEYS,
    validateManagedInnerMessage,
    validateSessionBind,
} from "../src/protocol.js"

test("channel matches the approved-repo key", () => {
    assert.equal(CHANNEL, "unb-ece/pxt-unbdev-board")
    assert.equal(PROTOCOL_VERSION, 1)
})

test("initial state is idle, enabled and stopped", () => {
    const state = initialState()
    assert.equal(state.status, "waiting")
    assert.deepEqual(state.blixel.pixels, [0, 0, 0, 0, 0])
    assert.equal(state.blixel.brightness, 255)
    assert.equal(state.motors.enabled, true)
    assert.deepEqual(state.motors.left, { direction: "brake", speed: 0 })
    assert.deepEqual(state.motors.right, { direction: "brake", speed: 0 })
    assert.deepEqual(state.diagnostics, [])
})

test("state snapshot keeps enabled default until explicitly disabled", () => {
    const state = reduce(initialState(), {
        v: 1,
        type: "state",
        blixel: { pixels: [0, 0, 0, 0, 0], brightness: 255 },
        motors: {
            enabled: false,
            left: { direction: "brake", speed: 0 },
            right: { direction: "brake", speed: 0 },
        },
    })
    assert.equal(state.motors.enabled, true)
    const active = reduce(initialState(), {
        v: 1,
        type: "state",
        blixel: { pixels: [0, 0, 0, 0, 0], brightness: 255 },
        motors: {
            enabled: false,
            left: { direction: "forward", speed: 40 },
            right: { direction: "brake", speed: 0 },
        },
    })
    assert.equal(active.motors.enabled, true)
    const disabled = reduce(active, { v: 1, type: "motor-enable", enabled: false })
    assert.equal(disabled.motors.enabled, false)
    const keptDisabled = reduce(disabled, {
        v: 1,
        type: "state",
        blixel: { pixels: [0, 0, 0, 0, 0], brightness: 255 },
        motors: {
            enabled: false,
            left: { direction: "forward", speed: 40 },
            right: { direction: "brake", speed: 0 },
        },
    })
    assert.equal(keptDisabled.motors.enabled, false)
})

test("init resets the panel", () => {
    const live = reduce(initialState(), {
        v: 1,
        type: "blixel",
        pixels: [0xff0000, 0, 0, 0, 0],
        brightness: 10,
    })
    const reset = reduce(live, { v: 1, type: "init", caps: ["blixel", "motors"] })
    assert.equal(reset.status, "waiting")
    assert.deepEqual(reset.blixel.pixels, [0, 0, 0, 0, 0])
    assert.equal(reset.blixel.brightness, 255)
})

test("state replaces the full snapshot", () => {
    const state = reduce(initialState(), {
        v: 1,
        type: "state",
        blixel: { pixels: [1, 2, 3, 4, 5], brightness: 64 },
        motors: {
            enabled: true,
            left: { direction: "forward", speed: 30 },
            right: { direction: "brake", speed: 99 },
        },
    })
    assert.equal(state.status, "live")
    assert.deepEqual(state.blixel.pixels, [1, 2, 3, 4, 5])
    assert.equal(state.blixel.brightness, 64)
    assert.equal(state.motors.enabled, true)
    assert.deepEqual(state.motors.left, { direction: "forward", speed: 30 })
    assert.deepEqual(state.motors.right, { direction: "brake", speed: 0 })
})

test("blixel updates pixels and brightness independently", () => {
    const state = reduce(initialState(), {
        v: 1,
        type: "blixel",
        pixels: [0x00ff00, 0, 0, 0, 0],
        brightness: 40,
    })
    assert.equal(state.status, "live")
    assert.equal(state.blixel.pixels[0], 0x00ff00)
    assert.equal(state.blixel.brightness, 40)
})

test("motor updates only the named side", () => {
    const state = reduce(initialState(), {
        v: 1,
        type: "motor",
        motor: "right",
        direction: "backward",
        speed: 55,
    })
    assert.deepEqual(state.motors.right, { direction: "backward", speed: 55 })
    assert.deepEqual(state.motors.left, { direction: "brake", speed: 0 })
})

test("brake forces speed to zero", () => {
    const state = reduce(initialState(), {
        v: 1,
        type: "motor",
        motor: "left",
        direction: "brake",
        speed: 80,
    })
    assert.deepEqual(state.motors.left, { direction: "brake", speed: 0 })
})

test("motor-enable keeps the last commands", () => {
    const moving = reduce(initialState(), {
        v: 1,
        type: "motor",
        motor: "left",
        direction: "forward",
        speed: 50,
    })
    const state = reduce(moving, { v: 1, type: "motor-enable", enabled: true })
    assert.equal(state.motors.enabled, true)
    assert.deepEqual(state.motors.left, { direction: "forward", speed: 50 })
})

test("unknown message types are recorded, not rendered", () => {
    const state = reduce(initialState(), { v: 1, type: "mystery" })
    assert.equal(state.status, "waiting")
    assert.match(state.diagnostics[0], /unknown message type: mystery/)
})

test("unknown motor side is ignored and recorded", () => {
    const state = reduce(initialState(), {
        v: 1,
        type: "motor",
        motor: "middle",
        direction: "forward",
        speed: 10,
    })
    assert.deepEqual(state.motors.left, { direction: "brake", speed: 0 })
    assert.match(state.diagnostics[0], /unknown motor side/)
})

test("pixels are padded, truncated, masked and clamped", () => {
    const state = reduce(initialState(), {
        v: 1,
        type: "blixel",
        pixels: [-1, 0x1ffffff, "nope"],
        brightness: 999,
    })
    assert.equal(state.blixel.pixels.length, 5)
    assert.equal(state.blixel.pixels[0], 0xffffff)
    assert.equal(state.blixel.pixels[1], 0xffffff)
    assert.equal(state.blixel.pixels[2], 0)
    assert.equal(state.blixel.pixels[4], 0)
    assert.equal(state.blixel.brightness, 255)
})

test("newer protocol versions are noted but applied", () => {
    const state = reduce(initialState(), {
        v: 2,
        type: "blixel",
        pixels: [0xff0000, 0, 0, 0, 0],
        brightness: 255,
    })
    assert.equal(state.blixel.pixels[0], 0xff0000)
    assert.match(state.diagnostics.join(" "), /newer than/)
})

test("driver events change status without erasing state", () => {
    const live = reduce(initialState(), {
        v: 1,
        type: "blixel",
        pixels: [0x123456, 0, 0, 0, 0],
        brightness: 10,
    })
    const stopped = applyDriverEvent(live, { type: "stop" })
    assert.equal(stopped.status, "stopped")
    assert.equal(stopped.blixel.pixels[0], 0x123456)
    const running = applyDriverEvent(stopped, { type: "run" })
    assert.equal(running.status, "live")
})

test("parseMessage rejects malformed input", () => {
    assert.equal(parseMessage(""), null)
    assert.equal(parseMessage("not json"), null)
    assert.equal(parseMessage("[]"), null)
    assert.equal(parseMessage("{}"), null)
    assert.deepEqual(parseMessage('{"type":"init"}'), { type: "init" })
})

test("pixelCss applies brightness", () => {
    assert.equal(pixelCss(0xff0000, 255), "rgb(255 0 0)")
    assert.equal(pixelCss(0x0000ff, 0), "rgb(0 0 0)")
    assert.equal(pixelCss(0xffffff, 128), "rgb(128 128 128)")
})

test("reducer never mutates its input", () => {
    const state = initialState()
    const snapshot = JSON.stringify(state)
    reduce(state, { v: 1, type: "motor", motor: "left", direction: "forward", speed: 9 })
    reduce(state, { v: 1, type: "blixel", pixels: [1, 2, 3, 4, 5], brightness: 1 })
    assert.equal(JSON.stringify(state), snapshot)
})

test("led opacity maps back to native brightness without a boolean threshold", () => {
    assert.equal(ledIntensityFromOpacity(0), 0)
    assert.equal(ledIntensityFromOpacity(-1), 0)
    assert.equal(ledIntensityFromOpacity(1), 1)
    // Native opacity for 20% brightness: (51/255 * 155 + 100) / 255.
    assert.equal(ledIntensityFromOpacity(0.5137), 0.2)
    // Native opacity for a barely lit pixel still produces a tiny glow.
    assert.ok(ledIntensityFromOpacity(0.3945) > 0)
    assert.equal(ledIntensityFromOpacity(0.3945), 0.004)
})

test("matrix comparison preserves intermediate brightness updates", () => {
    const idle = Array(25).fill(0)
    const low = idle.map((_, index) => (index === 0 ? 0.2 : 0))
    const medium = idle.map((_, index) => (index === 0 ? 0.6 : 0))
    assert.equal(matrixChanged(idle, idle), false)
    assert.equal(matrixChanged(idle, low), true)
    assert.equal(matrixChanged(low, medium), true)
    assert.equal(matrixChanged(low, low.map(value => value + 0.001)), false)
})

// Feature #937 presentation-context and fenced-command contracts.

import {
    applyFencedInnerMessage,
    applyFencedLifecycle,
    applyPresentationContext,
    initialPresentation,
    parseFencedLifecycle,
    validateFence,
    validatePresentationContext,
} from "../src/protocol.js"

const FRAME = "sim-frame-17"
const validContext = (overrides = {}) => ({
    type: "simx-presentation-context",
    v: 1,
    channel: CHANNEL,
    frameId: FRAME,
    programGeneration: 1,
    contextSeq: 1,
    usage: "used",
    layout: "portrait",
    runState: "waiting",
    ...overrides,
})

test("initial presentation defaults safe, board-only, portrait", () => {
    assert.deepEqual(initialPresentation(), {
        active: false,
        frameId: null,
        generation: 0,
        contextSeq: 0,
        fenceSeq: 0,
        usage: "unknown",
        layout: "portrait",
        runState: "waiting",
    })
    assert.deepEqual(initialState().presentation, initialPresentation())
})

test("valid presentation context is normalized and strict schema is enforced", () => {
    const context = validatePresentationContext(validContext(), FRAME)
    assert.deepEqual(context, {
        frameId: FRAME,
        generation: 1,
        contextSeq: 1,
        usage: "used",
        layout: "portrait",
        runState: "waiting",
    })
    assert.equal(validatePresentationContext(validContext(), "sim-frame-other"), null)
    const invalid = [
        validContext({ v: 2 }),
        validContext({ type: "other" }),
        validContext({ channel: "other" }),
        validContext({ frameId: "" }),
        validContext({ programGeneration: 0 }),
        validContext({ programGeneration: 1.5 }),
        validContext({ contextSeq: -1 }),
        validContext({ contextSeq: Number.MAX_SAFE_INTEGER + 1 }),
        validContext({ usage: "maybe" }),
        validContext({ layout: "sideways" }),
        validContext({ runState: "paused" }),
        { ...validContext(), extra: true },
        { ...validContext(), source: "/path/project.ts" },
    ]
    for (const value of invalid) {
        assert.equal(validatePresentationContext(value, FRAME), null, JSON.stringify(value))
    }
    assert.equal(validatePresentationContext(null), null)
    assert.equal(validatePresentationContext([]), null)
})

test("context application is idempotent, stale-safe and generation reset", () => {
    let state = initialState()
    const c1 = validatePresentationContext(validContext(), FRAME)
    state = applyPresentationContext(state, c1)
    state = applyFencedInnerMessage(state, { v: 1, type: "blixel", pixels: [0xff0000, 0, 0, 0, 0], brightness: 50 }, 1)
    assert.equal(state.presentation.active, true)
    assert.equal(state.presentation.usage, "used")
    assert.equal(state.blixel.pixels[0], 0xff0000)
    assert.equal(state.status, "waiting")
    // Replay/older contextSeq does not mutate.
    const same = applyPresentationContext(state, c1)
    assert.equal(same, state)
    // Same generation layout toggle keeps commands/output and generation.
    const c2 = validatePresentationContext(validContext({
        contextSeq: 2,
        layout: "landscape",
        runState: "live",
    }), FRAME)
    const landscape = applyPresentationContext(state, c2)
    assert.equal(landscape.presentation.layout, "landscape")
    assert.equal(landscape.presentation.generation, 1)
    assert.equal(landscape.blixel.pixels[0], 0xff0000)
    assert.equal(landscape.status, "live")
    // Old generation rejected.
    const stale = validatePresentationContext(validContext({
        programGeneration: 1, contextSeq: 3, layout: "portrait",
    }), FRAME)
    const cNew = validatePresentationContext(validContext({
        programGeneration: 2, contextSeq: 1, usage: "unused", runState: "live",
    }), FRAME)
    assert.ok(stale && cNew)
    const reset = applyPresentationContext(applyPresentationContext(landscape, cNew), stale)
    assert.equal(reset.presentation.generation, 2)
    assert.equal(reset.presentation.usage, "unused")
    assert.equal(reset.presentation.fenceSeq, 0)
    assert.deepEqual(reset.blixel.pixels, [0, 0, 0, 0, 0])
    // New generation resets transient commands even when runState is live.
    assert.deepEqual(reset.motors.left, { direction: "brake", speed: 0 })
})

test("fenced command envelope requires exact schema, frame, generation and monotonic seq", () => {
    let state = applyPresentationContext(initialState(), validatePresentationContext(validContext(), FRAME))
    const presentation = state.presentation
    const fence = {
        v: 1,
        channel: CHANNEL,
        frameId: FRAME,
        programGeneration: 1,
        seq: 1,
        emitterEpoch: "sim-frame-16-1",
    }
    assert.equal(validateFence(fence, presentation, FRAME), true)
    assert.equal(validateFence({ ...fence, seq: 0 }, presentation, FRAME), false)
    assert.equal(validateFence({ ...fence, seq: -4 }, presentation, FRAME), false)
    assert.equal(validateFence({ ...fence, seq: 1.5 }, presentation, FRAME), false)
    assert.equal(validateFence({ ...fence, programGeneration: 2 }, presentation, FRAME), false)
    assert.equal(validateFence({ ...fence, frameId: "sim-frame-99" }, presentation, FRAME), false)
    assert.equal(validateFence({ ...fence, channel: "other" }, presentation, FRAME), false)
    assert.equal(validateFence({ ...fence, v: 2 }, presentation, FRAME), false)
    assert.equal(validateFence({ ...fence, emitterEpoch: "" }, presentation, FRAME), false)
    assert.equal(validateFence({ ...fence, extra: 1 }, presentation, FRAME), false)
    const { emitterEpoch, ...noEpoch } = fence
    assert.equal(validateFence(noEpoch, presentation, FRAME), false)
    // After a packet at seq 1, replaying seq 1 is rejected.
    state = applyFencedInnerMessage(state, { v: 1, type: "motor", motor: "left", direction: "forward", speed: 60 }, 1)
    assert.equal(state.presentation.fenceSeq, 1)
    assert.equal(validateFence(fence, state.presentation, FRAME), false)
    assert.equal(validateFence({ ...fence, seq: 2 }, state.presentation, FRAME), true)
})

test("fenced lifecycle validates exact schema and halts without erasing eligibility", () => {
    let state = applyPresentationContext(initialState(), validatePresentationContext(validContext({
        runState: "live",
    }), FRAME))
    state = applyFencedInnerMessage(state, { v: 1, type: "motor-enable", enabled: true }, 1)
    state = applyFencedInnerMessage(state, { v: 1, type: "motor", motor: "left", direction: "forward", speed: 80 }, 2)
    assert.equal(state.motors.enabled, true)
    const lifecycle = {
        type: "simx-fenced",
        v: 1,
        channel: CHANNEL,
        frameId: FRAME,
        programGeneration: 1,
        seq: 3,
        kind: "stop",
        payload: null,
    }
    const parsed = parseFencedLifecycle(lifecycle, state.presentation, FRAME)
    assert.deepEqual(parsed, { kind: "stop", seq: 3, generation: 1 })
    assert.equal(parseFencedLifecycle({ ...lifecycle, payload: {} }, state.presentation, FRAME), null)
    assert.equal(parseFencedLifecycle({ ...lifecycle, payload: undefined }, state.presentation, FRAME), null)
    assert.equal(parseFencedLifecycle({ ...lifecycle, kind: "pause" }, state.presentation, FRAME), null)
    assert.equal(parseFencedLifecycle({ ...lifecycle, seq: 2 }, state.presentation, FRAME), null)
    assert.equal(parseFencedLifecycle({ ...lifecycle, extra: 1 }, state.presentation, FRAME), null)
    const stopped = applyFencedLifecycle(state, parsed)
    assert.equal(stopped.status, "stopped")
    assert.equal(stopped.presentation.runState, "stopped")
    assert.equal(stopped.presentation.usage, "used")
    assert.equal(stopped.motors.enabled, true)
    assert.deepEqual(stopped.motors.left, { direction: "forward", speed: 80 })
    assert.equal(stopped.presentation.fenceSeq, 3)
})

test("fenced inner message preserves run state and advances fence sequence", () => {
    const state = applyPresentationContext(initialState(), validatePresentationContext(validContext({
        runState: "live",
    }), FRAME))
    const next = applyFencedInnerMessage(state, { v: 1, type: "blixel", pixels: [0x00ff00], brightness: 30 }, 4)
    assert.equal(next.presentation.fenceSeq, 4)
    assert.equal(next.status, "live")
    assert.equal(next.blixel.pixels[0], 0x00ff00)
    assert.equal(next.blixel.brightness, 30)
})

// ---------------------------------------------------------------------------
// Feature #1079 managed session bind/ack and strict managed message schemas
// ---------------------------------------------------------------------------

const DIGEST_A = "sha256:" + "a".repeat(64)
const DIGEST_B = "sha256:" + "b".repeat(64)

/** Build one valid strict v1 bind envelope for managed-session tests. */
function validBind(overrides = {}) {
    return {
        type: "simx-session-bind",
        v: 1,
        sessionId: "session-1-1",
        generation: 1,
        contextSeq: 1,
        channel: CHANNEL,
        protocolVersion: 1,
        frameId: FRAME,
        artifactDigest: DIGEST_A,
        targetBuildDigest: DIGEST_B,
        usage: "used",
        layout: "portrait",
        runState: "waiting",
        ...overrides,
    }
}

test("managed bind uses exact bind keys and emits an exact 8-key bound echo", () => {
    assert.equal(SESSION_BIND_KEYS.length, 13)
    assert.equal(SESSION_BOUND_KEYS.length, 8)
    const result = validateSessionBind(validBind(), { frameId: FRAME })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.deepEqual(Object.keys(result.bind).sort(), [...SESSION_BIND_KEYS].sort())
    assert.deepEqual(Object.keys(result.boundMessage).sort(), [...SESSION_BOUND_KEYS].sort())
    assert.deepEqual(result.boundMessage, {
        type: "simx-session-bound",
        v: 1,
        sessionId: "session-1-1",
        generation: 1,
        contextSeq: 1,
        channel: CHANNEL,
        protocolVersion: 1,
        frameId: FRAME,
    })
    assert.deepEqual(createSessionBoundMessage(result.bind), result.boundMessage)
})

test("managed bind rejects missing/extra keys, bad fields and wrong frame with zero state", () => {
    const base = validBind()
    const missing = Object.fromEntries(Object.entries(base).filter(([key]) => key !== "usage"))
    const invalid = [
        null,
        [],
        missing,
        { ...base, extra: true },
        { ...base, type: "simx-session-bind-other" },
        { ...base, v: 0 },
        { ...base, v: 1.5 },
        { ...base, protocolVersion: 0 },
        { ...base, sessionId: "" },
        { ...base, sessionId: "bad\nid" },
        { ...base, generation: 0 },
        { ...base, generation: 1.5 },
        { ...base, contextSeq: 0 },
        { ...base, contextSeq: Number.MAX_SAFE_INTEGER + 1 },
        { ...base, artifactDigest: "a".repeat(64) },
        { ...base, targetBuildDigest: "sha256:short" },
        { ...base, usage: "maybe" },
        { ...base, layout: "diagonal" },
        { ...base, runState: "paused" },
        { ...base, frameId: "" },
    ]
    for (const value of invalid) {
        const result = validateSessionBind(value, { frameId: FRAME })
        assert.equal(result.ok, false, JSON.stringify(value))
        assert.equal(result.dropped, true)
        assert.equal(result.stateChanged, false)
        assert.equal(result.code, "SX_HANDSHAKE_SCHEMA", JSON.stringify(value))
    }
    const frameMismatch = validateSessionBind(validBind(), { frameId: "other-frame" })
    assert.equal(frameMismatch.ok, false)
    assert.equal(frameMismatch.code, "SX_ORIGIN_OR_SOURCE_MISMATCH")
    const wrongChannel = validateSessionBind(validBind({ channel: "wrong/channel" }), { frameId: FRAME })
    assert.equal(wrongChannel.code, "SX_CHANNEL_MISMATCH")
    assert.equal(wrongChannel.failClosed, true)
    for (const [field, value] of [["v", 2], ["protocolVersion", 2]]) {
        const result = validateSessionBind(validBind({ [field]: value }), { frameId: FRAME })
        assert.equal(result.ok, false)
        assert.equal(result.code, "SX_PROTOCOL_UNSUPPORTED", `${field}=${value}`)
        assert.equal(result.failClosed, true)
    }
    for (const [field, value] of [["v", 0], ["protocolVersion", 0]]) {
        const result = validateSessionBind(validBind({ [field]: value }), { frameId: FRAME })
        assert.equal(result.ok, false)
        assert.equal(result.code, "SX_HANDSHAKE_SCHEMA")
    }
})

test("managed bind installs a generation and resets transient state only for newer generations", () => {
    const first = validateSessionBind(validBind({ usage: "used", layout: "landscape", runState: "live" }), { frameId: FRAME })
    assert.equal(first.ok, true)
    const installed = applySessionBind(initialState(), first.bind)
    assert.equal(installed.ok, true)
    assert.equal(installed.state.managed.bound, true)
    assert.equal(installed.state.managed.generation, 1)
    assert.equal(installed.state.managed.sessionId, "session-1-1")
    assert.equal(installed.state.presentation.active, true)
    assert.equal(installed.state.presentation.generation, 1)
    assert.equal(installed.state.presentation.contextSeq, 1)
    assert.equal(installed.state.presentation.usage, "used")
    assert.equal(installed.state.presentation.layout, "landscape")
    assert.equal(installed.state.presentation.runState, "live")
    assert.equal(installed.state.status, "live")

    const dirty = applyFencedInnerMessage(
        installed.state,
        { v: 1, type: "blixel", pixels: [0xff0000, 0, 0, 0, 0], brightness: 12 },
        1,
    )
    assert.equal(dirty.blixel.pixels[0], 0xff0000)
    // Duplicate of the active generation is rejected with zero mutation.
    const duplicate = applySessionBind(dirty, first.bind)
    assert.equal(duplicate.ok, false)
    assert.equal(duplicate.code, "SX_STALE_GENERATION_OR_SEQ")
    assert.equal(duplicate.state, dirty)
    // Newer generation resets transient output/commands/diagnostics.
    const second = validateSessionBind(validBind({
        sessionId: "session-2-2", generation: 2, contextSeq: 1,
        usage: "unused", layout: "portrait", runState: "waiting",
    }), { frameId: FRAME })
    assert.equal(second.ok, true)
    const reset = applySessionBind(dirty, second.bind)
    assert.equal(reset.ok, true)
    assert.deepEqual(reset.state.blixel.pixels, [0, 0, 0, 0, 0])
    assert.equal(reset.state.motors.enabled, false)
    assert.deepEqual(reset.state.diagnostics, [])
    assert.equal(reset.state.presentation.generation, 2)
    assert.equal(reset.state.presentation.fenceSeq, 0)
    assert.equal(reset.state.managed.generation, 2)
    // A retired (older) generation is rejected without mutation.
    const retired = applySessionBind(reset.state, first.bind)
    assert.equal(retired.ok, false)
    assert.equal(retired.code, "SX_STALE_GENERATION_OR_SEQ")
    assert.equal(retired.state, reset.state)
    // A failed terminal state cannot accept another bind.
    const failed = failManaged(dirty, "SX_PROTOCOL_UNSUPPORTED")
    assert.equal(failed.managed.failed, true)
    assert.equal(failed.managed.code, "SX_PROTOCOL_UNSUPPORTED")
    assert.equal(failed.blixel.pixels[0], 0xff0000)
    assert.equal(applySessionBind(failed, second.bind).ok, false)
})

test("strict managed inner schemas accept real v1 payloads and reject malformed/newer ones", () => {
    const validMessages = [
        { v: 1, type: "init", caps: ["blixel", "motors"] },
        { type: "init", v: 1 },
        { v: 1, type: "ready" },
        { type: "caps", supported: ["blixel"], unsupported: ["buttons"] },
        { v: 1, type: "blixel", pixels: [1, 2, 3, 4, 5], brightness: 128 },
        { type: "blixel", pixels: [1, 2, 3, 4, 5] },
        { v: 1, type: "motor", motor: "left", direction: "forward", speed: 50 },
        { v: 1, type: "motor-enable", enabled: true },
        {
            v: 1,
            type: "state",
            blixel: { pixels: [1, 2, 3, 4, 5], brightness: 64 },
            motors: {
                enabled: true,
                left: { direction: "forward", speed: 30 },
                right: { direction: "brake", speed: 0 },
            },
        },
        { v: 1, type: "unsupported", feature: "servo" },
    ]
    for (const message of validMessages) {
        const result = validateManagedInnerMessage(message)
        assert.equal(result.ok, true, `${JSON.stringify(message)} -> ${JSON.stringify(result)}`)
    }
    const invalid = [
        { type: "init", v: 1, caps: ["blixel", "blixel"] },
        { type: "init", v: 1, caps: "blixel" },
        { type: "init", v: 1, extra: 1 },
        { type: "init" },
        { type: "ready", v: 1, extra: 1 },
        { type: "caps", supported: ["a"] },
        { type: "caps", supported: "no", unsupported: [] },
        { type: "blixel", pixels: [1, 2, 3] },
        { type: "blixel", pixels: [0, 0, 0, 0, 0x1000000] },
        { type: "blixel", pixels: [1, 2, 3, 4, 5], brightness: 256 },
        { type: "blixel", pixels: [1, 2, 3, 4, 5], extra: true },
        { type: "motor", motor: "middle", direction: "forward", speed: 10 },
        { type: "motor", motor: "left", direction: "sideways", speed: 10 },
        { type: "motor", motor: "left", direction: "forward", speed: 101 },
        { type: "motor", motor: "left", direction: "forward", speed: 10, extra: 1 },
        { type: "motor-enable", enabled: "yes" },
        { type: "state", blixel: { pixels: [1, 2, 3, 4, 5], brightness: 1 }, motors: {
            enabled: true, left: { direction: "brake", speed: 0 },
        } },
        { type: "state", blixel: { pixels: [1, 2, 3, 4, 5], brightness: 1, extra: 1 }, motors: {
            enabled: true, left: { direction: "brake", speed: 0 }, right: { direction: "brake", speed: 0 },
        } },
        { type: "unsupported", feature: "" },
        { type: "unsupported", feature: "x".repeat(100) },
        { type: "mystery", v: 1 },
        { type: "blixel", v: 0, pixels: [1, 2, 3, 4, 5] },
    ]
    for (const message of invalid) {
        const result = validateManagedInnerMessage(message)
        assert.equal(result.ok, false, JSON.stringify(message))
        assert.equal(result.dropped, true)
        assert.equal(result.stateChanged, false)
        assert.equal(result.code, "SX_HANDSHAKE_SCHEMA", JSON.stringify(message))
    }
    for (const message of [
        { type: "ready", v: 2 },
        { type: "init", v: 2 },
        { type: "blixel", v: 2, pixels: [1, 2, 3, 4, 5] },
    ]) {
        const result = validateManagedInnerMessage(message)
        assert.equal(result.ok, false)
        assert.equal(result.code, "SX_PROTOCOL_UNSUPPORTED")
        assert.equal(result.failClosed, true)
    }
})

test("parent origin parsing trusts only exact origins and falls back fail-closed", () => {
    assert.equal(resolveParentOrigin("https://editor.example", "https://panel.example"), "https://editor.example")
    assert.equal(resolveParentOrigin("https://editor.example/", "https://panel.example"), "https://editor.example")
    assert.equal(resolveParentOrigin("http://localhost:5173", "http://localhost:4199"), "http://localhost:5173")
    for (const bad of [
        "", null, undefined, "*", "https://editor.example/path",
        "https://editor.example?x=1", "javascript:alert(1)", "null", "not a url",
    ]) {
        assert.equal(resolveParentOrigin(bad, "https://panel.example"), "https://panel.example",
            JSON.stringify(bad))
    }
    assert.deepEqual(initialManaged(), {
        active: false, bound: false, failed: false, code: null,
        sessionId: null, generation: 0, contextSeq: 0, channel: CHANNEL,
        protocolVersion: 0, frameId: null, artifactDigest: null,
        targetBuildDigest: null, usage: "unknown", layout: "portrait", runState: "waiting",
    })
})
