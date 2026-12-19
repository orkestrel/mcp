// Traces: src/core/transports/HTTPClientTransport.ts:132-137
// Traces: src/core/transports/HTTPClientTransport.ts:140-152
// Traces: src/core/transports/HTTPClientTransport.ts:159-166
// Traces: src/core/transports/HTTPClientTransport.ts:179-193
// Traces: src/core/transports/HTTPClientTransport.ts:254-273
// Traces: src/core/transports/HTTPClientTransport.ts:287-300
interface MCPHttpClientTransportState {
	lifetime: 0 | 1 | 2
	requestPhase: 'idle' | 'fetching' | 'decoding' | 'done'
	requestLifetime: 0 | 1
	sessionFrom: 0 | 1
	sessionTarget: 0 | 1 | 2
	versionFrom: 0 | 1
	versionTarget: 0 | 1 | 2
}

const state: MCPHttpClientTransportState = {
	lifetime: 1,
	requestPhase: 'idle',
	requestLifetime: 0,
	sessionFrom: 0,
	sessionTarget: 0,
	versionFrom: 0,
	versionTarget: 0,
}

export function sendFirst(): void {
	if (state.lifetime !== 1 || state.requestPhase !== 'idle') return
	state.requestPhase = 'fetching'
	state.requestLifetime = 1
}

export function close(): void {
	if (state.lifetime === 0) return
	state.lifetime = 0
}

export function start(): void {
	if (state.lifetime !== 0) return
	state.lifetime = 2
}

export function finishRequestFirst(): void {
	if (state.requestPhase !== 'fetching') return
	if (state.requestLifetime !== state.lifetime) {
		state.requestPhase = 'done'
		return
	}
	state.sessionFrom = state.requestLifetime
	state.sessionTarget = state.lifetime
	state.requestPhase = 'decoding'
}

export function finishDecodeFirst(): void {
	if (state.requestPhase !== 'decoding') return
	if (state.requestLifetime !== state.lifetime) {
		state.requestPhase = 'done'
		return
	}
	state.versionFrom = state.requestLifetime
	state.versionTarget = state.lifetime
	state.requestPhase = 'done'
}

export function noCrossGenVersionPollution(): boolean {
	return state.versionFrom === 0 || state.versionFrom === state.versionTarget
}

export function noCrossGenSessionOverwrite(): boolean {
	return state.sessionFrom === 0 || state.sessionFrom === state.sessionTarget
}
