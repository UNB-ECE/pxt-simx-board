// Protocol v1 for the UNB Dev Board simulator panel, plus the Feature #937
// presentation-context and fenced-command contracts.
//
// This module is dependency-free on purpose: it is plain ESM so the same file
// can be unit-tested with `node --test` and imported by the React app.

export const CHANNEL = "unb-ece/pxt-unbdev-board"
export const PROTOCOL_VERSION = 1
export const PIXEL_COUNT = 5
export const USAGE_VALUES = ["unknown", "unused", "used"]
export const LAYOUT_VALUES = ["portrait", "landscape"]
export const RUN_STATE_VALUES = ["waiting", "live", "stopped"]
export const FENCED_KINDS = ["run", "stop", "killed"]

const DIRECTIONS = ["forward", "backward", "brake"]
const SIDES = ["left", "right"]
const MAX_DIAGNOSTICS = 20

export function initialPresentation() {
    return {
        active: false,
        frameId: null,
        generation: 0,
        contextSeq: 0,
        fenceSeq: 0,
        usage: "unknown",
        layout: "portrait",
        runState: "waiting",
    }
}

export function initialState() {
    return {
        status: "waiting",
        protocol: 0,
        blixel: { pixels: [0, 0, 0, 0, 0], brightness: 255 },
        motors: {
            // The motor driver defaults to enabled with both channels stopped.
            enabled: true,
            left: { direction: "brake", speed: 0 },
            right: { direction: "brake", speed: 0 },
        },
        unsupported: [],
        diagnostics: [],
        presentation: initialPresentation(),
    }
}

function clamp(value, min, max) {
    const n = typeof value === "number" ? value : Number(value)
    if (!Number.isFinite(n)) return min
    return Math.min(max, Math.max(min, Math.round(n)))
}

function normalizePixel(value) {
    const n = Number(value)
    if (!Number.isFinite(n)) return 0
    return Math.trunc(n) & 0xffffff
}

export function normalizePixels(value) {
    const list = Array.isArray(value) ? value : []
    const pixels = []
    for (let i = 0; i < PIXEL_COUNT; i += 1) pixels.push(normalizePixel(list[i]))
    return pixels
}

function normalizeMotor(value, fallback) {
    const source = value && typeof value === "object" ? value : {}
    const direction = DIRECTIONS.includes(source.direction)
        ? source.direction
        : fallback.direction
    const speed = direction === "brake" ? 0 : clamp(source.speed, 0, 100)
    return { direction, speed }
}

function withDiagnostic(state, message) {
    if (state.diagnostics.includes(message)) return state
    return {
        ...state,
        diagnostics: [...state.diagnostics, message].slice(-MAX_DIAGNOSTICS),
    }
}

function statusForRunState(runState) {
    if (runState === "live") return "live"
    if (runState === "stopped") return "stopped"
    return "waiting"
}

export function parseMessage(text) {
    if (typeof text !== "string" || text.length === 0) return null
    let value
    try {
        value = JSON.parse(text)
    } catch {
        return null
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return null
    if (typeof value.type !== "string") return null
    return value
}

function isPositiveSafeInteger(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function isPlainObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value)
}

const CONTEXT_KEYS = [
    "type", "v", "channel", "frameId", "programGeneration", "contextSeq",
    "usage", "layout", "runState",
]
const FENCE_KEYS = [
    "v", "channel", "frameId", "programGeneration", "seq", "emitterEpoch",
]
const LIFECYCLE_KEYS = [
    "type", "v", "channel", "frameId", "programGeneration", "seq", "kind", "payload",
]

/** Strict schema: every required key present, no unknown fields allowed. */
function hasExactKeys(value, keys) {
    const own = Object.keys(value)
    return own.length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
}

function validFenceFields(fence, presentation, currentFrameId) {
    if (!isPlainObject(fence) || !presentation) return false
    if (fence.v !== 1 || fence.channel !== CHANNEL) return false
    if (typeof fence.frameId !== "string" || !fence.frameId) return false
    if (currentFrameId !== undefined && fence.frameId !== currentFrameId) return false
    if (!isPositiveSafeInteger(fence.programGeneration)) return false
    if (!isPositiveSafeInteger(fence.seq)) return false
    if (fence.programGeneration !== presentation.generation) return false
    if (fence.seq <= presentation.fenceSeq) return false
    return true
}

export function validatePresentationContext(value, expectedFrameId) {
    if (!isPlainObject(value) || !hasExactKeys(value, CONTEXT_KEYS)) return null
    if (value.type !== "simx-presentation-context" || value.v !== 1) return null
    if (value.channel !== CHANNEL) return null
    if (typeof value.frameId !== "string" || !value.frameId) return null
    if (expectedFrameId !== undefined && value.frameId !== expectedFrameId) return null
    if (!isPositiveSafeInteger(value.programGeneration)) return null
    if (!isPositiveSafeInteger(value.contextSeq)) return null
    if (!USAGE_VALUES.includes(value.usage)) return null
    if (!LAYOUT_VALUES.includes(value.layout)) return null
    if (!RUN_STATE_VALUES.includes(value.runState)) return null
    return {
        frameId: value.frameId,
        generation: value.programGeneration,
        contextSeq: value.contextSeq,
        usage: value.usage,
        layout: value.layout,
        runState: value.runState,
    }
}

export function validateFence(fence, presentation, currentFrameId) {
    if (!isPlainObject(fence) || !hasExactKeys(fence, FENCE_KEYS)) return false
    if (typeof fence.emitterEpoch !== "string" || !fence.emitterEpoch) return false
    return validFenceFields(fence, presentation, currentFrameId)
}

export function parseFencedLifecycle(value, presentation, currentFrameId) {
    if (!isPlainObject(value) || !hasExactKeys(value, LIFECYCLE_KEYS)) return null
    if (value.type !== "simx-fenced" || value.v !== 1) return null
    if (value.channel !== CHANNEL) return null
    if (!isPositiveSafeInteger(value.programGeneration)) return null
    if (!isPositiveSafeInteger(value.seq)) return null
    if (!FENCED_KINDS.includes(value.kind)) return null
    if (value.payload !== null) return null
    if (!validFenceFields(value, presentation, currentFrameId)) return null
    return { kind: value.kind, seq: value.seq, generation: value.programGeneration }
}

export function reduce(state, message) {
    if (!message || typeof message.type !== "string") return state

    const version = Number(message.v)
    const base = Number.isFinite(version) && version > PROTOCOL_VERSION
        ? withDiagnostic(state, `protocol v${version} is newer than v${PROTOCOL_VERSION}`)
        : state

    switch (message.type) {
        case "init":
            return {
                ...initialState(),
                protocol: Number.isFinite(version) ? version : PROTOCOL_VERSION,
                presentation: state.presentation ? { ...state.presentation } : initialPresentation(),
            }

        case "state": {
            const left = normalizeMotor(
                message.motors && message.motors.left,
                base.motors.left,
            )
            const right = normalizeMotor(
                message.motors && message.motors.right,
                base.motors.right,
            )
            const reportedEnabled = Boolean(message.motors && message.motors.enabled)
            // Extensions that rely on the default state may report enabled
            // false in the initial snapshot. The simulator default is enabled
            // and stopped, so a false snapshot only preserves an explicit
            // disable already delivered via motor-enable.
            return {
                ...base,
                status: "live",
                protocol: Number.isFinite(version) ? version : base.protocol,
                blixel: {
                    pixels: normalizePixels(message.blixel && message.blixel.pixels),
                    brightness: clamp(
                        message.blixel && message.blixel.brightness,
                        0,
                        255,
                    ),
                },
                motors: {
                    enabled: reportedEnabled || base.motors.enabled,
                    left,
                    right,
                },
            }
        }

        case "blixel":
            return {
                ...base,
                status: "live",
                blixel: {
                    pixels: normalizePixels(message.pixels),
                    brightness: clamp(
                        message.brightness === undefined
                            ? base.blixel.brightness
                            : message.brightness,
                        0,
                        255,
                    ),
                },
            }

        case "motor": {
            if (!SIDES.includes(message.motor)) {
                return withDiagnostic(base, `unknown motor side: ${message.motor}`)
            }
            const side = message.motor
            return {
                ...base,
                status: "live",
                motors: {
                    ...base.motors,
                    [side]: normalizeMotor(message, base.motors[side]),
                },
            }
        }

        case "motor-enable":
            return {
                ...base,
                status: "live",
                motors: {
                    ...base.motors,
                    enabled: Boolean(message.enabled),
                },
            }

        case "unsupported": {
            const feature = typeof message.feature === "string"
                ? message.feature
                : "unknown feature"
            const unsupported = base.unsupported.includes(feature)
                ? base.unsupported
                : [...base.unsupported, feature]
            return { ...base, unsupported }
        }

        default:
            return withDiagnostic(base, `unknown message type: ${message.type}`)
    }
}

export function applyPresentationContext(state, context) {
    if (!context) return state
    const current = state.presentation || initialPresentation()
    if (context.generation < current.generation) return state
    if (context.generation === current.generation && context.contextSeq <= current.contextSeq) {
        return state
    }
    const generationChanged = context.generation !== current.generation
    const presentation = {
        ...current,
        active: true,
        frameId: context.frameId,
        generation: context.generation,
        contextSeq: context.contextSeq,
        fenceSeq: generationChanged ? 0 : current.fenceSeq,
        usage: context.usage,
        layout: context.layout,
        runState: context.runState,
    }
    if (generationChanged) {
        // New program/run generation resets transient command projection and
        // angles; view-only/fullscreen transitions keep the same generation.
        const fresh = initialState()
        return {
            ...fresh,
            diagnostics: state.diagnostics,
            unsupported: state.unsupported,
            presentation,
            status: statusForRunState(context.runState),
        }
    }
    return {
        ...state,
        presentation,
        status: statusForRunState(context.runState),
    }
}

export function applyFencedLifecycle(state, lifecycle) {
    if (!lifecycle) return state
    const current = state.presentation || initialPresentation()
    const presentation = {
        ...current,
        fenceSeq: lifecycle.seq,
        runState: lifecycle.kind === "run" ? "live" : "stopped",
    }
    return {
        ...state,
        presentation,
        status: statusForRunState(presentation.runState),
    }
}

export function applyFencedInnerMessage(state, message, seq) {
    if (!message) return state
    const current = state.presentation || initialPresentation()
    const next = reduce(state, message)
    return {
        ...next,
        presentation: { ...current, fenceSeq: seq },
        status: statusForRunState(current.runState),
    }
}

export function applyDriverEvent(state, event) {
    if (!event || typeof event.type !== "string") return state
    if (event.type === "run") return { ...state, status: "live" }
    if (event.type === "stop" || event.type === "killed") {
        return { ...state, status: "stopped" }
    }
    return state
}

export function pixelCss(pixel, brightness) {
    const value = normalizePixel(pixel)
    const scale = clamp(brightness, 0, 255) / 255
    const r = Math.round(((value >> 16) & 0xff) * scale)
    const g = Math.round(((value >> 8) & 0xff) * scale)
    const b = Math.round((value & 0xff) * scale)
    return `rgb(${r} ${g} ${b})`
}

// Convert the main simulator's `.sim-led` opacity into normalized 0..1
// intensity. The micro:bit simulator maps a lit LED to opacity
// (brightness/255 * 155 + 100)/255, so a plain opacity threshold would lose
// low and intermediate brightness levels.
export function ledIntensityFromOpacity(opacity) {
    const n = Number(opacity)
    if (!Number.isFinite(n) || n <= 0) return 0
    const brightness = (n * 255 - 100) / 155
    return Math.round(Math.max(0, Math.min(1, brightness)) * 1000) / 1000
}

export function matrixChanged(previous, next, tolerance = 0.005) {
    if (!Array.isArray(previous) || previous.length !== next.length) return true
    for (let i = 0; i < next.length; i += 1) {
        if (Math.abs((previous[i] || 0) - (next[i] || 0)) > tolerance) return true
    }
    return false
}
