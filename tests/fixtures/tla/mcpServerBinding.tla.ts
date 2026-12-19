// Traces: src/core/MCPServerBinding.ts:22-79
// Traces: src/core/helpers.ts:2002-2019
interface MCPServerBindingState {
	bindingEpoch: 0 | 1
	aborted: boolean
	firstPhase: 'idle' | 'handling' | 'sending' | 'done' | 'aborted'
	secondPhase: 'idle' | 'handling' | 'sending' | 'done' | 'aborted'
	firstInRequests: boolean
	secondInRequests: boolean
	firstInLive: boolean
	secondInLive: boolean
	firstSentEpoch: 'none' | 0 | 1
	secondSentEpoch: 'none' | 0 | 1
}

const state: MCPServerBindingState = {
	bindingEpoch: 0,
	aborted: false,
	firstPhase: 'idle',
	secondPhase: 'idle',
	firstInRequests: false,
	secondInRequests: false,
	firstInLive: false,
	secondInLive: false,
	firstSentEpoch: 'none',
	secondSentEpoch: 'none',
}

export function acceptFirst(tracked: 'none' | 'shared'): void {
	if (state.bindingEpoch !== 0 || state.aborted || state.firstPhase !== 'idle') return
	state.firstPhase = 'handling'
	state.firstInRequests = true
	if (tracked === 'shared') state.firstInLive = true
}

export function acceptSecond(tracked: 'none' | 'shared'): void {
	if (state.bindingEpoch !== 0 || state.aborted || state.secondPhase !== 'idle') return
	state.secondPhase = 'handling'
	state.secondInRequests = true
	if (tracked === 'shared') state.secondInLive = true
}

export function abortSharedId(): void {
	if (state.bindingEpoch !== 0 || state.aborted) return
	if (state.firstPhase !== 'handling' && state.secondPhase !== 'handling') return
	state.aborted = true
	if (state.firstInLive) state.firstPhase = 'aborted'
	if (state.secondInLive) state.secondPhase = 'aborted'
}

export function stop(): void {
	if (state.bindingEpoch !== 0) return
	state.bindingEpoch = 1
	if (state.firstInRequests && state.firstPhase === 'handling') state.firstPhase = 'aborted'
	if (state.secondInRequests && state.secondPhase === 'handling') state.secondPhase = 'aborted'
	state.firstInRequests = false
	state.secondInRequests = false
	state.firstInLive = false
	state.secondInLive = false
}

export function finishHandleFirst(): void {
	if (state.firstPhase !== 'handling') return
	state.firstPhase = 'sending'
}

export function finishHandleSecond(): void {
	if (state.secondPhase !== 'handling') return
	state.secondPhase = 'sending'
}

export function sendFrameFirst(): void {
	if (state.firstPhase !== 'sending') return
	if (state.bindingEpoch !== 0) return
	state.firstPhase = 'done'
	state.firstSentEpoch = state.bindingEpoch
}

export function sendFrameSecond(): void {
	if (state.secondPhase !== 'sending') return
	if (state.bindingEpoch !== 0) return
	state.secondPhase = 'done'
	state.secondSentEpoch = state.bindingEpoch
}

export function noFrameAfterStop(): boolean {
	return state.firstSentEpoch !== 1 && state.secondSentEpoch !== 1
}

export function abortReachesAllMatching(): boolean {
	if (!state.aborted) return true
	if (state.firstInLive && state.firstPhase !== 'aborted') return false
	if (state.secondInLive && state.secondPhase !== 'aborted') return false
	return true
}
