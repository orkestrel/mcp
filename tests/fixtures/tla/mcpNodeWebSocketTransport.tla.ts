// Traces: src/server/transports/NodeWebSocketClientTransport.ts:109-115
// Traces: src/server/transports/NodeWebSocketClientTransport.ts:135-148
// Traces: src/server/transports/NodeWebSocketClientTransport.ts:152-215
interface MCPNodeWebSocketTransportState {
	closed: boolean
	hasSocket: boolean
	firstPhase: 'idle' | 'pending' | 'resolved' | 'rejected'
	firstAborted: boolean
	firstTracked: boolean
	secondPhase: 'idle' | 'pending' | 'resolved' | 'rejected'
	secondAborted: boolean
	secondTracked: boolean
}

const state: MCPNodeWebSocketTransportState = {
	closed: false,
	hasSocket: false,
	firstPhase: 'idle',
	firstAborted: false,
	firstTracked: false,
	secondPhase: 'idle',
	secondAborted: false,
	secondTracked: false,
}

export function startFirst(): void {
	if (state.hasSocket || state.firstPhase !== 'idle') return
	state.closed = false
	state.firstPhase = 'pending'
	state.firstTracked = true
}

export function startSecond(): void {
	if (state.hasSocket || state.secondPhase !== 'idle') return
	state.closed = false
	state.secondPhase = 'pending'
	state.secondTracked = true
}

export function close(): void {
	if (state.closed) return
	state.closed = true
	if (state.firstTracked) {
		state.firstAborted = true
		state.firstTracked = false
	}
	if (state.secondTracked) {
		state.secondAborted = true
		state.secondTracked = false
	}
	state.hasSocket = false
}

export function upgradeFirst(): void {
	if (state.firstPhase !== 'pending') return
	state.firstTracked = false
	if (state.firstAborted || state.closed || state.hasSocket) {
		state.firstPhase = 'resolved'
		return
	}
	state.hasSocket = true
	state.firstPhase = 'resolved'
}

export function errorFirst(): void {
	if (state.firstPhase !== 'pending') return
	state.firstTracked = false
	if (state.firstAborted || state.closed) {
		state.firstPhase = 'resolved'
		return
	}
	state.firstPhase = 'rejected'
}

export function upgradeSecond(): void {
	if (state.secondPhase !== 'pending') return
	state.secondTracked = false
	if (state.secondAborted || state.closed || state.hasSocket) {
		state.secondPhase = 'resolved'
		return
	}
	state.hasSocket = true
	state.secondPhase = 'resolved'
}

export function errorSecond(): void {
	if (state.secondPhase !== 'pending') return
	state.secondTracked = false
	if (state.secondAborted || state.closed) {
		state.secondPhase = 'resolved'
		return
	}
	state.secondPhase = 'rejected'
}

export function abortedAttemptNeverRejects(): boolean {
	if (state.firstAborted && state.firstPhase === 'rejected') return false
	if (state.secondAborted && state.secondPhase === 'rejected') return false
	return true
}

export function noDisarmedActiveAttempt(): boolean {
	if (state.firstPhase === 'pending' && !state.firstAborted && !state.firstTracked) return false
	if (state.secondPhase === 'pending' && !state.secondAborted && !state.secondTracked) return false
	return true
}
