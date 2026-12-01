// Proof of `tests/setupBrowser.ts` — the peer-observation helpers the duplex claims are read
// through.
//
// The `setup:browser` project runs this proof in Chromium over the module's instrument exports:
// `createScopeCarrier` wires two real `createScopeTransport` halves, `recordPort` taps a real
// `MessagePort`, and `drainRecorded` reads frames back over a real socket from the Node fixture
// that `tests/setupGlobal.ts` starts for the project and provides as `server`, because a browser
// test cannot start a Node server for itself. `createBridge`, `buildRegistry`, and
// `recordRequests` read a `Document` and the page's Resource Timing log, and
// `recordRegistration` and the parked-handler pair exist to be driven through a live registry,
// so `tests/src/browser` drives every one of those against a real page.
//
// The carrier and the tap are also driven end to end by `tests/src/browser/factories.test.ts`.
// That suite proves what they carry for a real page; this one proves what they promise as
// instruments — what enters a drain, what a drain clears, and what a decode drops.

import { buildJSONRPCResult } from '@orkestrel/jsonrpc'
import { describe, expect, inject, it } from 'vitest'
import { createMessagePortTransport } from '@src/browser'
import { createRecorder } from '@orkestrel/test'
import {
	buildScopeDiscoveryReply,
	createCalculatorTools,
	createCyclicTools,
	createDescribedTools,
	createParkedRegistration,
	createParkedTool,
	createScopeCarrier,
	createScopeDouble,
	drainRecorded,
	installModelContext,
	ModelContextRegistry,
	readOne,
	recordPort,
	ToolActivatedEvent,
	ToolCancelEvent,
	traceRegistrations,
} from './setupBrowser.js'
import { createJSONRPCRequest, postJSON, waitForSettlement } from './setup.js'

describe('createScopeCarrier', () => {
	it('carries a frame each way and drains only what the server half received', () => {
		const carrier = createScopeCarrier()
		const inbound = createRecorder<[string]>()
		const outbound = createRecorder<[string]>()
		carrier.server.listen(inbound.handler)
		carrier.client.listen(outbound.handler)
		const request = createJSONRPCRequest({ method: 'tools/list', id: 7 })
		const reply = buildJSONRPCResult(7, { tools: [] })

		carrier.client.send(JSON.stringify(request))

		// The server half received the exact wire text, and the drain reports the decode of it.
		expect(inbound.calls).toEqual([[JSON.stringify(request)]])
		expect(carrier.drain()).toEqual([request])
		// Cleared on read, so a scenario that drains before it drives starts from nothing.
		expect(carrier.drain()).toEqual([])

		carrier.server.send(JSON.stringify(reply))

		// The reverse direction reaches the client half and is NOT part of the drain: the drain
		// is the SERVER half's inbox, which is what makes "the peer received it" falsifiable.
		expect(outbound.calls).toEqual([[JSON.stringify(reply)]])
		expect(carrier.drain()).toEqual([])
	})

	it('drops a payload that is not a JSON-RPC message instead of draining it', () => {
		const carrier = createScopeCarrier()
		const inbound = createRecorder<[string]>()
		carrier.server.listen(inbound.handler)

		carrier.client.send('not json-rpc at all')
		carrier.client.send(JSON.stringify({ hello: 'world' }))

		// Both reached the far end, so the drain saw them and refused them rather than missing them.
		expect(inbound.calls.length).toBe(2)
		expect(carrier.drain()).toEqual([])
	})
})

describe('recordPort', () => {
	it('taps a live port beside the transport already listening on it', async () => {
		const channel = new MessageChannel()
		const drain = recordPort(channel.port1)
		const tapped = createMessagePortTransport({ port: channel.port1 })
		const peer = createMessagePortTransport({ port: channel.port2 })
		const request = createJSONRPCRequest({ method: 'ping', id: 'tap' })
		const arrived = new Promise<string>((resolve) => tapped.listen(resolve))
		try {
			await peer.send(JSON.stringify(request))

			// The transport's own handler still fires: the tap is a second listener on a real
			// `EventTarget`, not a replacement for the one under test.
			expect(await waitForSettlement(arrived)).toBe(JSON.stringify(request))
			expect(drain()).toEqual([request])
			expect(drain()).toEqual([])

			const refused = new Promise<string>((resolve) => tapped.listen(resolve))
			await peer.send('not json-rpc at all')

			// A payload the decode refuses is dropped by the tap and still delivered by the port.
			expect(await waitForSettlement(refused)).toBe('not json-rpc at all')
			expect(drain()).toEqual([])
		} finally {
			await tapped.close()
			await peer.close()
		}
	})
})

describe('drainRecorded', () => {
	const base = inject('server')

	it('reads the peer-recorded frames back over the wire and clears them', async () => {
		await drainRecorded(base)
		const request = createJSONRPCRequest({ method: 'tools/list', id: 11 })

		await postJSON(base, request)
		await postJSON(base, { hello: 'world' })

		// Every POST body reaches the fixture's recorder, so the second one is a frame the
		// decode refuses rather than a frame that never arrived.
		expect(await drainRecorded(base)).toEqual([request])
		expect(await drainRecorded(base)).toEqual([])
	})
})

describe('browser setup fixtures', () => {
	it('parks tool execution until the context signal aborts', async () => {
		const parked = createParkedTool('park')
		const controller = new AbortController()
		const run = parked.tool.execute({}, { signal: controller.signal })

		await parked.entered
		controller.abort('stop')
		await parked.aborted
		await expect(run).resolves.toBeUndefined()
	})

	it('parks registration execution until the host options signal aborts', async () => {
		const parked = createParkedRegistration('foreign-park')
		const controller = new AbortController()
		const run = Promise.resolve(parked.tool.execute({}, { signal: controller.signal }))

		await parked.entered
		controller.abort('cancel')
		await parked.aborted
		await expect(run).resolves.toBeUndefined()
	})

	it('builds described, cyclic, and arithmetic tool managers', async () => {
		const described = createDescribedTools(42)
		const describedTool = readOne(described.tools(), 'described tool')
		const cyclic = createCyclicTools()
		const cyclicTool = readOne(cyclic.tools(), 'cyclic tool')
		const calculator = createCalculatorTools()
		const addTool = readOne(calculator.tools(), 'calculator tool')

		expect(describedTool.name).toBe('add')
		expect(await describedTool.execute({}, { signal: new AbortController().signal })).toBe(42)
		expect(cyclicTool.name).toBe('cyclic')
		expect(() => JSON.stringify(cyclicTool.parameters)).toThrow(/circular/i)
		expect(await addTool.execute({ x: 3, y: 4 }, { signal: new AbortController().signal })).toBe(7)
		expect(() => readOne([], 'empty tool')).toThrow('Expected one empty tool, read none')
		expect(() => readOne(['a', 'b'], 'duplicate tool')).toThrow(
			'Expected one duplicate tool, read 2',
		)
	})

	it('installs and drives ModelContextRegistry and WebMCP event classes', async () => {
		const doc = document.implementation.createHTMLDocument('fixture')
		const fixture = installModelContext(doc)
		const trace = traceRegistrations(fixture)
		const changed = createRecorder<[Event]>()
		const activated = createRecorder<[Event]>()
		const cancelled = createRecorder<[Event]>()
		const parked = createParkedRegistration('hold')
		const releaseSuspend = fixture.suspend()
		const controller = new AbortController()

		expect(fixture.registry).toBeInstanceOf(ModelContextRegistry)
		fixture.registry.ontoolactivated = activated.handler
		fixture.registry.ontoolcancel = cancelled.handler
		fixture.registry.ontoolchange = changed.handler
		fixture.registry.ontoolchange = null
		const pendingRegister = fixture.registry.registerTool(parked.tool)
		expect(fixture.holding()).toBe(1)
		releaseSuspend()
		await pendingRegister
		expect(fixture.holding()).toBe(0)
		expect(trace.calls).toEqual([[['hold']]])
		expect(fixture.registrations().length).toBe(1)

		const tools = await fixture.registry.getTools()
		const executing = fixture.registry.executeTool(
			readOne(tools, 'tool'),
			{},
			{ signal: controller.signal },
		)
		await parked.entered
		controller.abort(new Error('aborted'))
		await expect(executing).rejects.toThrow('aborted')
		expect(activated.calls[0]?.[0]).toBeInstanceOf(ToolActivatedEvent)
		expect(cancelled.calls[0]?.[0]).toBeInstanceOf(ToolCancelEvent)

		const releaseRefusal = fixture.refuse('blocked')
		await expect(
			fixture.registry.registerTool({
				name: 'blocked',
				description: 'Blocked tool',
				execute: async () => 1,
			}),
		).rejects.toThrow("The registry refused to register 'blocked'")
		releaseRefusal()
		expect(fixture.listeners().length).toBeGreaterThan(0)
		fixture.registry.ontoolactivated = null
		fixture.registry.ontoolcancel = null
	})

	it('simulates worker scope messaging and discovery replies', () => {
		const double = createScopeDouble()
		const received = createRecorder<[MessageEvent]>()
		const channel = new MessageChannel()
		const reply = buildScopeDiscoveryReply(9)

		double.scope.addEventListener('message', received.handler)
		expect(double.listenerCount).toBe(1)
		double.dispatch({ data: { ping: true }, ports: [channel.port1] })
		double.scope.postMessage(reply)
		double.scope.removeEventListener('message', received.handler)

		expect(received.calls.length).toBe(1)
		expect(double.sent).toEqual([reply])
		expect(double.listenerCount).toBe(0)
		expect(reply.id).toBe(9)
		channel.port1.close()
		channel.port2.close()
	})
})
