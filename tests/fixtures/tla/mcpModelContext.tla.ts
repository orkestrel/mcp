// Traces: src/browser/ModelContext.ts:160-182
// Traces: src/browser/ModelContext.ts:193-204
// Traces: src/browser/ModelContext.ts:219-226
// Traces: src/browser/ModelContext.ts:231-238
// Traces: src/browser/ModelContext.ts:247-249
// Traces: src/browser/ModelContext.ts:259-270
// Traces: src/browser/ModelContext.ts:276-297
// Traces: src/browser/ModelContext.ts:299-310
// Traces: src/browser/ModelContext.ts:315-358
// Traces: src/browser/ModelContext.ts:360-384
// Traces: src/browser/ModelContext.ts:400-414
interface MCPModelContextState {
	followed: 'none' | 'first' | 'second'
	syncFirstQueued: boolean
	registeredFor: 'none' | 'first'
	registeredOn: 'none' | 'first' | 'second'
	liveRegistrations: 0 | 1 | 2
	destroyed: boolean
}

const state: MCPModelContextState = {
	followed: 'none',
	syncFirstQueued: false,
	registeredFor: 'none',
	registeredOn: 'none',
	liveRegistrations: 0,
	destroyed: false,
}

export function publishFirst(): void {
	if (state.destroyed || state.followed !== 'none') return
	state.followed = 'first'
	state.liveRegistrations = 1
}

export function firstAddStale(): void {
	if (state.destroyed || state.followed !== 'first' || state.syncFirstQueued) return
	state.syncFirstQueued = true
}

export function publishSecond(): void {
	if (state.destroyed || state.followed !== 'first') return
	state.followed = 'second'
}

export function syncFirst(): void {
	if (!state.syncFirstQueued) return
	state.syncFirstQueued = false
	if (state.destroyed) return
	if (state.followed !== 'first') return
	state.liveRegistrations = 2
	state.registeredFor = 'first'
	state.registeredOn = state.followed
}

export function settlePublishSecond(): void {
	if (state.destroyed || state.followed !== 'second') return
	state.liveRegistrations = 1
}

export function destroy(): void {
	if (state.destroyed) return
	state.destroyed = true
	state.followed = 'none'
	state.liveRegistrations = 0
}

export function noUnfollowedRegistration(): boolean {
	return state.registeredFor === 'none' || state.registeredFor === state.registeredOn
}

export function noLiveAfterDestroy(): boolean {
	return !(state.destroyed && state.liveRegistrations > 0)
}
