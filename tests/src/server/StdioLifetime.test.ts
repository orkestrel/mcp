import type { MCPMessageTransportEventMap } from '@src/core'
import { describe, expect, it } from 'vitest'
import { ContractError } from '@orkestrel/contract'
import { createEmitter } from '@orkestrel/emitter'
import { waitForCondition } from '@orkestrel/test'
import { StdioLifetime } from '../../../src/server/StdioLifetime.js'
import { CHILD_SCRIPT } from '../../setupServer.js'

describe('StdioLifetime', () => {
	it('spawns only when started and retains its terminal evidence after close', async () => {
		const lifetime = new StdioLifetime(createEmitter<MCPMessageTransportEventMap>(), {
			transport: { command: process.execPath, args: ['-e', CHILD_SCRIPT] },
		})
		expect(lifetime.child).toBeUndefined()
		expect(lifetime.evidence).toBeUndefined()
		try {
			lifetime.start()
			await lifetime.started
			expect(lifetime.child).toBeDefined()
			expect(lifetime.closed).toBe(false)
			await lifetime.close()
			await lifetime.ended
			expect(lifetime.child).toBeUndefined()
			expect(lifetime.closed).toBe(true)
			expect(lifetime.reported).toBe(true)
			expect(lifetime.evidence).toBe('')
		} finally {
			await lifetime.close()
		}
	})

	it('reports an unstarted lifetime once without spawning', async () => {
		const emitter = createEmitter<MCPMessageTransportEventMap>()
		const lifetime = new StdioLifetime(emitter, { transport: { command: process.execPath } })
		const reports: boolean[] = []
		emitter.on('close', () => reports.push(lifetime.reported))

		await lifetime.close()
		await lifetime.close()
		await lifetime.ended
		await lifetime.started

		expect(reports).toEqual([false])
		expect(lifetime.reported).toBe(true)
		expect(lifetime.closed).toBe(true)
		expect(lifetime.child).toBeUndefined()
		expect(lifetime.evidence).toBeUndefined()
	})

	it('spawns no child when start follows a close', async () => {
		const lifetime = new StdioLifetime(createEmitter<MCPMessageTransportEventMap>(), {
			transport: { command: process.execPath, args: ['-e', CHILD_SCRIPT] },
		})
		await lifetime.close()
		lifetime.start()
		expect(lifetime.child).toBeUndefined()
		expect(lifetime.evidence).toBeUndefined()
		expect(lifetime.closed).toBe(true)
		await lifetime.started
	})

	it('marks a successor closed when it closes before it starts behind a running predecessor', async () => {
		const emitter = createEmitter<MCPMessageTransportEventMap>()
		const tail = 'PREDECESSOR_TAIL'
		const transport = {
			command: process.execPath,
			args: [
				'-e',
				`process.stderr.write('${tail}\\n'); process.stdin.on('end', () => process.exit(0)); process.stdin.resume()`,
			],
		}
		const predecessor = new StdioLifetime(emitter, { transport })
		const successor = new StdioLifetime(emitter, { transport, predecessor })
		const closes: number[] = []
		emitter.on('close', () => closes.push(closes.length))
		try {
			predecessor.start()
			await predecessor.started
			await waitForCondition(
				'the predecessor writes its tail',
				() => predecessor.evidence?.includes(tail) === true,
				{ budget: 10_000 },
			)
			const closing = successor.close()
			expect(successor.closed).toBe(true)
			expect(successor.reported).toBe(false)
			expect(successor.close()).toBe(closing)
			await predecessor.close()
			await closing
			await successor.ended
			await successor.started
			expect(successor.reported).toBe(true)
			successor.start()
			expect(successor.child).toBeUndefined()
			expect(successor.evidence).toContain(tail)
			expect(closes).toEqual([0])
		} finally {
			await predecessor.close()
			await successor.close()
		}
	})

	it('refuses an options bag that is not a plain record with a transport', () => {
		const emitter = createEmitter<MCPMessageTransportEventMap>()
		const transport = { command: process.execPath }
		const refusals: readonly unknown[] = [
			undefined,
			'transport',
			{},
			{ transport: 'node' },
			{ transport: {} },
			{ transport, predecessor: 'previous' },
			{ transport, predecessor: {} },
			{ transport, extra: true },
		]
		for (const refusal of refusals) {
			expect(() => Reflect.construct(StdioLifetime, [emitter, refusal])).toThrow(ContractError)
		}
	})

	it('refuses a transport whose optional fields are malformed at construction', () => {
		const emitter = createEmitter<MCPMessageTransportEventMap>()
		const command = process.execPath
		const refusals: readonly unknown[] = [
			{ command, args: 'x' },
			{ command, args: ['a', 1] },
			{ command, args: { length: 1, 0: 'a' } },
			{ command, args: undefined },
			{ command, env: 'KEY=value' },
			{ command, env: { KEY: 1 } },
			{ command, delivery: '5' },
			{ command, extra: true },
			{ command: 1 },
		]
		for (const transport of refusals) {
			expect(() => Reflect.construct(StdioLifetime, [emitter, { transport }])).toThrow(
				ContractError,
			)
		}
	})

	it('admits a transport that carries every optional field well formed', () => {
		const lifetime = new StdioLifetime(createEmitter<MCPMessageTransportEventMap>(), {
			transport: {
				command: process.execPath,
				args: ['-e', CHILD_SCRIPT],
				env: { KEY: 'value' },
				delivery: 0,
			},
		})
		expect(lifetime.child).toBeUndefined()
		expect(lifetime.closed).toBe(false)
	})
})
