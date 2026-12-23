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

// Feature #1079: exact session handshake field sets shared with the host
// guard. The v1 bind carries presentation hints; the ack echoes only the
// identity/sequence fields so the host can validate an exact echo.
export const SESSION_BIND_KEYS = Object.freeze([
    "type", "v", "sessionId", "generation", "contextSeq", "channel",
    "protocolVersion", "frameId", "artifactDigest", "targetBuildDigest",
    "usage", "layout", "runState",
])
export const SESSION_BOUND_KEYS = Object.freeze([
    "type", "v", "sessionId", "generation", "contextSeq", "channel",
    "protocolVersion", "frameId",
])

// Stable fail-closed codes used by the managed session adapter on the panel.
export const MANAGED_CODES = Object.freeze({
    protocolUnsupported: "SX_PROTOCOL_UNSUPPORTED",
    channelMismatch: "SX_CHANNEL_MISMATCH",
    handshakeSchema: "SX_HANDSHAKE_SCHEMA",
    staleGenerationOrSeq: "SX_STALE_GENERATION_OR_SEQ",
    originOrSourceMismatch: "SX_ORIGIN_OR_SOURCE_MISMATCH",
    frameNotFresh: "SX_FRAME_NOT_FRESH",
    panelUnavailable: "SX_PANEL_UNAVAILABLE",
})

const DIRECTIONS = ["forward", "backward", "brake"]
const SIDES = ["left", "right"]
const MAX_DIAGNOSTICS = 20
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/
const MANAGED_MESSAGE_TYPES = [
    "init", "ready", "caps", "blixel", "motor", "motor-enable", "state",
    "unsupported",
]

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
        managed: initialManaged(),
    }
}

// Default managed-session status for legacy panels and fresh generations.
// `active` + `bound` become true only after a strict simx-session-bind; a
// protocol/channel failure marks `failed` and stops all further mutation.
export function initialManaged() {
    return {
        active: false,
        bound: false,
        failed: false,
        code: null,
        sessionId: null,
        generation: 0,
        contextSeq: 0,
        channel: CHANNEL,
        protocolVersion: 0,
        frameId: null,
        artifactDigest: null,
        targetBuildDigest: null,
        usage: "unknown",
        layout: "portrait",
        runState: "waiting",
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
                managed: state.managed ? { ...state.managed } : initialManaged(),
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
            managed: state.managed ? { ...state.managed } : initialManaged(),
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

// ---------------------------------------------------------------------------
// Feature #1079 managed session validation and state transitions
// ---------------------------------------------------------------------------

/** True when an object only carries keys from the allowed strict set. */
function hasOnlyAllowedKeys(value, allowed) {
    if (!isPlainObject(value)) return false
    return Object.keys(value).every(key => allowed.includes(key))
}

/** True when every required key is an own property of the object. */
function hasRequiredKeys(value, required) {
    return isPlainObject(value)
        && required.every(key => Object.prototype.hasOwnProperty.call(value, key))
}

/** True when a value is a bounded, non-empty printable label. */
function isSafeLabel(value, maxLength = 128) {
    if (typeof value !== "string") return false
    const trimmed = value.trim()
    return trimmed.length > 0 && trimmed.length <= maxLength
        && !/[\u0000-\u001f\u007f]/.test(trimmed)
}

/** True when a value is a canonical sha256 content digest string. */
function isDigestValue(value) {
    return typeof value === "string" && DIGEST_PATTERN.test(value)
}

/** Validate a strictly-integer inner protocol version field. */
function validateMessageVersion(value, { required = false } = {}) {
    if (value === undefined) {
        return required
            ? { ok: false, code: MANAGED_CODES.handshakeSchema, reason: "message.v is required." }
            : { ok: true }
    }
    if (!isPositiveSafeInteger(value)) {
        return { ok: false, code: MANAGED_CODES.handshakeSchema, reason: "message.v must be a positive safe integer." }
    }
    if (value !== PROTOCOL_VERSION) {
        return {
            ok: false,
            code: MANAGED_CODES.protocolUnsupported,
            reason: `Protocol version ${value} is not supported in managed mode.`,
            failClosed: true,
        }
    }
    return { ok: true }
}

/**
 * Resolve the trusted parent origin for the panel. Only an exact
 * `scheme://host[:port]` origin from the URL query is accepted; malformed or
 * path-bearing values fall back to the panel's own origin (fail closed).
 */
export function resolveParentOrigin(rawValue, ownOrigin) {
    const fallback = typeof ownOrigin === "string" && ownOrigin ? ownOrigin : "null"
    if (typeof rawValue !== "string" || !rawValue) return fallback
    try {
        const parsed = new URL(rawValue)
        const normalized = rawValue.replace(/\/$/, "")
        if (parsed.origin !== "null" && parsed.origin === normalized) return parsed.origin
    } catch {
        // Invalid origin text falls through to the own-origin fallback.
    }
    return fallback
}

/** Build the exact v1 panel-to-host ack for a validated bind. */
export function createSessionBoundMessage(bind) {
    return {
        type: "simx-session-bound",
        v: PROTOCOL_VERSION,
        sessionId: bind.sessionId,
        generation: bind.generation,
        contextSeq: bind.contextSeq,
        channel: bind.channel,
        protocolVersion: bind.protocolVersion,
        frameId: bind.frameId,
    }
}

/**
 * Strictly validate a `simx-session-bind` envelope. Returns a normalized bind
 * and exact ack on success, or a zero-mutation rejection with a stable code.
 * Source/origin/frameId binding is enforced here using the expected URL-hash
 * frameId; newer/unsupported protocol and channel mismatches request fail
 * closed handling in managed mode.
 */
export function validateSessionBind(value, expected = {}) {
    const reject = (code, reason, failClosed = false) => ({
        ok: false,
        dropped: true,
        stateChanged: false,
        code,
        reason,
        ...(failClosed ? { failClosed: true } : {}),
    })
    if (!isPlainObject(value) || !hasExactKeys(value, SESSION_BIND_KEYS)) {
        return reject(MANAGED_CODES.handshakeSchema,
            "simx-session-bind must have the exact session bind keys.")
    }
    if (value.type !== "simx-session-bind") {
        return reject(MANAGED_CODES.handshakeSchema, "The bind message type is invalid.")
    }
    if (typeof value.v !== "number" || !Number.isSafeInteger(value.v) || value.v < 1) {
        return reject(MANAGED_CODES.handshakeSchema, "bind.v must be a positive safe integer.")
    }
    if (value.v !== PROTOCOL_VERSION) {
        return reject(MANAGED_CODES.protocolUnsupported,
            `Protocol version ${value.v} is not supported in managed mode.`, true)
    }
    if (typeof value.protocolVersion !== "number"
        || !Number.isSafeInteger(value.protocolVersion) || value.protocolVersion < 1) {
        return reject(MANAGED_CODES.handshakeSchema,
            "bind.protocolVersion must be a positive safe integer.")
    }
    if (value.protocolVersion !== PROTOCOL_VERSION) {
        return reject(MANAGED_CODES.protocolUnsupported,
            `Protocol version ${value.protocolVersion} is not supported in managed mode.`, true)
    }
    const expectedChannel = expected.expectedChannel || CHANNEL
    if (value.channel !== CHANNEL || value.channel !== expectedChannel) {
        return reject(MANAGED_CODES.channelMismatch,
            "The bind channel does not match the approved simulator channel.", true)
    }
    if (!isSafeLabel(value.frameId, 160)) {
        return reject(MANAGED_CODES.handshakeSchema, "bind.frameId is invalid.")
    }
    if (expected.frameId !== undefined && value.frameId !== expected.frameId) {
        return reject(MANAGED_CODES.originOrSourceMismatch,
            "The bind frameId does not match the panel URL-hash frameId.")
    }
    if (!isSafeLabel(value.sessionId, 160)) {
        return reject(MANAGED_CODES.handshakeSchema, "bind.sessionId is invalid.")
    }
    if (!isPositiveSafeInteger(value.generation) || !isPositiveSafeInteger(value.contextSeq)) {
        return reject(MANAGED_CODES.handshakeSchema,
            "bind.generation and bind.contextSeq must be positive safe integers.")
    }
    if (!isDigestValue(value.artifactDigest) || !isDigestValue(value.targetBuildDigest)) {
        return reject(MANAGED_CODES.handshakeSchema,
            "bind artifactDigest and targetBuildDigest must be canonical sha256 digests.")
    }
    if (!USAGE_VALUES.includes(value.usage)
        || !LAYOUT_VALUES.includes(value.layout)
        || !RUN_STATE_VALUES.includes(value.runState)) {
        return reject(MANAGED_CODES.handshakeSchema,
            "bind usage/layout/runState are invalid.")
    }
    const bind = {
        type: value.type,
        v: value.v,
        sessionId: value.sessionId,
        generation: value.generation,
        contextSeq: value.contextSeq,
        channel: value.channel,
        protocolVersion: value.protocolVersion,
        frameId: value.frameId,
        artifactDigest: value.artifactDigest,
        targetBuildDigest: value.targetBuildDigest,
        usage: value.usage,
        layout: value.layout,
        runState: value.runState,
    }
    return { ok: true, bind, boundMessage: createSessionBoundMessage(bind) }
}

/**
 * Apply a validated bind to panel state. Duplicate/older generations are
 * rejected with zero mutation; a newer generation resets all transient
 * command/output state before installing the new session and presentation
 * baseline. The ack is produced separately by createSessionBoundMessage.
 */
export function applySessionBind(state, bind) {
    const current = (state && state.managed) || initialManaged()
    if (current.failed) {
        return {
            ok: false,
            state,
            stateChanged: false,
            code: current.code || MANAGED_CODES.protocolUnsupported,
            reason: "The managed panel is already disabled after a protocol failure.",
        }
    }
    if (!bind || !isPositiveSafeInteger(bind.generation) || !isPositiveSafeInteger(bind.contextSeq)) {
        return {
            ok: false,
            state,
            stateChanged: false,
            code: MANAGED_CODES.handshakeSchema,
            reason: "A validated bind is required.",
        }
    }
    if (current.bound && bind.generation <= current.generation) {
        return {
            ok: false,
            state,
            stateChanged: false,
            code: MANAGED_CODES.staleGenerationOrSeq,
            reason: bind.generation === current.generation
                ? "Duplicate session generation bind rejected."
                : "Retired session generation bind rejected.",
        }
    }
    const presentation = {
        active: true,
        frameId: bind.frameId,
        generation: bind.generation,
        contextSeq: bind.contextSeq,
        fenceSeq: 0,
        usage: bind.usage,
        layout: bind.layout,
        runState: bind.runState,
    }
    const fresh = initialState()
    const managed = {
        active: true,
        bound: true,
        failed: false,
        code: null,
        sessionId: bind.sessionId,
        generation: bind.generation,
        contextSeq: bind.contextSeq,
        channel: bind.channel,
        protocolVersion: bind.protocolVersion,
        frameId: bind.frameId,
        artifactDigest: bind.artifactDigest,
        targetBuildDigest: bind.targetBuildDigest,
        usage: bind.usage,
        layout: bind.layout,
        runState: bind.runState,
    }
    const next = {
        ...fresh,
        protocol: bind.protocolVersion,
        status: statusForRunState(bind.runState),
        presentation,
        managed,
    }
    return { ok: true, state: next, stateChanged: true }
}

/** Enter the terminal fail-closed managed state without mutating simulated data. */
export function failManaged(state, code) {
    const current = (state && state.managed) || initialManaged()
    const nextCode = code || MANAGED_CODES.protocolUnsupported
    if (current.failed && current.code === nextCode) return state
    return {
        ...state,
        managed: {
            ...current,
            active: false,
            bound: false,
            failed: true,
            code: nextCode,
        },
    }
}

/** True when a pixels array is five finite integers within 24-bit range. */
function validPixelsStrict(value) {
    return Array.isArray(value) && value.length === PIXEL_COUNT
        && value.every(pixel => typeof pixel === "number" && Number.isInteger(pixel)
            && pixel >= 0 && pixel <= 0xffffff)
}

/** True when a motor descriptor has exact direction/speed keys. */
function validMotorStrict(value) {
    if (!isPlainObject(value) || !hasExactKeys(value, ["direction", "speed"])) return false
    if (!DIRECTIONS.includes(value.direction)) return false
    return typeof value.speed === "number" && Number.isFinite(value.speed)
        && value.speed >= 0 && value.speed <= 100
}

/** True when brightness is an integer from 0 through 255. */
function validBrightnessStrict(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255
}

/**
 * Strictly validate one inner board message for managed sessions. Unknown
 * types, missing/extra keys, wrong field types and newer protocol versions are
 * rejected; newer/unsupported versions signal fail-closed handling.
 */
export function validateManagedInnerMessage(value) {
    const reject = (code, reason, failClosed = false) => ({
        ok: false,
        dropped: true,
        stateChanged: false,
        code,
        reason,
        ...(failClosed ? { failClosed: true } : {}),
    })
    if (!isPlainObject(value) || typeof value.type !== "string"
        || !MANAGED_MESSAGE_TYPES.includes(value.type)) {
        return reject(MANAGED_CODES.handshakeSchema,
            "The managed panel message type is missing or unknown.")
    }
    const type = value.type
    const schema = {
        init: { required: ["type", "v"], allowed: ["type", "v", "caps"] },
        ready: { required: ["type", "v"], allowed: ["type", "v"] },
        caps: { required: ["type", "supported", "unsupported"], allowed: ["type", "supported", "unsupported", "v"] },
        blixel: { required: ["type", "pixels"], allowed: ["type", "pixels", "brightness", "v"] },
        motor: { required: ["type", "motor", "direction", "speed"], allowed: ["type", "motor", "direction", "speed", "v"] },
        "motor-enable": { required: ["type", "enabled"], allowed: ["type", "enabled", "v"] },
        state: { required: ["type", "blixel", "motors"], allowed: ["type", "blixel", "motors", "v"] },
        unsupported: { required: ["type", "feature"], allowed: ["type", "feature", "v"] },
    }[type]
    if (!hasOnlyAllowedKeys(value, schema.allowed) || !hasRequiredKeys(value, schema.required)) {
        return reject(MANAGED_CODES.handshakeSchema,
            `Managed panel message ${type} has missing or unexpected fields.`)
    }
    const versionCheck = validateMessageVersion(value.v, {
        required: schema.required.includes("v"),
    })
    if (!versionCheck.ok) {
        return reject(versionCheck.code, versionCheck.reason, !!versionCheck.failClosed)
    }
    if (type === "init") {
        if (value.caps !== undefined) {
            if (!Array.isArray(value.caps) || value.caps.length > 64
                || value.caps.some(label => !isSafeLabel(label, 64))
                || new Set(value.caps).size !== value.caps.length) {
                return reject(MANAGED_CODES.handshakeSchema,
                    "init.caps must be a bounded array of unique capability labels.")
            }
        }
        return {
            ok: true,
            message: {
                type: "init",
                v: value.v,
                ...(value.caps !== undefined ? { caps: [...value.caps] } : {}),
            },
        }
    }
    if (type === "ready") {
        return { ok: true, message: { type: "ready", v: value.v } }
    }
    if (type === "caps") {
        if (!Array.isArray(value.supported) || !Array.isArray(value.unsupported)
            || value.supported.some(label => !isSafeLabel(label, 64))
            || value.unsupported.some(label => !isSafeLabel(label, 64))) {
            return reject(MANAGED_CODES.handshakeSchema,
                "caps.supported and caps.unsupported must be arrays of capability labels.")
        }
        return {
            ok: true,
            message: {
                type: "caps",
                supported: [...value.supported],
                unsupported: [...value.unsupported],
            },
        }
    }
    if (type === "blixel") {
        if (!validPixelsStrict(value.pixels)) {
            return reject(MANAGED_CODES.handshakeSchema,
                "blixel.pixels must contain five finite integer LED values.")
        }
        if (value.brightness !== undefined && !validBrightnessStrict(value.brightness)) {
            return reject(MANAGED_CODES.handshakeSchema,
                "blixel.brightness must be an integer from 0 to 255.")
        }
        return {
            ok: true,
            message: {
                type: "blixel",
                pixels: [...value.pixels],
                ...(value.brightness !== undefined ? { brightness: value.brightness } : {}),
            },
        }
    }
    if (type === "motor") {
        if (!SIDES.includes(value.motor)) {
            return reject(MANAGED_CODES.handshakeSchema, "motor.motor must be left or right.")
        }
        if (!DIRECTIONS.includes(value.direction)) {
            return reject(MANAGED_CODES.handshakeSchema, "motor.direction is invalid.")
        }
        if (typeof value.speed !== "number" || !Number.isFinite(value.speed)
            || value.speed < 0 || value.speed > 100) {
            return reject(MANAGED_CODES.handshakeSchema,
                "motor.speed must be a number from 0 to 100.")
        }
        return {
            ok: true,
            message: {
                type: "motor",
                motor: value.motor,
                direction: value.direction,
                speed: value.speed,
            },
        }
    }
    if (type === "motor-enable") {
        if (typeof value.enabled !== "boolean") {
            return reject(MANAGED_CODES.handshakeSchema, "motor-enable.enabled must be a boolean.")
        }
        return { ok: true, message: { type: "motor-enable", enabled: value.enabled } }
    }
    if (type === "state") {
        if (!isPlainObject(value.blixel)
            || !hasExactKeys(value.blixel, ["pixels", "brightness"])
            || !validPixelsStrict(value.blixel.pixels)
            || !validBrightnessStrict(value.blixel.brightness)) {
            return reject(MANAGED_CODES.handshakeSchema,
                "state.blixel must contain strict pixels and brightness fields.")
        }
        if (!isPlainObject(value.motors)
            || !hasExactKeys(value.motors, ["enabled", "left", "right"])
            || typeof value.motors.enabled !== "boolean"
            || !validMotorStrict(value.motors.left)
            || !validMotorStrict(value.motors.right)) {
            return reject(MANAGED_CODES.handshakeSchema,
                "state.motors must contain enabled, left and right with strict fields.")
        }
        return {
            ok: true,
            message: {
                type: "state",
                blixel: { pixels: [...value.blixel.pixels], brightness: value.blixel.brightness },
                motors: {
                    enabled: value.motors.enabled,
                    left: { direction: value.motors.left.direction, speed: value.motors.left.speed },
                    right: { direction: value.motors.right.direction, speed: value.motors.right.speed },
                },
            },
        }
    }
    if (type === "unsupported") {
        if (!isSafeLabel(value.feature, 96)) {
            return reject(MANAGED_CODES.handshakeSchema,
                "unsupported.feature must be a bounded capability label.")
        }
        return { ok: true, message: { type: "unsupported", feature: value.feature.trim() } }
    }
    return reject(MANAGED_CODES.handshakeSchema, "Unknown managed panel message.")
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
