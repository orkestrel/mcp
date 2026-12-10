import { describe, expect, it } from 'vitest'
import { ContractError } from '@orkestrel/contract'
import { createToolManager } from '@orkestrel/tool'
import { DEFAULT_MCP_LIMITS, MCPSubscriptionSource } from '@src/core'
import { createSilentSource } from '../../setup.js'

describe('MCPSubscriptionSource', () => {
	it('ends when its producer ends and no registry family keeps it open', async () => {
		const lifetime = new AbortController()
		const source = new MCPSubscriptionSource(
			{
				identity: { name: 'source', version: '1' },
				tools: createToolManager(),
				subscription: { notifications: {}, producer: createSilentSource },
			},
			{ notifications: {}, request: { signal: lifetime.signal }, limit: DEFAULT_MCP_LIMITS },
		)
		try {
			expect(await source.stream.getReader().read()).toEqual({ done: true, value: undefined })
			expect(() => source.raise()).not.toThrow()
		} finally {
			lifetime.abort()
		}
	})

	it('raises the failure its producer recorded once the stream has drained', async () => {
		const lifetime = new AbortController()
		const failure = new Error('producer failed')
		const source = new MCPSubscriptionSource(
			{
				identity: { name: 'source', version: '1' },
				tools: createToolManager(),
				subscription: {
					notifications: {},
					producer: () => {
						throw failure
					},
				},
			},
			{ notifications: {}, request: { signal: lifetime.signal }, limit: DEFAULT_MCP_LIMITS },
		)
		try {
			expect(await source.stream.getReader().read()).toEqual({ done: true, value: undefined })
			expect(() => source.raise()).toThrow(failure)
		} finally {
			lifetime.abort()
		}
	})

	it('refuses an options bag that lacks a required key or carries a malformed one', () => {
		const server = { identity: { name: 'source', version: '1' }, tools: createToolManager() }
		const request = { signal: new AbortController().signal }
		const refusals: readonly unknown[] = [
			undefined,
			'options',
			{},
			{ request, limit: DEFAULT_MCP_LIMITS },
			{ notifications: {}, limit: DEFAULT_MCP_LIMITS },
			{ notifications: {}, request },
			{ notifications: { toolsListChanged: 'yes' }, request, limit: DEFAULT_MCP_LIMITS },
			{ notifications: {}, request: {}, limit: DEFAULT_MCP_LIMITS },
			{ notifications: {}, request, limit: { message: 1 } },
			{ notifications: {}, request, limit: DEFAULT_MCP_LIMITS, extra: true },
		]
		for (const refusal of refusals) {
			expect(() => Reflect.construct(MCPSubscriptionSource, [server, refusal])).toThrow(
				ContractError,
			)
		}
	})
})
