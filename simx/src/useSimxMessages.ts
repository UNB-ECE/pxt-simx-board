import { useCallback, useEffect, useRef, useState } from "react"
import {
    CHANNEL,
    PROTOCOL_VERSION,
    applyFencedInnerMessage,
    applyFencedLifecycle,
    applyPresentationContext,
    applySessionBind,
    failManaged,
    initialState,
    parseFencedLifecycle,
    parseMessage,
    resolveParentOrigin,
    validateManagedInnerMessage,
    validateSessionBind,
    validateFence,
    validatePresentationContext,
} from "./protocol.js"
import type { SimxMessage, SimxState } from "./protocol.js"
import type { SimulatorControlMessage, SimulatorMessage } from "./external/types"
import { notifyHost } from "./simxHost"

const RETRY_DELAYS_MS = [0, 500, 1500, 3000]

/** Read the trusted parent origin from the URL, failing closed to our origin. */
function readParentOrigin(): string {
    const params = new URLSearchParams(window.location.search)
    return resolveParentOrigin(params.get("parentOrigin"), window.location.origin)
}

/** Read the driver-assigned frameId from the URL hash. */
function readFrameId(): string {
    return window.location.hash.replace(/^#/, "")
}

interface QueuedPacket {
    message: SimxMessage
    seq: number
}

/**
 * Owns the message channel with the host/code extension.
 *
 * Legacy/#937 behavior is preserved until a strict `simx-session-bind` is
 * accepted: only strict presentation context and fenced packets from the
 * parent window are applied; unfenced state packets are ignored. Once a bind
 * is accepted, the panel enters managed mode: it echoes the exact
 * `simx-session-bound` ack, resets transient state per generation, enforces
 * exact bind/context/fence/inner schemas and fails closed on newer protocols.
 */
export function useSimxMessages(): SimxState {
    const [state, setState] = useState<SimxState>(() => initialState())
    const stateRef = useRef<SimxState>(state)
    stateRef.current = state

    /** Commit a next state only when it is a new object. */
    const commit = useCallback((next: SimxState) => {
        if (next === stateRef.current) return
        stateRef.current = next
        setState(next)
    }, [])

    useEffect(() => {
        const origin = readParentOrigin()
        const frameId = readFrameId()
        const embedded = window.parent !== window
        const pending: QueuedPacket[] = []
        const retries: number[] = []
        let animationFrame = 0
        let sawState = false
        let lastFenceSeq = 0

        /** Send one channel-framed packet to the trusted parent origin. */
        const sendPacket = (message: object) => {
            if (!embedded) return
            const data = new TextEncoder().encode(JSON.stringify(message))
            window.parent.postMessage(
                { type: "messagepacket", channel: CHANNEL, data },
                origin,
            )
        }

        /** Send the legacy ready probe requesting a state snapshot. */
        const sendReady = () => sendPacket({ v: PROTOCOL_VERSION, type: "ready" })

        /** Send the exact raw managed bind acknowledgement to the parent. */
        const sendBound = (boundMessage: object) => {
            if (!embedded) return
            window.parent.postMessage(boundMessage, origin)
        }

        /** Cancel all pending legacy ready retry timers. */
        const clearRetries = () => {
            while (retries.length) window.clearTimeout(retries.pop())
        }

        /** Drop queued packets and any scheduled animation-frame flush. */
        const clearPending = () => {
            pending.length = 0
            if (animationFrame) {
                window.cancelAnimationFrame(animationFrame)
                animationFrame = 0
            }
        }

        /** Apply queued fenced packets in order on the next animation frame. */
        const flush = () => {
            animationFrame = 0
            if (pending.length === 0) return
            const next = pending.reduce(
                (acc, item) => applyFencedInnerMessage(acc, item.message, item.seq),
                stateRef.current,
            )
            pending.length = 0
            commit(next)
        }

        /** Queue one validated inner message for the next frame flush. */
        const enqueue = (message: SimxMessage, seq: number) => {
            pending.push({ message, seq })
            if (!animationFrame) {
                animationFrame = window.requestAnimationFrame(flush)
            }
        }

        /** Fail the managed session closed and tell the host it is unavailable. */
        const closeManaged = (code: string) => {
            clearPending()
            clearRetries()
            lastFenceSeq = 0
            commit(failManaged(stateRef.current, code))
            notifyHost("simx-unavailable")
        }

        /** Route one parent-origin message event. */
        const onMessage = (event: MessageEvent) => {
            if (embedded && event.source !== window.parent) return
            if (event.origin !== origin) return
            if (embedded && !frameId) return
            const data = event.data as SimulatorMessage | undefined
            if (!data || typeof data.type !== "string") return
            const currentManaged = stateRef.current.managed

            // A failed managed session stays disabled; only a fresh iframe may
            // establish a new session.
            if (currentManaged.failed) return

            if (data.type === "simx-session-bind") {
                const result = validateSessionBind(data, {
                    frameId: embedded ? frameId : (frameId || undefined),
                    expectedChannel: CHANNEL,
                })
                if (!result.ok) {
                    if (result.failClosed && result.code) closeManaged(result.code)
                    return
                }
                const bind = result.bind
                const boundMessage = result.boundMessage
                if (!bind || !boundMessage) return
                if (currentManaged.bound && bind.generation <= currentManaged.generation) {
                    // Duplicate/retired generation: drop with zero mutation.
                    return
                }
                // A newer generation resets all transient panel state.
                clearPending()
                clearRetries()
                lastFenceSeq = 0
                sawState = false
                const applied = applySessionBind(stateRef.current, bind)
                if (!applied.ok) return
                commit(applied.state)
                sendBound(boundMessage)
                return
            }

            if (data.type === "simx-presentation-context") {
                const context = validatePresentationContext(data, embedded ? frameId : undefined)
                if (!context) return
                const managed = stateRef.current.managed
                if (managed.bound) {
                    // Managed contexts must stay on the bound generation/frame
                    // and advance contextSeq monotonically.
                    if (context.generation !== managed.generation
                        || context.frameId !== managed.frameId) return
                }
                const currentPresentation = stateRef.current.presentation
                // Stale/replayed contexts must be rejected before touching the
                // current generation's pending queue or fence baseline.
                if (context.generation < currentPresentation.generation) return
                if (context.generation === currentPresentation.generation
                    && context.contextSeq <= currentPresentation.contextSeq) return
                const generationChanged = context.generation > currentPresentation.generation
                if (generationChanged) {
                    pending.length = 0
                    if (animationFrame) {
                        window.cancelAnimationFrame(animationFrame)
                        animationFrame = 0
                    }
                    lastFenceSeq = 0
                }
                commit(applyPresentationContext(stateRef.current, context))
                return
            }

            if (data.type === "simx-fenced") {
                const managed = stateRef.current.managed
                const lifecycle = parseFencedLifecycle(
                    data,
                    stateRef.current.presentation,
                    embedded ? frameId : undefined,
                )
                if (!lifecycle) return
                if (managed.bound
                    && (lifecycle.generation !== managed.generation
                        || !stateRef.current.presentation.active)) return
                if (lifecycle.generation !== stateRef.current.presentation.generation) return
                if (lifecycle.seq <= lastFenceSeq) return
                lastFenceSeq = lifecycle.seq
                if (lifecycle.kind === "stop" || lifecycle.kind === "killed") {
                    pending.length = 0
                    if (animationFrame) {
                        window.cancelAnimationFrame(animationFrame)
                        animationFrame = 0
                    }
                    commit(applyFencedLifecycle(stateRef.current, lifecycle))
                } else {
                    commit(applyFencedLifecycle(stateRef.current, lifecycle))
                    sendReady()
                }
                return
            }

            if (data.type === "messagepacket") {
                const packet = data as SimulatorControlMessage & { simxFence?: unknown }
                if (packet.channel !== CHANNEL) return
                const managed = stateRef.current.managed
                if (managed.bound && packet.channel !== managed.channel) return
                const presentation = stateRef.current.presentation
                if (!presentation.active) return
                if (!validateFence(packet.simxFence, presentation, embedded ? frameId : undefined)) return
                const fence = packet.simxFence as { seq: number; programGeneration: number }
                if (fence.programGeneration !== presentation.generation) return
                if (managed.bound && fence.programGeneration !== managed.generation) return
                if (fence.seq <= lastFenceSeq) return
                const text = new TextDecoder().decode(new Uint8Array(packet.data))
                const message = parseMessage(text)
                if (!message) return
                let innerMessage = message as SimxMessage
                if (managed.bound) {
                    // Strict managed schema validation happens before any
                    // sequence/state mutation. Newer protocols fail closed.
                    const validated = validateManagedInnerMessage(message)
                    if (!validated.ok) {
                        if (validated.failClosed && validated.code) closeManaged(validated.code)
                        return
                    }
                    if (!validated.message) return
                    innerMessage = validated.message
                }
                lastFenceSeq = fence.seq
                if (message.type === "state") {
                    sawState = true
                    clearRetries()
                } else if (message.type === "init") {
                    sendReady()
                }
                enqueue(innerMessage, fence.seq)
            }
        }

        window.addEventListener("message", onMessage)

        if (embedded) {
            if (frameId) {
                window.parent.postMessage({ type: "ready", frameid: frameId }, origin)
            }
            RETRY_DELAYS_MS.forEach(delay => {
                retries.push(window.setTimeout(() => {
                    if (!sawState) sendReady()
                }, delay))
            })
        }

        return () => {
            window.removeEventListener("message", onMessage)
            clearRetries()
            if (animationFrame) window.cancelAnimationFrame(animationFrame)
        }
    }, [commit])

    return state
}
