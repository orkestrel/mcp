import { describe, expect, it, vi } from 'vitest'
import { MessagePortTransport } from '@src/browser'
import { waitForDelay } from '@orkestrel/test'
import { MCPFixtureCell } from '../../../setup.js'

// src/browser/transports/MessagePortTransport.ts — the class driven DIRECTLY over one REAL
// native `new MessageChannel()` (no mocks). A `MessagePort` is a genuinely SYMMETRIC
// `MCPTransportInterface`, so the same class carries either role, and what it owes its port is
// the same either way: a non-string frame dropped, a string forwarded once, and a `close` that
// detaches, fires once, and survives a repeat. The composed round trip — port1 bound to a REAL
// server (`bindServer`), port2 driving a REAL client (`bindClient` +
// `createDuplexClientTransport`) — is the factory's subject and is proven in
// tests/src/browser/factories.test.ts.

describe('MessagePortTransport — the port contract over a real MessageChannel', () => {
	it('ignores a non-string postMessage payload without crashing or replying', async () => {
		const { port1, port2 } = new MessageChannel()
		const transport = new MessagePortTransport({ port: port1 })
		const received: string[] = []
		transport.listen((message) => received.push(message))

		port2.postMessage({ not: 'a string' })
		port2.postMessage('sentinel')
		await vi.waitFor(() => expect(received).toEqual(['sentinel']))
	})

	it('delivers a string postMessage payload to the registered listen handler', async () => {
		const { port1, port2 } = new MessageChannel()
		const transport = new MessagePortTransport({ port: port1 })
		const received: string[] = []
		transport.listen((message) => received.push(message))

		port2.postMessage('a plain string message')
		await vi.waitFor(() => expect(received).toEqual(['a plain string message']))
	})

	it('closes the port so a subsequent postMessage from the peer stays undelivered', async () => {
		const { port1, port2 } = new MessageChannel()
		const transport = new MessagePortTransport({ port: port1 })
		const received: string[] = []
		transport.listen((message) => received.push(message))

		transport.close()
		port2.postMessage('after close')
		await waitForDelay(50)

		expect(received).toEqual([])
	})

	it('detaches port listeners and clears registered callbacks on close', () => {
		const { port1 } = new MessageChannel()
		const transport = new MessagePortTransport({ port: port1 })
		const received: string[] = []
		transport.listen((message) => received.push(message))

		transport.close()
		port1.dispatchEvent(new MessageEvent('message', { data: 'after close' }))

		expect(received).toEqual([])
	})

	it('fires the registered closed handler once even when close runs twice', () => {
		const { port1 } = new MessageChannel()
		const transport = new MessagePortTransport({ port: port1 })
		const closedCalls = new MCPFixtureCell(0)
		transport.closed(() => {
			closedCalls.value += 1
		})

		transport.close()
		transport.close()

		expect(closedCalls.value).toBe(1)
	})

	it('replaces an earlier listen handler on a second registration instead of adding', async () => {
		const { port1, port2 } = new MessageChannel()
		const transport = new MessagePortTransport({ port: port1 })
		const first: string[] = []
		const second: string[] = []
		transport.listen((message) => first.push(message))
		transport.listen((message) => second.push(message))

		port2.postMessage('one')
		await vi.waitFor(() => expect(second).toEqual(['one']))
		expect(first).toEqual([])
	})

	it('survives a messageerror event and delivers later well-formed messages', async () => {
		const { port1, port2 } = new MessageChannel()
		const transport = new MessagePortTransport({ port: port1 })
		const received: string[] = []
		const closedCalls = new MCPFixtureCell(0)
		transport.listen((message) => received.push(message))
		transport.closed(() => {
			closedCalls.value += 1
		})

		// Dispatch a genuine `messageerror` event directly on port1 — the real native event
		// this transport registers NO listener for (a `MessagePort` is a real `EventTarget`,
		// so this is a real event dispatch, not a mock of the transport). An unhandled
		// `messageerror` neither throws, closes the port, nor reaches the transport, and that
		// is what this asserts.
		port1.dispatchEvent(new MessageEvent('messageerror', { data: null }))
		port2.postMessage('still works')
		await vi.waitFor(() => expect(received).toEqual(['still works']))

		expect(closedCalls.value).toBe(0)
	})
})
