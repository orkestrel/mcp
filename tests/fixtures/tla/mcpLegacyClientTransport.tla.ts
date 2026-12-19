// Traces: src/core/MCPLegacyClientTransport.ts:98-126
// Traces: src/core/MCPLegacyClientTransport.ts:177-224
// Traces: src/core/MCPLegacyClientTransport.ts:301-328
interface MCPLegacyClientTransportState {
	session: 'none' | 'gen1' | 'gen2'
	firstPhase: 'idle' | 'starting' | 'waiting' | 'accepted' | 'initFailed' | 'expired' | 'done'
	transportOwner: 'none' | 'gen1' | 'gen2'
}

const state: MCPLegacyClientTransportState = {
	session: 'none',
	firstPhase: 'idle',
	transportOwner: 'none',
}

export function startFirst(): void {
	if (state.session !== 'none' || state.firstPhase !== 'idle') return
	state.session = 'gen1'
	state.firstPhase = 'starting'
}

export function beginWaitFirst(): void {
	if (state.firstPhase !== 'starting') return
	state.transportOwner = 'gen1'
	state.firstPhase = 'waiting'
}

export function handshakeAcceptFirst(): void {
	if (state.firstPhase !== 'waiting' || state.session !== 'gen1') return
	state.firstPhase = 'accepted'
}

export function writeInitializedFail(): void {
	if (state.firstPhase !== 'accepted') return
	state.firstPhase = 'initFailed'
	if (state.session === 'gen1') {
		state.session = 'none'
		state.transportOwner = 'none'
	}
}

export function close(): void {
	if (state.session === 'gen1') {
		state.session = 'none'
		state.transportOwner = 'none'
		if (state.firstPhase === 'starting' || state.firstPhase === 'waiting') {
			state.firstPhase = 'expired'
		}
		return
	}
	if (state.session === 'gen2') {
		state.session = 'none'
		state.transportOwner = 'none'
	}
}

export function peerClose(): void {
	if (state.session === 'gen1') {
		state.session = 'none'
		state.transportOwner = 'none'
		if (state.firstPhase === 'starting' || state.firstPhase === 'waiting') {
			state.firstPhase = 'expired'
		}
		return
	}
	if (state.session === 'gen2') {
		state.session = 'none'
		state.transportOwner = 'none'
	}
}

export function startSecond(): void {
	if (state.session !== 'none') return
	state.session = 'gen2'
	state.transportOwner = 'gen2'
}

export function catchCloseFirst(): void {
	if (state.firstPhase !== 'waiting' && state.firstPhase !== 'accepted') return
	if (state.session !== 'gen1') return
	state.transportOwner = 'none'
	state.firstPhase = 'done'
}

export function noCrossGenTransportKill(): boolean {
	return state.session !== 'gen2' || state.transportOwner === 'gen2'
}

export function noDiscoverableFailedSession(): boolean {
	return !(state.firstPhase === 'initFailed' && state.session === 'gen1')
}

export function closedSessionExpired(): boolean {
	return !(
		state.session === 'none' &&
		(state.firstPhase === 'starting' || state.firstPhase === 'waiting')
	)
}
