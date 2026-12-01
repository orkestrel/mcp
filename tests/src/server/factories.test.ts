import type { JSONRPCMessage } from '@orkestrel/jsonrpc'
import type { MCPMessageTransportInterface, WebSocketClientTransportOptions } from '@src/core'
import type { NodeWebSocketClientTransportOptions } from '@src/server'
import { createServer as createHTTPServer } from 'node:http'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest'
import {
	buildCancelledNotification,
	bindServer,
	createMCPClient,
	createMCPLegacy,
	createMCPLegacyClientTransport,
	createMCPServer,
	MCP_FALLBACK_VERSION,
	MCP_HANDSHAKE_VERSION,
	MCP_META_SERVER,
	MCP_METHOD_HEADER,
	MCP_MODERN_VERSION,
	MCP_PROTOCOL_VERSION_HEADER,
	MCP_SESSION_HEADER,
	MCPError,
} from '@src/core'
import { createDispatcher } from '@orkestrel/router'
import { createTool, createToolManager } from '@orkestrel/tool'
import { createServer, isServerError } from '@orkestrel/server'
import { attempt } from '@orkestrel/contract'
import {
	DEFAULT_MCP_PATH,
	createDuplexServerTransport,
	createMCPContinuation,
	createMCPRoutes,
	createStdioServer,
	createNodeWebSocketClientTransport,
	StdioServerTransport,
} from '@src/server'
import { WEBSOCKET_CLOSE_NORMAL, WEBSOCKET_OPCODE_CLOSE } from '@orkestrel/websocket'
import { createTeardown, waitForAbort, waitForCondition, waitForDelay } from '@orkestrel/test'
import {
	collectSSE,
	MCPFixtureCell,
	createCalculatorServer,
	createJSONRPCNotification,
	createJSONRPCRequest,
	INBOUND_FRAMES,
	MODERN_METADATA,
	postJSON,
} from '../../setup.js'
import {
	closeResource,
	openClientSocket,
	startServer,
	upgradeRequest,
	startMCP,
	startWsMCP,
	driveStdioChild,
	createStdioPair,
	readStdioLine,
} from '../../setupServer.js'

// src/server/factories.ts — createMCPRoutes, the stateless Streamable-HTTP MCP
// transport, proven over a REAL @orkestrel/server + a REAL MCPServer over a REAL
// ToolManager (stub tools, NO live model) driven with `fetch`. The
// contract the assertions pin down: POST dispatches JSON-RPC; a TRANSPORT failure
// (malformed JSON / a non-request) is HTTP 400 + a JSON-RPC error body; a DISPATCH
// result (success OR an in-band JSON-RPC error like method-not-found) is HTTP 200 +
// the envelope; a notification (no `id`) is 202 + empty; `Accept: text/event-stream`
// frames the 200 as an SSE `data:` event (decoded with the core SSEParser through
// collectSSE); GET to the path is the spine's automatic 405; and a token-check
// middleware mounted IN FRONT 401s an unauthenticated POST (proving the transport is
// mechanism — policy composes ahead of it, through the spine's OWN `use`, no
// @orkestrel/middleware dependency). The STATEFUL session layer (`createMCPSession`)
// is a separate plug-and-play middleware, proven in middlewares.test.ts; here
// `createMCPRoutes` is stateless-only.

// Servers AND the clients driven against them, released newest first: a client the teardown
// closes is one a FAILING assertion cannot leave attached to the server it then has to stop.
const teardown = createTeardown()

describe('server factories', () => {
	afterEach(() => teardown.destroy())

	describe('handshake acceptance over stdio', () => {
		it.each(['ping', 'tools/list', 'server/discover'])(
			'permits %s during pending handshake before initialize',
			async (method) => {
				const readiness = Promise.withResolvers<void>()
				const input = new PassThrough()
				const output = new PassThrough()
				const chunks: string[] = []
				const calls = new MCPFixtureCell(0)
				const mcp = createMCPServer({
					identity: { name: 'ready', version: '1.0.0' },
					tools: createToolManager(),
					handshake: () => {
						calls.value += 1
						return readiness.promise
					},
				})
				const handle = createStdioServer(createMCPLegacy(mcp), { input, output })
				teardown.add(() => {
					readiness.resolve()
					handle.stop()
					input.destroy()
					output.destroy()
				})
				output.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
				handle.start()
				input.write('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n')
				await waitForDelay()
				expect(calls.value).toBe(1)
				expect(chunks).toEqual([])
				input.write(
					`${JSON.stringify({
						jsonrpc: '2.0',
						id: 2,
						method,
						...(method === 'server/discover' ? { params: { _meta: MODERN_METADATA } } : {}),
					})}\n`,
				)
				await waitForDelay()
				expect(chunks).toHaveLength(1)
				expect(JSON.parse(chunks[0] ?? '')).toMatchObject({ id: 2, result: {} })
				expect(calls.value).toBe(1)
				readiness.resolve()
				await waitForDelay()
				expect(chunks).toHaveLength(2)
				expect(chunks[1]).toBe(
					'{"id":1,"jsonrpc":"2.0","result":{"capabilities":{"tools":{}},"protocolVersion":"2025-11-25","serverInfo":{"name":"ready","version":"1.0.0"}}}\n',
				)
			},
		)

		it.for([
			{
				scenario: 'protocol',
				protocol: true,
				expectedError: { code: -32042, message: 'not ready', data: { code: 'NOT_READY' } },
				buildContext: (): Record<string, unknown> => ({ code: 'NOT_READY' }),
			},
			{
				scenario: 'bigint',
				protocol: true,
				expectedError: { code: -32042, message: 'not ready' },
				buildContext: (): Record<string, unknown> => ({ code: 'NOT_READY', value: 1n }),
			},
			{
				scenario: 'cycle',
				protocol: true,
				expectedError: { code: -32042, message: 'not ready' },
				buildContext: (): Record<string, unknown> => {
					const record: Record<string, unknown> = { code: 'NOT_READY' }
					record['self'] = record
					return record
				},
			},
			{
				scenario: 'unexpected',
				protocol: false,
				expectedError: { code: -32603, message: 'Server error' },
				buildContext: (): Record<string, unknown> => ({ code: 'NOT_READY' }),
			},
		])(
			'preserves $scenario on handshake rejection',
			async ({ protocol, expectedError, buildContext }) => {
				const input = new PassThrough()
				const output = new PassThrough()
				const chunks: string[] = []
				const errors: unknown[] = []
				const context = buildContext()
				const failure = protocol
					? new MCPError('not ready', -32042, context)
					: new Error('private setup failure')
				const mcp = createMCPServer({
					identity: { name: 'ready', version: '1.0.0' },
					tools: createToolManager(),
					handshake: () => Promise.reject(failure),
					on: { error: (error) => errors.push(error) },
				})
				const handle = createStdioServer(createMCPLegacy(mcp), { input, output })
				teardown.add(() => {
					handle.stop()
					input.destroy()
					output.destroy()
				})
				output.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
				handle.start()
				input.write('{"jsonrpc":"2.0","id":"setup","method":"initialize"}\n')
				await waitForDelay()
				expect(chunks).toHaveLength(1)
				expect(JSON.parse(chunks.join(''))).toEqual({
					jsonrpc: '2.0',
					id: 'setup',
					error: expectedError,
				})
				expect(errors).toEqual(protocol ? [] : [failure])
			},
		)

		it.for([
			{
				closure: 'input end',
				wire: (
					legacy: ReturnType<typeof createMCPLegacy>,
					input: PassThrough,
					output: PassThrough,
				) => {
					const handle = createStdioServer(legacy, { input, output })
					return {
						start: async () => {
							handle.start()
						},
						close: async () => {
							input.end()
						},
						dispose: async () => {
							handle.stop()
						},
					}
				},
			},
			{
				closure: 'handle stop',
				wire: (
					legacy: ReturnType<typeof createMCPLegacy>,
					input: PassThrough,
					output: PassThrough,
				) => {
					const handle = createStdioServer(legacy, { input, output })
					return {
						start: async () => {
							handle.start()
						},
						close: async () => {
							handle.stop()
						},
						dispose: async () => {
							handle.stop()
						},
					}
				},
			},
			{
				closure: 'transport close',
				wire: (
					legacy: ReturnType<typeof createMCPLegacy>,
					input: PassThrough,
					output: PassThrough,
				) => {
					const transport = new StdioServerTransport(input, output)
					const unbind = bindServer(legacy, createDuplexServerTransport(transport))
					return {
						start: () => transport.start(),
						close: () => transport.close(),
						dispose: async () => {
							unbind()
							await transport.close()
						},
					}
				},
			},
		])('aborts the handshake hook without output or errors on $closure', async ({ wire }) => {
			const input = new PassThrough()
			const output = new PassThrough()
			const chunks: string[] = []
			const errors: unknown[] = []
			const signal = new MCPFixtureCell<AbortSignal | undefined>(undefined)
			const mcp = createMCPServer({
				identity: { name: 'ready', version: '1.0.0' },
				tools: createToolManager(),
				async handshake(options) {
					signal.value = options.signal
					await waitForAbort(options.signal)
					throw new Error('aborted setup')
				},
				on: { error: (error) => errors.push(error) },
			})
			const legacy = createMCPLegacy(mcp)
			const wired = wire(legacy, input, output)
			teardown.add(async () => {
				await wired.dispose()
				input.destroy()
				output.destroy()
			})
			output.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
			await wired.start()
			input.write('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n')
			await waitForDelay()
			expect(signal.value?.aborted).toBe(false)
			await wired.close()
			await waitForDelay()
			expect(signal.value?.aborted).toBe(true)
			expect(chunks).toEqual([])
			expect(errors).toEqual([])
		})

		it('preserves the 0.0.35 response bytes when handshake is omitted', async () => {
			const input = new PassThrough()
			const output = new PassThrough()
			const chunks: string[] = []
			const mcp = createMCPServer({
				identity: { name: 'ready', version: '1.0.0' },
				tools: createToolManager(),
			})
			const handle = createStdioServer(createMCPLegacy(mcp), { input, output })
			teardown.add(() => {
				handle.stop()
				input.destroy()
				output.destroy()
			})
			output.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
			handle.start()
			input.write('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n')
			await waitForDelay()
			expect(chunks.join('')).toBe(
				'{"id":1,"jsonrpc":"2.0","result":{"capabilities":{"tools":{}},"protocolVersion":"2025-11-25","serverInfo":{"name":"ready","version":"1.0.0"}}}\n',
			)
		})
	})

	describe('teardown failure handling', () => {
		it('runs every real server disposer after one fails', async () => {
			const failureTeardown = createTeardown()
			const failure = new MCPFixtureCell<Error | undefined>(undefined)
			const released = createHTTPServer()
			failureTeardown.add(
				() =>
					new Promise<void>((resolve, reject) => {
						released.close((error) => {
							if (error === undefined) resolve()
							else reject(error)
						})
					}),
			)
			await new Promise<void>((resolve, reject) => {
				released.once('error', reject)
				released.listen(0, '127.0.0.1', resolve)
			})
			const stopped = createHTTPServer()
			// The failing disposer must register LAST: release runs newest-first, so this is
			// the discriminant that lets the aggregation proof tell the two disposers apart.
			failureTeardown.add(
				() =>
					new Promise<void>((resolve, reject) => {
						stopped.close((error) => {
							if (error === undefined) resolve()
							else {
								failure.value = error
								reject(error)
							}
						})
					}),
			)
			await new Promise<void>((resolve, reject) => {
				stopped.once('error', reject)
				stopped.listen(0, '127.0.0.1', resolve)
			})
			await new Promise<void>((resolve, reject) => {
				stopped.close((error) => {
					if (error === undefined) resolve()
					else reject(error)
				})
			})

			const thrown = new MCPFixtureCell<unknown>(undefined)
			try {
				await failureTeardown.destroy()
			} catch (error) {
				thrown.value = error
			}
			expect(thrown.value).toBe(failure.value)
			expect(thrown.value).toMatchObject({ code: 'ERR_SERVER_NOT_RUNNING' })
			expect(released.listening).toBe(false)
		})
	})

	describe('createMCPContinuation', () => {
		it('adapts the installed token primitives into the host-neutral seal/open port', async () => {
			const continuation = createMCPContinuation(['current-secret', 'older-secret'])
			const value = '{"bound":true}'
			const carrier = await continuation.seal(value)

			expect(carrier).not.toBe(value)
			expect(await continuation.open(carrier)).toBe(value)
			expect(await continuation.open(`${carrier}x`)).toBeUndefined()
		})

		it.each<string | readonly string[]>(['', ['', 'older-secret']])(
			'refuses the blank secret %j at construction',
			(secret) => {
				const built = attempt(() => createMCPContinuation(secret))
				const error = built.success ? undefined : built.error
				expect(isServerError(error)).toBe(true)
				expect(error).toMatchObject({ code: 'SECRET' })
			},
		)
	})

	// A minimal bearer-token check middleware, hand-rolled locally (no @orkestrel/middleware
	// dependency) — enough to prove the transport composes auth IN FRONT rather than
	// baking it in.
	describe('createMCPRoutes — dispatch the MCP methods', () => {
		it('exposes a raw server as modern-only and a decorated server as both eras', async () => {
			// `server/discover` is the modern era's own required RPC and the canary here. The
			// removed `ping` cannot be one: 2026-07-28 deletes it, so a bare server answers it
			// -32601 and the request would measure the removal rather than the transport.
			const dispatcher = createDispatcher<unknown>()
			dispatcher.add(createMCPRoutes(createCalculatorServer(), { stream: false }))
			const server = createServer<unknown>({ dispatcher, state: () => undefined })
			const handle = await startServer(server)
			teardown.add(() => closeResource(handle))
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({ method: 'server/discover', params: { _meta: MODERN_METADATA } }),
				{
					headers: {
						[MCP_PROTOCOL_VERSION_HEADER]: MCP_MODERN_VERSION,
						[MCP_METHOD_HEADER]: 'server/discover',
					},
				},
			)
			const body = await response.json()

			expect(response.status).toBe(200)
			expect(body.result.resultType).toBe('complete')
			expect(body.result.supportedVersions).toEqual([MCP_MODERN_VERSION])
			expect(body.result['_meta'][MCP_META_SERVER]).toEqual({
				name: 'calculator',
				version: '1.0.0',
			})

			// The other half of the name: the bare server owns no legacy handshake, and the
			// decorated server the `startMCP` helper mounts answers the same `initialize`.
			const bare = await postJSON(
				handle.base,
				createJSONRPCRequest({ params: { protocolVersion: '2025-06-18' } }),
				{ headers: { [MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18' } },
			)
			expect((await bare.json()).error.code).toBe(-32601)

			const decorated = await startMCP(teardown)
			const handshake = await postJSON(
				decorated.base,
				createJSONRPCRequest({ params: { protocolVersion: '2025-06-18' } }),
			)
			expect((await handshake.json()).result.protocolVersion).toBe('2025-06-18')
		})

		it('returns 200 and the negotiated handshake result on POST initialize', async () => {
			const handle = await startMCP(teardown)
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({ params: { protocolVersion: '2025-06-18' } }),
			)
			expect(response.status).toBe(200)
			expect(await response.json()).toEqual({
				jsonrpc: '2.0',
				id: 1,
				result: {
					protocolVersion: '2025-06-18',
					capabilities: { tools: {} },
					serverInfo: { name: 'calculator', version: '1.0.0' },
				},
			})
		})

		it('returns the registry tools with inputSchema on POST tools/list', async () => {
			const handle = await startMCP(teardown)
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({ method: 'tools/list', id: 2 }),
				{ headers: { [MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18' } },
			)
			expect(response.status).toBe(200)
			const body = await response.json()
			expect(body.id).toBe(2)
			const names = body.result.tools.map((tool: { name: string }) => tool.name)
			expect(names).toEqual(['add', 'boom'])
			// Every descriptor carries an `inputSchema` (the wire rename of `parameters`).
			for (const tool of body.result.tools) expect(tool.inputSchema).toBeDefined()
		})

		it('executes a stub tool and round-trips content at 200 on POST tools/call', async () => {
			const handle = await startMCP(teardown)
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({
					method: 'tools/call',
					id: 3,
					params: { name: 'add', arguments: {} },
				}),
				{ headers: { [MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18' } },
			)
			expect(response.status).toBe(200)
			const body = await response.json()
			// The `add` stub returns 5 → the text block carrying `JSON.stringify(5)`, and no
			// `structuredContent`, which the specification defines as a JSON object. This travels a
			// real HTTP round trip here, which the core-level test cannot prove.
			expect(body.result).toEqual({ content: [{ type: 'text', text: '5' }] })
		})

		it('returns isError:true in the body at 200 on POST tools/call for an erroring tool', async () => {
			const handle = await startMCP(teardown)
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({
					method: 'tools/call',
					id: 4,
					params: { name: 'boom', arguments: {} },
				}),
				{ headers: { [MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18' } },
			)
			// A tool throw is an in-band tool RESULT, not a transport/protocol error — HTTP 200.
			expect(response.status).toBe(200)
			const body = await response.json()
			expect(body.result.isError).toBe(true)
			expect(body.result.content[0].text).toContain('kaboom')
		})
	})

	describe('createMCPRoutes — transport vs in-band outcomes', () => {
		it('returns 200 on POST with a supported protocol-version header', async () => {
			const handle = await startMCP(teardown)
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({ method: 'ping', id: 12 }),
				{
					headers: { [MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18' },
				},
			)

			expect(response.status).toBe(200)
			expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 12, result: {} })
		})

		it('returns 400 and a JSON-RPC error body on POST with an unsupported protocol-version header', async () => {
			const handle = await startMCP(teardown)
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({ method: 'ping', id: 13 }),
				{
					headers: { [MCP_PROTOCOL_VERSION_HEADER]: '2099-01-01' },
				},
			)

			expect(response.status).toBe(400)
			expect(await response.json()).toEqual({
				jsonrpc: '2.0',
				id: 13,
				error: {
					code: -32022,
					message: "Unsupported MCP protocol version '2099-01-01'",
					data: {
						supported: [MCP_HANDSHAKE_VERSION, MCP_FALLBACK_VERSION],
						requested: '2099-01-01',
					},
				},
			})
		})

		it('returns 202 with an empty body on POST notification (no id)', async () => {
			const handle = await startMCP(teardown)
			const response = await postJSON(
				handle.base,
				createJSONRPCNotification('notifications/initialized'),
				{ headers: { [MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18' } },
			)
			expect(response.status).toBe(202)
			expect(await response.text()).toBe('')
		})

		it('returns 400 and a JSON-RPC -32700 (Parse error) body on POST malformed JSON', async () => {
			const handle = await startMCP(teardown)
			// A malformed body is a TRANSPORT failure: HTTP 400 carrying the JSON-RPC parse error.
			const response = await fetch(`${handle.base}/mcp`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{ not valid json',
			})
			expect(response.status).toBe(400)
			const body = await response.json()
			expect(body).toEqual({
				jsonrpc: '2.0',
				id: null,
				error: { code: -32700, message: 'Parse error' },
			})
		})

		it('returns 202 with no body on POST JSON-RPC response', async () => {
			const handle = await startMCP(teardown)
			const response = await postJSON(handle.base, { jsonrpc: '2.0', id: 9, result: { ok: true } })
			expect(response.status).toBe(202)
			expect(await response.text()).toBe('')
		})

		it('returns 200 with an IN-BAND -32601 error on POST unknown method (id-bearing)', async () => {
			const handle = await startMCP(teardown)
			// method-not-found is a DISPATCH result — the JSON-RPC error rides in the body at HTTP 200.
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({ method: 'no/such', id: 5 }),
				{
					headers: { [MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18' },
				},
			)
			expect(response.status).toBe(200)
			const body = await response.json()
			expect(body.id).toBe(5)
			expect(body.error.code).toBe(-32601)
		})
	})

	describe('createMCPRoutes — the Streamable-HTTP SSE response', () => {
		it('frames the reply as an SSE data: event when the client Accepts text/event-stream', async () => {
			const handle = await startMCP(teardown)
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({ method: 'tools/list', id: 6 }),
				{
					headers: {
						accept: 'text/event-stream',
						[MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18',
					},
				},
			)
			expect(response.status).toBe(200)
			expect(response.headers.get('content-type')).toContain('text/event-stream')
			// Decode the body with the core SSEParser — the proof the seam serialized the
			// JSON-RPC envelope as one `data:` event the parser round-trips.
			const events = await collectSSE(response)
			expect(events).toHaveLength(1)
			const envelope = JSON.parse(events[0]?.data ?? '')
			expect(envelope.id).toBe(6)
			expect(envelope.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
				'add',
				'boom',
			])
		})

		it('still answers JSON for an event-stream Accept when streaming is disabled', async () => {
			const handle = await startMCP(teardown, { stream: false })
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({ method: 'ping', id: 7 }),
				{
					headers: {
						accept: 'text/event-stream',
						[MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18',
					},
				},
			)
			expect(response.status).toBe(200)
			expect(response.headers.get('content-type')).toContain('application/json')
			expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 7, result: {} })
		})
	})

	describe('createMCPRoutes — the spine answers other verbs', () => {
		it('returns 405 on GET for the transport path (the spine auto, no GET route registered)', async () => {
			const handle = await startMCP(teardown)
			// createMCPRoutes registers only POST; GET/DELETE (the session-push / session tier) get the
			// spine's automatic 405 with an Allow header naming the registered method. A createMCPSession
			// middleware in front is what serves the resumable GET / DELETE.
			const response = await fetch(`${handle.base}/mcp`)
			expect(response.status).toBe(405)
			expect(response.headers.get('allow')).toContain('POST')
		})

		it('mounts at a custom path when one is supplied', async () => {
			const handle = await startMCP(teardown, { path: '/rpc' })
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({ method: 'ping', id: 8 }),
				{
					path: '/rpc',
					headers: { [MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18' },
				},
			)
			expect(response.status).toBe(200)
			expect((await response.json()).result).toEqual({})
		})
	})

	describe('createMCPRoutes — mechanism, not policy', () => {
		it('returns 401 behind a bearer guard on POST without a token (auth composes IN FRONT)', async () => {
			const secret = 'mcp-guard-secret'
			const handle = await startMCP(teardown, { guardSecret: secret })
			// No Authorization header — the guard short-circuits BEFORE the transport handler.
			const denied = await postJSON(handle.base, createJSONRPCRequest({ method: 'ping', id: 10 }))
			expect(denied.status).toBe(401)
			// A valid token reaches the transport, which dispatches normally.
			const allowed = await postJSON(
				handle.base,
				createJSONRPCRequest({ method: 'ping', id: 11 }),
				{
					headers: {
						authorization: `Bearer ${secret}`,
						[MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18',
					},
				},
			)
			expect(allowed.status).toBe(200)
			expect((await allowed.json()).result).toEqual({})
		})
	})

	describe('createMCPRoutes — the stateless default (no session middleware)', () => {
		it('sends NO mcp-session-id header on initialize (createMCPRoutes mints nothing)', async () => {
			// The regression guard: `createMCPRoutes` alone mints nothing — the response carries no
			// session header. The session header is set ONLY by a `createMCPSession` middleware mounted
			// in front (proven in middlewares.test.ts).
			const handle = await startMCP(teardown)
			const response = await postJSON(handle.base, createJSONRPCRequest())
			expect(response.status).toBe(200)
			expect(response.headers.get(MCP_SESSION_HEADER)).toBeNull()
		})

		it('names the missing protocol header on a headerless legacy tools/list round trip', async () => {
			const handle = await startMCP(teardown)
			const response = await postJSON(
				handle.base,
				createJSONRPCRequest({ method: 'tools/list', id: 2 }),
			)
			expect(response.status).toBe(400)
			expect((await response.json()).error).toEqual({
				code: -32020,
				message:
					"Required MCP-Protocol-Version header is missing; this server offers '2025-11-25'.",
			})
		})

		it('returns the spine automatic 405 on DELETE {path} (no DELETE route registered)', async () => {
			// `createMCPRoutes` registers only POST, so the spine 405s DELETE (Allow names POST). A
			// `createMCPSession` middleware in front is what serves DELETE → 204.
			const handle = await startMCP(teardown)
			const response = await fetch(`${handle.base}/mcp`, { method: 'DELETE' })
			expect(response.status).toBe(405)
			expect(response.headers.get('allow')).toContain('POST')
		})
	})

	// ── The WebSocket transport, both halves against each other ──────────────────
	//
	// src/server/transports/{WebSocketServerTransport,NodeWebSocketClientTransport}.ts +
	// createWebSocketServer / createNodeWebSocketClientTransport — the DETERMINISTIC
	// both-transports WS e2e (no live model): a REAL `Server` with
	// `server.upgrade(createWebSocketServer(mcp))` over the same stub-tool MCPServer,
	// started with `startServer`; an `MCPClient` over
	// `createNodeWebSocketClientTransport({ url: <ws>/mcp })` drives `connect()` → `tools()` →
	// `call('add'/'boom')` over REAL WebSocket frames through the REAL spine upgrade seam.
	// Proves the ingress↔egress loop end to end: the handshake, the tool list, a tool-call
	// value round-trip, an erroring tool → `isError` → a local throw, and the
	// upgrade-decline path (a non-WS request to the path, and a WS upgrade to a wrong path,
	// are both declined → destroyed).

	// Stand up a server exposing the stub-tool MCPServer over WebSocket on an ephemeral port. The
	// WS client transport accepts the `http://` base directly (it converts `ws(s)`→`http(s)`
	// internally; an `http://` URL passes through to the same upgrade endpoint).
	describe('createWebSocketServer ↔ createNodeWebSocketClientTransport — the both-transports WS e2e', () => {
		it('extends the core WebSocket client options with the upgrade headers', () => {
			expectTypeOf<NodeWebSocketClientTransportOptions>().toExtend<WebSocketClientTransportOptions>()
			expectTypeOf<NodeWebSocketClientTransportOptions>().toEqualTypeOf<{
				readonly url: string
				readonly headers?: Readonly<Record<string, string>>
			}>()
			expectTypeOf<
				Parameters<typeof createNodeWebSocketClientTransport>[0]
			>().toEqualTypeOf<NodeWebSocketClientTransportOptions>()
			expectTypeOf(
				createNodeWebSocketClientTransport,
			).returns.toEqualTypeOf<MCPMessageTransportInterface>()
		})

		it('serves a legacy initialize and tools/call through the decorator over a real socket', async () => {
			const handle = await startWsMCP(teardown, createMCPLegacy(createCalculatorServer()))
			const client = createMCPClient({
				transport: createMCPLegacyClientTransport(
					createNodeWebSocketClientTransport({ url: `${handle.base}/mcp` }),
					{ version: '2025-06-18' },
				),
			})
			teardown.add(() => closeResource(client))

			await client.connect()
			expect(client.version).toBe(MCP_MODERN_VERSION)
			expect(await client.call('add', {})).toEqual({ resultType: 'complete', value: 5 })
		})

		it('answers a malformed request frame with -32600 and reports it on the server error event', async () => {
			const mcp = createCalculatorServer()
			const errors: unknown[] = []
			mcp.emitter.on('error', (error) => errors.push(error))
			const handle = await startWsMCP(teardown, mcp)
			const transport = createNodeWebSocketClientTransport({ url: `${handle.base}/mcp` })
			teardown.add(() => closeResource(transport))
			await transport.start()
			const answer = new Promise<unknown>((resolve) => transport.emitter.on('message', resolve))

			await transport.send(JSON.parse('{"jsonrpc":"2.0","id":"call-7","method":5}'))

			await expect(answer).resolves.toMatchObject({
				id: 'call-7',
				error: { code: -32600, message: 'Invalid Request' },
			})
			expect(errors).toHaveLength(1)
		})

		it('refuses initialize at either shape on a bare server over a real socket [control]', async () => {
			const handle = await startWsMCP(teardown)
			const transport = createNodeWebSocketClientTransport({ url: `${handle.base}/mcp` })
			teardown.add(() => closeResource(transport))

			await transport.start()
			// A raw legacy line declares no protocol version, and the modern seam registers no
			// `initialize`, so the structural guard answers for the method rather than for the
			// absent declaration.
			const legacy = new Promise<unknown>((resolve) => transport.emitter.on('message', resolve))
			await transport.send(
				createJSONRPCRequest({
					method: 'initialize',
					params: { protocolVersion: '2025-06-18' },
				}),
			)
			await expect(legacy).resolves.toMatchObject({
				error: { code: -32601, message: 'Method not found: initialize' },
			})

			// A well-formed modern line reaches the registry and finds the same absence: the
			// modern-only subtraction is `initialize` itself, not the shape it arrives in.
			const modern = new Promise<unknown>((resolve) => transport.emitter.on('message', resolve))
			await transport.send(
				createJSONRPCRequest({
					method: 'initialize',
					params: { _meta: MODERN_METADATA },
				}),
			)
			await expect(modern).resolves.toMatchObject({
				error: { code: -32601, message: 'Method not found: initialize' },
			})
		})

		it('round-trips connect, tools/list, and tools/call(add) over real WebSocket frames', async () => {
			const handle = await startWsMCP(teardown)
			const client = createMCPClient({
				transport: createNodeWebSocketClientTransport({ url: `${handle.base}/mcp` }),
			})
			teardown.add(() => closeResource(client))

			// connect() handshakes over WS (the 101 upgrade + the MCP initialize over frames).
			await client.connect()
			expect(client.connected).toBe(true)

			// tools/list — the stub registry's tools as local Tools, each with its parameters.
			const tools = await client.tools()
			expect(tools.map((tool) => tool.name)).toEqual(['add', 'boom'])

			// tools/call(add) — the stub returns 5, round-tripped back across the wire.
			const value = await client.call('add', {})
			expect(value).toEqual({ resultType: 'complete', value: 5 })

			await client.disconnect()
			expect(client.connected).toBe(false)
		})

		it('throws locally when a remote tool errors (isError -> throw)', async () => {
			const handle = await startWsMCP(teardown)
			const client = createMCPClient({
				transport: createNodeWebSocketClientTransport({ url: `${handle.base}/mcp` }),
			})
			teardown.add(() => closeResource(client))
			await client.connect()

			// `boom` throws server-side → an in-band `isError` tool result → the client throws.
			await expect(client.call('boom', {})).rejects.toThrow(/kaboom/)
		})

		it('declines a non-WebSocket request to the path (the spine destroys the socket)', async () => {
			const handle = await startWsMCP(teardown)
			// A plain HTTP request to /mcp is not a WebSocket upgrade — the upgrade handler is never
			// even consulted (no Upgrade header), so /mcp 404s (no route registered, only an upgrade).
			const response = await fetch(`${handle.base}/mcp`)
			expect(response.status).toBe(404)
		})

		it('declines a WebSocket upgrade to the wrong path (the spine destroys the un-upgraded socket)', async () => {
			const handle = await startWsMCP(teardown)
			// A real WS upgrade (Connection: Upgrade + a key + version 13) but to /nope — the handler
			// returns false on the path mismatch, so the spine destroys the un-upgraded socket. (The
			// CLAIM + 101 handshake to the configured /mcp path is proven by the connect() e2e above,
			// which validates the Sec-WebSocket-Accept and then cleanly closes the socket — a bare
			// claim probe would leak an un-closed upgraded socket past the test.)
			const outcome = await upgradeRequest(handle.base, '/nope', {
				'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'Sec-WebSocket-Version': '13',
			})
			expect(outcome.claimed).toBe(false)
		})

		it('declines a WebSocket upgrade missing the Sec-WebSocket-Version: 13 header', async () => {
			const handle = await startWsMCP(teardown)
			// Right path + a key, but no `Sec-WebSocket-Version` — the handler declines (RFC 6455
			// requires version 13), so the spine destroys the un-upgraded socket.
			const outcome = await upgradeRequest(handle.base, '/mcp', {
				'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
			})
			expect(outcome.claimed).toBe(false)
		})

		it('claims an upgrade without selecting a subprotocol when the client offers none', async () => {
			const handle = await startWsMCP(teardown)
			const outcome = await upgradeRequest(handle.base, '/mcp', {
				'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'Sec-WebSocket-Version': '13',
			})

			expect(outcome).toEqual({ claimed: true, status: 101, protocol: undefined })
		})

		it('claims an upgrade without selecting a subprotocol when the client offers another one', async () => {
			const handle = await startWsMCP(teardown)
			const outcome = await upgradeRequest(handle.base, '/mcp', {
				'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'Sec-WebSocket-Version': '13',
				'Sec-WebSocket-Protocol': 'chat, telemetry',
			})

			expect(outcome).toEqual({ claimed: true, status: 101, protocol: undefined })
		})

		it('selects the configured subprotocol when the client offers it', async () => {
			const handle = await startWsMCP(teardown)
			const outcome = await upgradeRequest(handle.base, '/mcp', {
				'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'Sec-WebSocket-Version': '13',
				'Sec-WebSocket-Protocol': 'chat, mcp, telemetry',
			})

			expect(outcome).toEqual({ claimed: true, status: 101, protocol: 'mcp' })
		})
	})

	// ── The WebSocket ingress follows the spine's lifecycle ──────────────────────
	//
	// A claimed upgraded socket is detached from the connection set the spine's own close walks,
	// so the claimant is the ONLY thing that can end it: leave it open and `stop()` spends its
	// whole `drain` budget and then cuts the connection mid-protocol. `createWebSocketServer`
	// therefore closes every socket it still owns on the spine's `stop` event, with the RFC 6455
	// close handshake `WebSocketServerTransport.close()` already performs — the clean goodbye the
	// drain window exists for. Each row here drives a REAL socket against a REAL spine and reads
	// the actual wire: the frame the server sent, not a report that it sent one.
	//
	// The timing bound is deliberately loose (a second against a 10s drain budget): the claim is
	// "the drain settles on the close" versus "the drain runs out", and those are three orders of
	// magnitude apart. A tight bound would measure the runner's load instead.

	describe('createWebSocketServer — the spine stop closes every socket it claimed', () => {
		it('closes a live socket with an RFC 6455 close frame, so stop settles in milliseconds', async () => {
			const handle = await startWsMCP(teardown)
			const socket = await openClientSocket(handle.base, DEFAULT_MCP_PATH)
			teardown.add(() => socket.close())

			const started = performance.now()
			await handle.server.stop()
			const elapsed = performance.now() - started
			await socket.closed

			expect(elapsed).toBeLessThan(1000)
			// The goodbye is the PROTOCOL close, not a destroy: a destroyed socket sends no frame
			// at all, so this assertion is exactly what separates the two implementations.
			const close = socket.frames.find((frame) => frame.opcode === WEBSOCKET_OPCODE_CLOSE)
			expect(close?.payload.readUInt16BE(0)).toBe(WEBSOCKET_CLOSE_NORMAL)
		}, 20_000)

		it('stops immediately on a server with no WebSocket at all [control]', async () => {
			const handle = await startWsMCP(teardown)

			const started = performance.now()
			await handle.server.stop()

			expect(performance.now() - started).toBeLessThan(1000)
		}, 20_000)

		it('returns cleanly without holding the stop path when a client already went away', async () => {
			const handle = await startWsMCP(teardown)
			const socket = await openClientSocket(handle.base, DEFAULT_MCP_PATH)
			teardown.add(() => socket.close())
			// The peer vanishes without a close frame — the socket the handler owns is already dead
			// when `stop()` reaches it, so closing it must be a silent no-op.
			socket.close()
			await socket.closed

			const started = performance.now()
			await expect(handle.server.stop()).resolves.toBeUndefined()

			expect(performance.now() - started).toBeLessThan(1000)
		}, 20_000)
	})

	describe('createWebSocketServer — the spine stop detaches each claimed binding', () => {
		it('aborts the request in flight and writes no reply for the connection it closed', async () => {
			const observed: string[] = []
			const tools = createToolManager()
			tools.add(createTool({ name: 'slow', execute: () => 0 }))
			// The execution handler parks on the request's own signal, so the abort the teardown
			// issues is observable from inside the dispatch it cancels.
			const mcp = createMCPServer({
				identity: { name: 'ws-stop', version: '1.0.0' },
				tools,
				async execution(context) {
					await waitForAbort(context.signal)
					observed.push('aborted')
					return { id: context.call.id, name: context.call.name, success: true, value: 0 }
				},
			})
			const handle = await startWsMCP(teardown, mcp)
			const transport = createNodeWebSocketClientTransport({
				url: `${handle.base}${DEFAULT_MCP_PATH}`,
			})
			const replies: JSONRPCMessage[] = []
			transport.emitter.on('message', (message) => replies.push(message))
			await transport.start()
			await transport.send(
				createJSONRPCRequest({
					method: 'tools/call',
					id: 'call-1',
					params: { name: 'slow', arguments: {}, _meta: MODERN_METADATA },
				}),
			)
			await waitForDelay(40)
			expect(observed).toEqual([])

			await handle.server.stop()
			await waitForDelay(40)

			// The binding this ingress opened for the socket is detached with the socket: its live
			// request is aborted, and the answer it was holding is released rather than written.
			expect(observed).toEqual(['aborted'])
			expect(replies).toEqual([])
			await transport.close()
		}, 20_000)
	})

	// createStdioServer — the new seam: it now pipes its transport through the core
	// bindServer port (through createDuplexServerTransport) rather than a hand-rolled pump. Proven
	// over REAL PassThrough streams + a REAL MCPServer — the request → reply
	// line round trip, a notification writing nothing, and a dispatch fault (an unknown
	// method reply, the in-band case; the transport-fault case is pinned at the core
	// binder level in tests/src/core/helpers.test.ts) all behave exactly as before.
	describe('createStdioServer — pipes stdio through the core bindServer port', () => {
		it('serves a legacy initialize and tools/call through the decorator over a spawned child', async () => {
			expect(await driveStdioChild(createMCPLegacy(createCalculatorServer()), 'legacy')).toBe(0)
		})

		// `initialize` belongs to the legacy era alone, so the modern seam registers no handler for
		// it and the structural guard reports the method's absence rather than a missing protocol
		// declaration. The child asserts the refusal MESSAGE as well as its code: a bare `-32601`
		// that named some other method would satisfy the code alone, and the reference clients'
		// fallback listens for this exact answer.
		it('refuses initialize at either shape on a bare server over a spawned child [control]', async () => {
			expect(await driveStdioChild(createCalculatorServer(), 'bare')).toBe(0)
		})

		it('returns synchronously on stop() and releases only the factory-owned input listeners', () => {
			const input = new PassThrough()
			const output = new PassThrough()
			input.on('data', () => {})
			input.on('close', () => {})
			input.on('error', () => {})
			const before = [
				input.listenerCount('data'),
				input.listenerCount('close'),
				input.listenerCount('error'),
			]
			const handle = createStdioServer(createCalculatorServer(), { input, output })
			handle.start()

			expect(handle.stop()).toBeUndefined()
			expect(handle.stop()).toBeUndefined()
			expect([
				input.listenerCount('data'),
				input.listenerCount('close'),
				input.listenerCount('error'),
			]).toEqual(before)
			expect(input.destroyed).toBe(false)
			expect(input.writableEnded).toBe(false)
		})

		it('dispatches an inbound request line and writes the reply line back', async () => {
			const { input, output } = createStdioPair()
			const handle = createStdioServer(createCalculatorServer(), { input, output })
			handle.start()

			const reply = readStdioLine(output)
			input.write(
				`${JSON.stringify(
					createJSONRPCRequest({
						method: 'server/discover',
						id: 1,
						params: { _meta: MODERN_METADATA },
					}),
				)}\n`,
			)
			const response = JSON.parse(await reply)

			expect(response.id).toBe(1)
			expect(response.result.resultType).toBe('complete')
			expect(response.result.supportedVersions).toEqual([MCP_MODERN_VERSION])
			expect(response.result['_meta'][MCP_META_SERVER]).toEqual({
				name: 'calculator',
				version: '1.0.0',
			})
			handle.stop()
		})

		it('writes nothing for a notification (no id → no reply)', async () => {
			const { input, output } = createStdioPair()
			const handle = createStdioServer(createCalculatorServer(), { input, output })
			handle.start()

			const chunks: string[] = []
			output.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
			input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
			await waitForDelay(20)

			expect(chunks).toEqual([])
			handle.stop()
		})

		// Over a REAL carrier: an inbound `notifications/cancelled` on a transport that
		// has one (stdio) aborts the named request, the TOOL observes it through the execution
		// handler's own signal, and the cancelled request writes no line back.
		it('honours an inbound cancellation: the tool sees the abort and no reply line is written', async () => {
			const { input, output } = createStdioPair()
			const observed: string[] = []
			const tools = createToolManager()
			tools.add(createTool({ name: 'slow', execute: () => 0 }))
			const mcp = createMCPServer({
				identity: { name: 'stdio-cancel', version: '1.0.0' },
				tools,
				async execution(context) {
					await waitForAbort(context.signal)
					observed.push('aborted')
					return { id: context.call.id, name: context.call.name, success: true, value: 0 }
				},
			})
			const handle = createStdioServer(mcp, { input, output })
			handle.start()
			const lines: string[] = []
			output.on('data', (chunk: Buffer) => lines.push(chunk.toString()))

			input.write(
				`${JSON.stringify(
					createJSONRPCRequest({
						method: 'tools/call',
						id: 'call-1',
						params: { name: 'slow', arguments: {}, _meta: MODERN_METADATA },
					}),
				)}\n`,
			)
			await waitForDelay(20)
			expect(observed).toEqual([])

			input.write(`${JSON.stringify(buildCancelledNotification('call-1'))}\n`)
			await waitForDelay(20)

			expect(observed).toEqual(['aborted'])
			expect(lines).toEqual([])
			handle.stop()
		})

		it('reports a stray response line on the server error event and does not answer it', async () => {
			const { input, output } = createStdioPair()
			const mcp = createCalculatorServer()
			const errors: unknown[] = []
			mcp.emitter.on('error', (error) => errors.push(error))
			const handle = createStdioServer(mcp, { input, output })
			handle.start()

			const chunks: string[] = []
			output.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
			input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })}\n`)
			await waitForCondition('the stray response to be reported', () => errors.length > 0)
			await waitForDelay(20)

			expect(chunks).toEqual([])
			expect(errors).toHaveLength(1)
			handle.stop()
		})

		it.each(INBOUND_FRAMES)('answers the line %s as JSON-RPC owes it', async (frame, answer) => {
			const { input, output } = createStdioPair()
			const handle = createStdioServer(createCalculatorServer(), { input, output })
			handle.start()
			const lines: string[] = []
			output.on('data', (chunk: Buffer) => lines.push(chunk.toString()))

			input.write(`${frame}\n`)
			input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'canary', method: 'nothing/here' })}\n`)
			await waitForCondition('the canary to answer', () =>
				lines.some((line) => line.includes('"canary"')),
			)

			const answers: unknown[] = lines
				.flatMap((line) => line.split('\n'))
				.filter((line) => line.length > 0 && !line.includes('"canary"'))
				.map((line): unknown => JSON.parse(line))
			expect(answers).toEqual(
				answer === undefined
					? []
					: [
							{
								jsonrpc: '2.0',
								id: answer.id,
								error: {
									code: answer.code,
									message: answer.code === -32700 ? 'Parse error' : 'Invalid Request',
								},
							},
						],
			)
			handle.stop()
		})

		it('answers a malformed request line with -32600 under its id', async () => {
			const { input, output } = createStdioPair()
			const handle = createStdioServer(createCalculatorServer(), { input, output })
			handle.start()

			input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'call-7', method: 5 })}\n`)

			expect(JSON.parse(await readStdioLine(output))).toEqual({
				jsonrpc: '2.0',
				id: 'call-7',
				error: { code: -32600, message: 'Invalid Request' },
			})
			handle.stop()
		})

		// The `StdioServerInterface` lifetime the guide's Methods table states: `start()` arms the
		// pump once, `stop()` ends that handle permanently, and each takes effect on `input` at
		// once. A repeated `stop()` is pinned by the release row earlier in this block.
		it('arms the pump once however many times start() is called', async () => {
			const { input, output } = createStdioPair()
			const handle = createStdioServer(createCalculatorServer(), { input, output })
			handle.start()
			handle.start()
			handle.start()

			const chunks: string[] = []
			output.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
			input.write(
				`${JSON.stringify(
					createJSONRPCRequest({
						method: 'server/discover',
						id: 1,
						params: { _meta: MODERN_METADATA },
					}),
				)}\n`,
			)
			await waitForDelay(20)

			// A second arm would parse the same line again and answer it again.
			expect(chunks.join('').split('\n').filter(Boolean)).toHaveLength(1)
			handle.stop()
		})

		it('arms nothing on a start() after stop(), so serving again takes a fresh handle', async () => {
			const { input, output } = createStdioPair()
			const handle = createStdioServer(createCalculatorServer(), { input, output })
			handle.start()
			handle.stop()
			handle.start()

			const chunks: string[] = []
			output.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
			input.write(
				`${JSON.stringify(
					createJSONRPCRequest({
						method: 'server/discover',
						id: 1,
						params: { _meta: MODERN_METADATA },
					}),
				)}\n`,
			)
			await waitForDelay(20)

			expect(chunks).toEqual([])
		})

		it('subscribes to input on start() and releases it on stop(), each synchronously', () => {
			const { input, output } = createStdioPair()
			const handle = createStdioServer(createCalculatorServer(), { input, output })
			const counts = [input.listenerCount('data')]

			handle.start()
			counts.push(input.listenerCount('data'))
			handle.stop()
			counts.push(input.listenerCount('data'))

			// Read on the line after each call, so a subscription deferred to a later tick reads 0
			// where this expects 1.
			expect(counts).toEqual([0, 1, 0])
		})
	})
})
