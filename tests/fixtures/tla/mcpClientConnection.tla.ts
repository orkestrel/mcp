// Traces: src/core/MCPClient.ts:264-290
// Traces: src/core/MCPClient.ts:891-937
// Traces: src/core/MCPClient.ts:953-966
// Traces: src/core/MCPClient.ts:1028-1036
// Traces: src/core/MCPConnection.ts:105-111
// Traces: src/core/MCPConnection.ts:117-125
// Traces: src/core/MCPConnection.ts:156-167
interface MCPClientConnectionState {
	connection: 'none' | 'first' | 'second'
	firstPhase: 'idle' | 'queued' | 'opened' | 'claimed' | 'done'
	firstSuperseded: boolean
	firstClosed: boolean
	firstClosing: boolean
	firstOpen: boolean
	secondOpen: boolean
}

const state: MCPClientConnectionState = {
	connection: 'none',
	firstPhase: 'idle',
	firstSuperseded: false,
	firstClosed: false,
	firstClosing: false,
	firstOpen: false,
	secondOpen: false,
}

export function connectFirst(): void {
	if (state.connection !== 'none') return
	state.connection = 'first'
	state.firstPhase = 'queued'
}

export function startTransportFirst(): void {
	if (state.connection !== 'first' || state.firstPhase !== 'queued') return
	if (state.firstSuperseded) {
		state.firstPhase = 'done'
		return
	}
	state.firstPhase = 'opened'
	state.firstOpen = true
}

export function claimFirst(): void {
	if (state.firstPhase !== 'opened') return
	state.firstPhase = 'claimed'
}

export function disconnectFirst(): void {
	if (state.connection !== 'first') return
	state.firstSuperseded = true
	if (state.firstPhase === 'claimed' && !state.firstClosed && !state.firstClosing) {
		state.firstClosing = true
	}
}

export function transportCloseEvent(): void {
	if (state.connection !== 'first') return
	if (state.firstPhase === 'done' || state.firstPhase === 'idle') return
	state.firstSuperseded = true
	if (state.firstClosing) return
	state.firstClosed = true
	state.firstOpen = false
}

export function finishCloseFirst(): void {
	if (!state.firstClosing) return
	state.firstClosing = false
	state.firstClosed = true
	state.firstOpen = false
	state.firstPhase = 'done'
}

export function connectSecond(): void {
	if (state.connection !== 'first') return
	if (!state.firstSuperseded && state.firstPhase !== 'done') return
	if (state.firstPhase === 'queued' || state.firstPhase === 'opened') return
	if (state.firstPhase === 'claimed' && !state.firstClosed) return
	state.connection = 'second'
	state.secondOpen = true
}

export function noStartWhileClosing(): boolean {
	return !(state.firstClosing && state.secondOpen)
}

export function noLeakedTransport(): boolean {
	return !(state.firstOpen && state.firstClosed)
}
