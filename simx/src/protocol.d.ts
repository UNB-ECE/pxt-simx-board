export type MotorSide = "left" | "right"
export type MotorDirection = "forward" | "backward" | "brake"
export type PanelStatus = "waiting" | "live" | "stopped"

export interface BlixelState {
    pixels: number[]
    brightness: number
}

export interface MotorState {
    direction: MotorDirection
    speed: number
}

export interface MotorsState {
    enabled: boolean
    left: MotorState
    right: MotorState
}

export type MotorUsage = "unknown" | "unused" | "used"
export type LayoutMode = "portrait" | "landscape"
export type RunState = "waiting" | "live" | "stopped"

export interface PresentationState {
    active: boolean
    frameId: string | null
    generation: number
    contextSeq: number
    fenceSeq: number
    usage: MotorUsage
    layout: LayoutMode
    runState: RunState
}

export interface PresentationContext {
    frameId: string
    generation: number
    contextSeq: number
    usage: MotorUsage
    layout: LayoutMode
    runState: RunState
}

export interface FencedLifecycle {
    kind: "run" | "stop" | "killed"
    seq: number
    generation: number
}

export interface ManagedSessionState {
    active: boolean
    bound: boolean
    failed: boolean
    code: string | null
    sessionId: string | null
    generation: number
    contextSeq: number
    channel: string
    protocolVersion: number
    frameId: string | null
    artifactDigest: string | null
    targetBuildDigest: string | null
    usage: MotorUsage
    layout: LayoutMode
    runState: RunState
}

export interface SimxState {
    status: PanelStatus
    protocol: number
    blixel: BlixelState
    motors: MotorsState
    unsupported: string[]
    diagnostics: string[]
    presentation: PresentationState
    managed: ManagedSessionState
}

export interface SimxMessage {
    v?: number
    type: string
    pixels?: number[]
    brightness?: number
    motor?: MotorSide
    direction?: MotorDirection
    speed?: number
    enabled?: boolean
    blixel?: BlixelState
    motors?: Partial<MotorsState>
    feature?: string
    caps?: string[]
    [key: string]: unknown
}

export const CHANNEL: string
export const PROTOCOL_VERSION: number
export const PIXEL_COUNT: number
export const USAGE_VALUES: MotorUsage[]
export const LAYOUT_VALUES: LayoutMode[]
export const RUN_STATE_VALUES: RunState[]
export const FENCED_KINDS: string[]
export const SESSION_BIND_KEYS: readonly string[]
export const SESSION_BOUND_KEYS: readonly string[]
export const MANAGED_CODES: { [name: string]: string }

export function initialPresentation(): PresentationState
export function initialManaged(): ManagedSessionState
export function initialState(): SimxState
export interface SessionBindMessage {
    type: "simx-session-bind"
    v: 1
    sessionId: string
    generation: number
    contextSeq: number
    channel: string
    protocolVersion: number
    frameId: string
    artifactDigest: string
    targetBuildDigest: string
    usage: MotorUsage
    layout: LayoutMode
    runState: RunState
}

export interface SessionBoundMessage {
    type: "simx-session-bound"
    v: 1
    sessionId: string
    generation: number
    contextSeq: number
    channel: string
    protocolVersion: number
    frameId: string
}

export interface SessionBindResult {
    ok: boolean
    bind?: SessionBindMessage
    boundMessage?: SessionBoundMessage
    dropped?: boolean
    stateChanged?: boolean
    failClosed?: boolean
    code?: string
    reason?: string
}

export interface SessionBindApplyResult {
    ok: boolean
    state: SimxState
    stateChanged: boolean
    code?: string
    reason?: string
}

export interface ManagedMessageResult {
    ok: boolean
    message?: SimxMessage
    dropped?: boolean
    stateChanged?: boolean
    failClosed?: boolean
    code?: string
    reason?: string
}

export function resolveParentOrigin(rawValue: unknown, ownOrigin?: string): string
export function createSessionBoundMessage(bind: SessionBindMessage): SessionBoundMessage
export function validateSessionBind(
    value: unknown,
    expected?: { frameId?: string; expectedChannel?: string },
): SessionBindResult
export function applySessionBind(state: SimxState, bind: SessionBindMessage): SessionBindApplyResult
export function failManaged(state: SimxState, code?: string): SimxState
export function validateManagedInnerMessage(value: unknown): ManagedMessageResult
export function validatePresentationContext(
    value: unknown,
    expectedFrameId?: string,
): PresentationContext | null
export function validateFence(
    fence: unknown,
    presentation: PresentationState,
    currentFrameId?: string,
): boolean
export function parseFencedLifecycle(
    value: unknown,
    presentation: PresentationState,
    currentFrameId?: string,
): FencedLifecycle | null
export function applyPresentationContext(state: SimxState, context: PresentationContext | null): SimxState
export function applyFencedLifecycle(state: SimxState, lifecycle: FencedLifecycle | null): SimxState
export function applyFencedInnerMessage(state: SimxState, message: SimxMessage | null, seq: number): SimxState
export function normalizePixels(value: unknown): number[]
export function parseMessage(text: string): SimxMessage | null
export function reduce(state: SimxState, message: SimxMessage): SimxState
export function applyDriverEvent(
    state: SimxState,
    event: { type: string; [key: string]: unknown },
): SimxState
export function pixelCss(pixel: number, brightness: number): string
export function ledIntensityFromOpacity(opacity: number): number
export function matrixChanged(
    previous: number[],
    next: number[],
    tolerance?: number,
): boolean
