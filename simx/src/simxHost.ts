import { CHANNEL, resolveParentOrigin } from "./protocol.js"

/** Current panel iframe id from the URL hash assigned by SimulatorDriver.createFrame. */
export function readHostFrameId(): string {
    return window.location.hash.replace(/^#/, "")
}

/**
 * Posts a lifecycle message to the editor that hosts the simulator panel.
 *
 * The editor only hides its main micro:bit visualization after this panel
 * reports ready, and restores it when the panel reports unavailable. The
 * same-origin deployed editor receives these messages; a cross-origin local
 * development page silently ignores them.
 */
export function notifyHost(type: "simx-ready" | "simx-unavailable") {
    if (!window.parent || window.parent === window) return
    // Only an exact parentOrigin value from the host URL is trusted; a
    // malformed or path-bearing query value falls back to our own origin.
    const params = new URLSearchParams(window.location.search)
    const origin = resolveParentOrigin(params.get("parentOrigin"), window.location.origin)
    try {
        window.parent.postMessage(
            { type, channel: CHANNEL, frameId: readHostFrameId() || undefined },
            origin,
        )
    } catch {
        // Cross-origin local dev: the host policy simply stays inactive.
    }
}

export function sendPanelAspectRatio(value: number) {
    if (!window.parent || window.parent === window) return
    if (!Number.isFinite(value) || value < 0.25 || value > 4) return
    const params = new URLSearchParams(window.location.search)
    const origin = resolveParentOrigin(params.get("parentOrigin"), window.location.origin)
    try {
        window.parent.postMessage(
            { type: "aspectratio", channel: CHANNEL, frameid: readHostFrameId(), value },
            origin,
        )
    } catch {
        // Cross-origin host: aspect-ratio synchronization is unavailable.
    }
}
