import { buildJSONRPCResult } from '@orkestrel/jsonrpc'
import type { MCPSessionState } from '@src/server'
import type { AppState } from '../../setupServer.js'
import { request } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import {
	createMCPClient,
	createMCPLegacy,
	createMCPLegacyClientTransport,
	createMCPServer,
	MCPError,
	MCP_FALLBACK_VERSION,
	MCP_META_CAPABILITIES,
	MCP_META_VERSION,
	MCP_METHOD_HEADER,
	MCP_MODERN_VERSION,
	MCP_PROTOCOL_VERSION_HEADER,
	MCP_SESSION_HEADER,
	createHTTPClientTransport,
} from '@src/core'
import { createDispatcher } from '@orkestrel/router'
import { createServer } from '@orkestrel/server'
import { createToolManager } from '@orkestrel/tool'
import { createMCPRoutes, createMCPSession } from '@src/server'
import { createTeardown, waitForDelay } from '@orkestrel/test'
import {
	createCalculatorServer,
	createJSONRPCNotification,
	createJSONRPCRequest,
	createManualClock,
	postJSON,
	MCPFixtureCell,
} from '../../setup.js'
import {
	authenticateCaller,
	startSession,
	postSession,
	openSessionStream,
	takeEvents,
	triggerPush,
	startServer,
} from '../../setupServer.js'

// ── createMCPSession — the plug-and-play stateful session middleware ─────────
//
// src/server/middlewares.ts — `createMCPSession` is the NATIVE MCP session layer (NO
// dependency on `@orkestrel/middleware`): a closure `Map` mints a session on `initialize`,
// validates the `mcp-session-id` header on every other `POST`, serves the resumable `GET
// {path}` SSE channel and the `DELETE {path}` session-end, with a lazy idle-TTL sweep.
// Composed through `server.use(createMCPSession())` IN FRONT of a session-AGNOSTIC
// `createMCPRoutes(mcp)` and proven over a REAL `@orkestrel/server` + a REAL `MCPServer` through
// `fetch` (no live model): an `initialize` POST MINTS a session id returned in the
// `mcp-session-id` header; a NON-initialize POST must echo a VALID id (missing / unknown → a
// 404 + a JSON-RPC error body); a `DELETE {path}` → 204 then the session is gone (a later echo
// → 404); and the resumable `GET {path}` SSE channel (a server-side push ARRIVES decoded through
// the core `SSEParser`, a reconnect echoing `Last-Event-ID` REPLAYS). The push is driven the
// REAL way — an in-request app middleware reads `context.state.session` (set by
// `createMCPSession` for a validated request) and `.push`es, so the test exercises push AND
// demonstrates the in-request push pattern. The `MCPClient` round-trip proves the client
// ECHOES the captured session end to end. (The folded replay-log mechanics — append / replay /
// `session.capacity` / TTL — are unit-tested on the `MCPSession` entity in MCPSession.test.ts.)

// The consumer TState this suite threads through the spine — extends MCPSessionState so
// createMCPSession can set `context.state.session`.
const teardown = createTeardown()

describe('handshake HTTP session acceptance', () => {
	afterEach(() => teardown.destroy())
	it.for([
		{
			composition: 'session',
			withSession: true,
			applySession: (server: ReturnType<typeof createServer<MCPSessionState>>) => {
				server.use(createMCPSession())
			},
		},
		{
			composition: 'stateless',
			withSession: false,
			applySession: () => {},
		},
	])(
		'answers a sessionless $composition ping before initialize during pending handshake',
		async ({ withSession, applySession }) => {
			const readiness = Promise.withResolvers<void>()
			const entered = Promise.withResolvers<void>()
			const calls = new MCPFixtureCell(0)
			const observations: MCPSessionState[] = []
			const protocols: Array<string | null> = []
			const mcp = createMCPServer({
				identity: { name: 'ready', version: '1.0.0' },
				tools: createToolManager(),
				handshake: () => {
					calls.value += 1
					entered.resolve()
					return readiness.promise
				},
			})
			const dispatcher = createDispatcher<MCPSessionState>()
			dispatcher.add(createMCPRoutes<MCPSessionState>(createMCPLegacy(mcp)))
			const server = createServer<MCPSessionState>({ dispatcher, state: () => ({}) })
			applySession(server)
			server.use((input, context, next) => {
				observations.push(context.state)
				protocols.push(input.headers.get(MCP_PROTOCOL_VERSION_HEADER))
				return next()
			})
			const handle = await startServer(server)
			teardown.add(() => {
				readiness.resolve()
				return handle.stop()
			})
			const initializing = postJSON(handle.base, createJSONRPCRequest())
			await entered.promise
			const ping = await postJSON(handle.base, { jsonrpc: '2.0', id: 2, method: 'ping' })
			expect(ping.status).toBe(200)
			expect(await ping.json()).toEqual({ jsonrpc: '2.0', id: 2, result: {} })
			expect(ping.headers.get(MCP_SESSION_HEADER)).toBeNull()
			expect(observations).toHaveLength(2)
			expect(observations[1]).not.toHaveProperty('session')
			expect(protocols[1]).toBeNull()
			expect(calls.value).toBe(1)
			readiness.resolve()
			const initialized = await initializing
			expect(initialized.status).toBe(200)
			expect(await initialized.json()).toMatchObject({
				result: { protocolVersion: '2025-11-25' },
			})
			expect(initialized.headers.has(MCP_SESSION_HEADER)).toBe(withSession)
		},
	)

	it.each(['application/json', 'application/json, text/event-stream'])(
		'stores no session on handshake refusal and mints one on success for %s',
		async (accept) => {
			const refused = new MCPFixtureCell(true)
			const candidate = new MCPFixtureCell<string | undefined>(undefined)
			const mcp = createMCPServer({
				identity: { name: 'ready', version: '1.0.0' },
				tools: createToolManager(),
				async handshake() {
					if (refused.value) throw new MCPError('not ready', -32042, { code: 'NOT_READY' })
				},
			})
			const dispatcher = createDispatcher<MCPSessionState>()
			dispatcher.add(createMCPRoutes<MCPSessionState>(createMCPLegacy(mcp)))
			const server = createServer<MCPSessionState>({ dispatcher, state: () => ({}) })
			server.use(createMCPSession())
			server.use((_request, context, next) => {
				candidate.value = context.state.session?.id
				return next()
			})
			const handle = await startServer(server)
			teardown.add(() => handle.stop())
			const failure = await postJSON(handle.base, createJSONRPCRequest(), { headers: { accept } })
			expect(failure.status).toBe(200)
			expect(await failure.text()).toContain(
				'"error":{"code":-32042,"message":"not ready","data":{"code":"NOT_READY"}}',
			)
			expect(failure.headers.get(MCP_SESSION_HEADER)).toBeNull()
			expect(candidate.value).toEqual(expect.any(String))
			const absent = await fetch(`${handle.base}/mcp`, {
				method: 'DELETE',
				headers: { [MCP_SESSION_HEADER]: candidate.value ?? '' },
			})
			expect(absent.status).toBe(404)
			refused.value = false
			const success = await postJSON(handle.base, createJSONRPCRequest(), { headers: { accept } })
			expect(success.status).toBe(200)
			expect(success.headers.get('content-type')).toContain(
				accept.includes('text/event-stream') ? 'text/event-stream' : 'application/json',
			)
			expect(await success.text()).toContain('"result":{"protocolVersion"')
			expect(success.headers.get(MCP_SESSION_HEADER)).toBe(candidate.value)
			const live = candidate.value
			refused.value = true
			const repeated = await postJSON(handle.base, createJSONRPCRequest(), {
				headers: { accept, [MCP_SESSION_HEADER]: live ?? '' },
			})
			expect(repeated.status).toBe(200)
			expect(await repeated.text()).toContain('"error":{"code":-32042')
			expect(repeated.headers.get(MCP_SESSION_HEADER)).toBe(live)
			expect(candidate.value).toBe(live)
			const stored = await fetch(`${handle.base}/mcp`, {
				method: 'DELETE',
				headers: { [MCP_SESSION_HEADER]: candidate.value ?? '' },
			})
			expect(stored.status).toBe(204)
		},
	)

	it('mints a session for an SSE initialize result even when handshake is omitted', async () => {
		const handle = await startSession(teardown)
		const response = await postJSON(handle.base, createJSONRPCRequest(), {
			headers: { accept: 'application/json, text/event-stream' },
		})
		expect(response.headers.get('content-type')).toContain('text/event-stream')
		expect(await response.text()).toContain('data:')
		const id = response.headers.get(MCP_SESSION_HEADER)
		expect(id).toEqual(expect.any(String))
		const stored = await fetch(`${handle.base}/mcp`, {
			method: 'DELETE',
			headers: { [MCP_SESSION_HEADER]: id ?? '' },
		})
		expect(stored.status).toBe(204)
	})
})

// The in-request PUSH pattern as a tiny app middleware: on a POST carrying `x-push-now`, read the
// session off `context.state` (set by `createMCPSession` for a validated request) and push the
// supplied message to its resumable GET stream — then short-circuit 202. The real shape of a
// request handler pushing a server-initiated message (no test-only seam).
describe('createMCPSession — mint / validate / DELETE', () => {
	afterEach(() => teardown.destroy())
	it('mints a session id on initialize and returns it in the mcp-session-id header', async () => {
		const handle = await startSession(teardown)
		const response = await postJSON(
			handle.base,
			createJSONRPCRequest({ params: { protocolVersion: '2025-06-18' } }),
		)
		expect(response.status).toBe(200)
		const id = response.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()
		// A v4 UUID — proves it is `crypto.randomUUID`, not a counter.
		expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
		// The body is the normal negotiated handshake — the session adds the header, not a new shape.
		expect((await response.json()).result.protocolVersion).toBe('2025-06-18')
	})

	it('accepts tools/list echoing the minted id', async () => {
		const handle = await startSession(teardown)
		const init = await postJSON(
			handle.base,
			createJSONRPCRequest({ params: { protocolVersion: '2025-11-25' } }),
		)
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()
		const listed = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'tools/list', id: 2 }),
		)
		expect(listed.status).toBe(200)
		expect((await init.clone().json()).result.protocolVersion).toBe('2025-11-25')
		const body = await listed.json()
		expect(body.result.tools.map((tool: { name: string }) => tool.name)).toEqual(['add', 'boom'])
	})

	it('accepts a post-initialize request with the pinned protocol-version header', async () => {
		const handle = await startSession(teardown)
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		const response = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 7 }),
			{ [MCP_PROTOCOL_VERSION_HEADER]: '2025-11-25' },
		)

		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 7, result: {} })
	})

	// The mint and the header check are two independent reads of the requested revision, and
	// each is pinned to its own literal in its own unit row. This row drives them together at
	// the older legacy revision, so a divergence between them fails here whichever side moved.
	it('pins a session to the requested older legacy revision and accepts that header', async () => {
		const handle = await startSession(teardown)
		const init = await postJSON(
			handle.base,
			createJSONRPCRequest({ params: { protocolVersion: MCP_FALLBACK_VERSION } }),
		)
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect((await init.clone().json()).result.protocolVersion).toBe(MCP_FALLBACK_VERSION)
		const response = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 9 }),
			{ [MCP_PROTOCOL_VERSION_HEADER]: MCP_FALLBACK_VERSION },
		)

		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 9, result: {} })
	})

	it('rejects a different supported protocol-version header on a live session', async () => {
		const handle = await startSession(teardown)
		const init = await postJSON(
			handle.base,
			createJSONRPCRequest({ params: { protocolVersion: '2025-11-25' } }),
		)
		const id = init.headers.get(MCP_SESSION_HEADER)
		const response = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 8 }),
			{ [MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18' },
		)

		expect(response.status).toBe(400)
		expect(await response.json()).toEqual({
			jsonrpc: '2.0',
			id: 8,
			error: {
				code: -32020,
				message:
					"MCP-Protocol-Version header does not match the active session version '2025-11-25'.",
			},
		})
	})

	it('rejects a mismatched notification with a null id on a live session', async () => {
		const handle = await startSession(teardown)
		const init = await postJSON(
			handle.base,
			createJSONRPCRequest({ params: { protocolVersion: '2025-11-25' } }),
		)
		const id = init.headers.get(MCP_SESSION_HEADER)
		const response = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCNotification('notifications/initialized'),
			{ [MCP_PROTOCOL_VERSION_HEADER]: '2025-06-18' },
		)

		expect(response.status).toBe(400)
		expect(await response.json()).toEqual({
			jsonrpc: '2.0',
			id: null,
			error: {
				code: -32020,
				message:
					"MCP-Protocol-Version header does not match the active session version '2025-11-25'.",
			},
		})
	})

	it('rejects a post-initialize request with an unsupported protocol-version header', async () => {
		const handle = await startSession(teardown)
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		const response = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 8 }),
			{ [MCP_PROTOCOL_VERSION_HEADER]: '2099-01-01' },
		)

		expect(response.status).toBe(400)
		expect(await response.json()).toEqual({
			jsonrpc: '2.0',
			id: 8,
			error: {
				code: -32020,
				message:
					"MCP-Protocol-Version header does not match the active session version '2025-11-25'.",
			},
		})
	})

	it('retains and returns no session for a rejected initialize request', async () => {
		const handle = await startSession(teardown)
		const response = await postJSON(handle.base, createJSONRPCRequest(), {
			headers: { [MCP_PROTOCOL_VERSION_HEADER]: '2099-01-01' },
		})

		expect(response.status).toBe(400)
		expect((await response.clone().json()).error.code).toBe(-32022)
		expect(response.headers.get(MCP_SESSION_HEADER)).toBeNull()
	})

	it('returns 404 with a JSON-RPC error body on a non-initialize POST with NO session id', async () => {
		const handle = await startSession(teardown)
		const response = await postSession(
			handle.base,
			undefined,
			createJSONRPCRequest({ method: 'tools/list', id: 3 }),
		)
		expect(response.status).toBe(404)
		expect(await response.json()).toEqual({
			jsonrpc: '2.0',
			id: null,
			error: { code: -32600, message: 'Session not found' },
		})
	})

	it('returns 404 with a JSON-RPC error body on a non-initialize POST with an UNKNOWN session id', async () => {
		const handle = await startSession(teardown)
		const response = await postSession(
			handle.base,
			'00000000-0000-4000-8000-000000000000', // well-formed but never minted
			createJSONRPCRequest({ method: 'ping', id: 4 }),
		)
		expect(response.status).toBe(404)
		expect((await response.json()).error.message).toBe('Session not found')
	})

	it('requires NO session header on an initialize POST (it mints, never validates)', async () => {
		// Even with the session middleware on, the FIRST request (initialize) carries no id and must
		// succeed — otherwise a client could never bootstrap. It mints, returning the new id.
		const handle = await startSession(teardown)
		const response = await postSession(handle.base, undefined, createJSONRPCRequest())
		expect(response.status).toBe(200)
		expect(response.headers.get(MCP_SESSION_HEADER)).not.toBeNull()
	})

	it('passes a modern POST straight through and ignores an unknown session id', async () => {
		const handle = await startSession(teardown)
		const response = await postSession(
			handle.base,
			'unknown-modern-session',
			createJSONRPCRequest({
				method: 'server/discover',
				params: {
					_meta: {
						[MCP_META_VERSION]: MCP_MODERN_VERSION,
						[MCP_META_CAPABILITIES]: {},
					},
				},
			}),
			{
				[MCP_PROTOCOL_VERSION_HEADER]: MCP_MODERN_VERSION,
				[MCP_METHOD_HEADER]: 'server/discover',
			},
		)

		expect(response.status).toBe(200)
		expect(response.headers.get(MCP_SESSION_HEADER)).toBeNull()
		expect((await response.json()).result.supportedVersions).toContain(MCP_MODERN_VERSION)
	})

	it('preserves middleware-resolved caller context across its rebuilt POST request', async () => {
		const caller = Object.freeze({ subject: 'session-user' })
		const seen: unknown[] = []
		const mcp = createCalculatorServer()
		mcp.methods.add('demo/caller', async (call, options) => {
			seen.push(options.caller)
			return buildJSONRPCResult(call.id, { resultType: 'complete' })
		})
		const dispatcher = createDispatcher<AppState>()
		dispatcher.add(
			createMCPRoutes<AppState>(mcp, {
				caller: (_request, context) => context?.state.caller,
			}),
		)
		const server = createServer<AppState>({ dispatcher, state: () => ({}) })
		server.use(authenticateCaller(caller))
		server.use(createMCPSession<AppState>())
		const handle = await startServer(server)
		teardown.add(() => handle.stop())
		const response = await postJSON(
			handle.base,
			createJSONRPCRequest({
				method: 'demo/caller',
				params: {
					_meta: {
						[MCP_META_VERSION]: '2026-07-28',
						[MCP_META_CAPABILITIES]: {},
					},
				},
			}),
			{
				headers: {
					[MCP_PROTOCOL_VERSION_HEADER]: '2026-07-28',
					[MCP_METHOD_HEADER]: 'demo/caller',
				},
			},
		)

		expect(response.status).toBe(200)
		expect(seen).toEqual([caller])
	})

	it('still returns the route -32700 for a malformed body on a VALID session (not pre-empted)', async () => {
		const handle = await startSession(teardown)
		// Mint a session first; a malformed body carrying that VALID id resolves the session (the
		// generic valid-session branch wins BEFORE the mint predicate awaits the body), so the
		// session layer passes it through and `createMCPRoutes` returns the canonical parse error —
		// transport-level parse failures stay the route's job, not the session gate's.
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()
		const response = await fetch(`${handle.base}/mcp`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				...(id === null ? {} : { [MCP_SESSION_HEADER]: id }),
			},
			body: '{ not valid json',
		})
		expect(response.status).toBe(400)
		expect(await response.json()).toEqual({
			jsonrpc: '2.0',
			id: null,
			error: { code: -32700, message: 'Parse error' },
		})
	})

	it('answers a body an earlier layer locked unread as the route answers an unreadable body', async () => {
		const dispatcher = createDispatcher<MCPSessionState>()
		dispatcher.add(createMCPRoutes<MCPSessionState>(createMCPLegacy(createCalculatorServer())))
		const server = createServer<MCPSessionState>({ dispatcher, state: () => ({}) })
		server.use((input, _context, next) => {
			input.body?.getReader()
			return next()
		})
		server.use(createMCPSession())
		const handle = await startServer(server)
		teardown.add(() => handle.stop())
		const response = await postJSON(handle.base, createJSONRPCRequest())

		expect(response.status).toBe(400)
		expect(response.headers.get(MCP_SESSION_HEADER)).toBeNull()
		expect(await response.json()).toEqual({
			jsonrpc: '2.0',
			id: null,
			error: { code: -32700, message: 'Parse error' },
		})
	})

	it('forwards a session POST as the one server-built Request with the pinned protocol header and unscrubbed body', async () => {
		const dispatcher = createDispatcher<MCPSessionState>()
		dispatcher.add(createMCPRoutes<MCPSessionState>(createMCPLegacy(createCalculatorServer())))
		const server = createServer<MCPSessionState>({ dispatcher, state: () => ({}) })
		const before: Request[] = []
		const after: Request[] = []
		const protocols: Array<string | null> = []
		const bodies: string[] = []
		server.use((input, _context, next) => {
			before.push(input)
			return next()
		})
		server.use(createMCPSession())
		server.use(async (input, _context, next) => {
			after.push(input)
			protocols.push(input.headers.get(MCP_PROTOCOL_VERSION_HEADER))
			bodies.push(await input.clone().text())
			return next()
		})
		const handle = await startServer(server)
		teardown.add(() => handle.stop())
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()
		const text = '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{"constructor":"kept"}}'
		const response = await fetch(`${handle.base}/mcp`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				...(id === null ? {} : { [MCP_SESSION_HEADER]: id }),
			},
			body: text,
		})

		expect(response.status).toBe(200)
		expect((await response.json()).result.tools.map((tool: { name: string }) => tool.name)).toEqual(
			['add', 'boom'],
		)
		expect(after[1]).toBe(before[1])
		expect(protocols[1]).toBe('2025-11-25')
		expect(bodies[1]).toBe(text)
	})

	it('returns 204 on DELETE {path} with the id and removes the session (a later echo returns 404)', async () => {
		const handle = await startSession(teardown)
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()

		const deleted = await fetch(`${handle.base}/mcp`, {
			method: 'DELETE',
			headers: id === null ? {} : { [MCP_SESSION_HEADER]: id },
		})
		expect(deleted.status).toBe(204)
		expect(await deleted.text()).toBe('')

		// The session no longer validates — a subsequent echo is rejected as unknown.
		const after = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 5 }),
		)
		expect(after.status).toBe(404)
	})

	it('returns 404 on DELETE with an unknown or missing id (no session to end)', async () => {
		const handle = await startSession(teardown)
		const missing = await fetch(`${handle.base}/mcp`, { method: 'DELETE' })
		expect(missing.status).toBe(404)
		const unknown = await fetch(`${handle.base}/mcp`, {
			method: 'DELETE',
			headers: { [MCP_SESSION_HEADER]: 'never-minted' },
		})
		expect(unknown.status).toBe(404)
	})

	it('denies session verbs with an unlisted origin and accepts an allowlisted origin', async () => {
		const deniedHandle = await startSession(teardown)
		const deniedInit = await postJSON(deniedHandle.base, createJSONRPCRequest())
		const deniedId = deniedInit.headers.get(MCP_SESSION_HEADER)
		const denied = await fetch(`${deniedHandle.base}/mcp`, {
			method: 'DELETE',
			headers: {
				origin: 'https://client.example',
				...(deniedId === null ? {} : { [MCP_SESSION_HEADER]: deniedId }),
			},
		})

		const allowedHandle = await startSession(teardown, {
			origin: { origins: ['https://client.example'] },
		})
		const allowedInit = await postJSON(allowedHandle.base, createJSONRPCRequest())
		const allowedId = allowedInit.headers.get(MCP_SESSION_HEADER)
		const allowed = await fetch(`${allowedHandle.base}/mcp`, {
			method: 'DELETE',
			headers: {
				origin: 'https://client.example',
				...(allowedId === null ? {} : { [MCP_SESSION_HEADER]: allowedId }),
			},
		})

		expect(denied.status).toBe(403)
		expect(allowed.status).toBe(204)
	})

	it('delegates a present unlisted origin to an upstream validator when disabled', async () => {
		const handle = await startSession(teardown, { origin: { enabled: false } })
		const response = await postJSON(handle.base, createJSONRPCRequest(), {
			headers: { origin: 'https://unlisted.example' },
		})

		expect(response.status).toBe(200)
		expect(response.headers.get(MCP_SESSION_HEADER)).not.toBeNull()
	})

	it('accepts a loopback Origin by default and mints a session', async () => {
		const handle = await startSession(teardown)
		const response = await postJSON(handle.base, createJSONRPCRequest(), {
			headers: { origin: handle.base },
		})

		expect(response.status).toBe(200)
		expect(response.headers.get(MCP_SESSION_HEADER)).not.toBeNull()
	})

	it('rejects a DNS-rebinding shape before minting a session', async () => {
		const handle = await startSession(teardown)
		const body = JSON.stringify(createJSONRPCRequest())
		const outcome = await new Promise<{
			readonly status: number | undefined
			readonly session: string | string[] | undefined
		}>((resolve, reject) => {
			const outgoing = request(`${handle.base}/mcp`, {
				method: 'POST',
				headers: {
					Host: 'evil.com',
					Origin: 'http://evil.com',
					'content-type': 'application/json',
				},
			})
			outgoing.on('response', (response) => {
				response.resume()
				response.on('end', () => {
					resolve({
						status: response.statusCode,
						session: response.headers[MCP_SESSION_HEADER],
					})
				})
			})
			outgoing.on('error', reject)
			outgoing.end(body)
		})

		expect(outcome.status).toBe(403)
		expect(outcome.session).toBeUndefined()
	})

	it('passes a request to ANOTHER path straight through (the middleware owns only its path)', async () => {
		// The session middleware owns `/mcp`; a POST to a different path is not session-gated. With no
		// route registered there, the spine 404s it — proving the middleware did not short-circuit /
		// 404 it as an unknown session.
		const handle = await startSession(teardown)
		const response = await fetch(`${handle.base}/other`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(createJSONRPCRequest({ method: 'tools/list', id: 6 })),
		})
		expect(response.status).toBe(404)
		// And it is the spine's plain-text route-miss 404, not the session's JSON-RPC
		// "Session not found" error body — proving the middleware did not intercept it.
		expect(await response.text()).toBe('Not Found')
	})
})

// ── Resumable server→client SSE stream (the GET-SSE push tier) ───────────────
//
// `createMCPSession` registers the resumable `GET {path}` SSE channel: a server-side push ARRIVES
// on the open stream decoded through the core `SSEParser` (`readSSEStream`) carrying a monotone id, and
// a reconnect echoing `Last-Event-ID` REPLAYS the missed events in order. The push is driven the
// REAL way — the in-request `pushTrigger` app middleware reads `context.state.session` and
// `.push`es. The long-lived stream is read with a BOUNDED reader (take N then abort, so the test
// never hangs).

// Open the resumable GET-SSE stream for `id` and return the live `Response` + abort `controller`.
// Sends the session header + optional resume cursor.
describe('createMCPSession — resumable GET-SSE push channel', () => {
	afterEach(() => teardown.destroy())
	it('delivers an in-request push on the open stream, decoded and carrying an id', async () => {
		const pushed = createJSONRPCRequest({ method: 'notifications/message', id: 'srv-1' })
		const handle = await startSession(teardown, { push: pushed })
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()
		if (id === null) throw new Error('expected mcp-session-id header')

		// Open the GET stream (the middleware attaches it synchronously before the head flushes).
		const { response, controller } = await openSessionStream(handle.base, id)
		expect(response.status).toBe(200)
		expect(response.headers.get('content-type')).toContain('text/event-stream')
		expect(response.headers.get('x-accel-buffering')).toBe('no')

		// Drive the push the REAL way: an in-request handler reads the session off context.state and
		// pushes — the message fans out to the attached stream.
		const triggered = await triggerPush(handle.base, id)
		expect(triggered.status).toBe(202)

		const events = await takeEvents(response, 1)
		controller.abort()
		expect(events).toHaveLength(1)
		expect(JSON.parse(events[0]?.data ?? '')).toEqual(pushed)
		expect(events[0]?.id).toBeDefined()
	})

	it('replays missed events in order on a reconnect with Last-Event-ID', async () => {
		const pushed = createJSONRPCRequest({ method: 'notifications/message', id: 'srv' })
		const handle = await startSession(teardown, { push: pushed })
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()
		if (id === null) throw new Error('expected mcp-session-id header')

		// First connection: trigger THREE pushes and read all three (capturing their ids).
		const first = await openSessionStream(handle.base, id)
		await triggerPush(handle.base, id)
		await triggerPush(handle.base, id)
		await triggerPush(handle.base, id)
		const seen = await takeEvents(first.response, 3)
		first.controller.abort() // disconnect → the server detaches the stream
		expect(seen.map((event) => JSON.parse(event.data))).toEqual([pushed, pushed, pushed])

		// Reconnect echoing the FIRST event's id — the server replays every event STRICTLY AFTER it
		// (#2, #3) in order, ahead of any future live push.
		const cursor = seen[0]?.id
		expect(cursor).toBeDefined()
		const second = await openSessionStream(handle.base, id, cursor)
		const replayed = await takeEvents(second.response, 2)
		second.controller.abort()
		expect(replayed.map((event) => JSON.parse(event.data))).toEqual([pushed, pushed])
		// The replayed events keep their original ids (so the client can re-resume from them).
		expect(replayed.map((event) => event.id)).toEqual([seen[1]?.id, seen[2]?.id])
	})

	it('forwards the session capacity to each session it mints', async () => {
		const pushed = createJSONRPCRequest({ method: 'notifications/message', id: 'srv' })
		const handle = await startSession(teardown, { push: pushed, session: { capacity: 2 } })
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()
		if (id === null) throw new Error('expected mcp-session-id header')

		const first = await openSessionStream(handle.base, id)
		await triggerPush(handle.base, id)
		await triggerPush(handle.base, id)
		await triggerPush(handle.base, id)
		const seen = await takeEvents(first.response, 3)
		first.controller.abort()

		const cursor = seen[0]?.id
		expect(cursor).toBeDefined()
		const second = await openSessionStream(handle.base, id, cursor)
		await triggerPush(handle.base, id)
		const received = await takeEvents(second.response, 1)
		second.controller.abort()
		expect(received[0]?.id).not.toBe(seen[1]?.id)
	})

	// The middleware's `clock` is the deterministic seam a TTL test advances, and the log the
	// minted session carries runs its own lazy sweep. The fresh push keeps a reverted session's
	// stream readable after its wall-clock sweep drops the replay, so the control fails on the
	// replayed id rather than waiting for an event that never arrives.
	it('forwards its own clock to the session it mints, so the replay log sweeps on that clock', async () => {
		const pushed = createJSONRPCRequest({ method: 'notifications/message', id: 'srv' })
		const clock = createManualClock()
		const handle = await startSession(teardown, {
			push: pushed,
			clock: clock.now,
			session: { ttl: 1 },
		})
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()
		if (id === null) throw new Error('expected mcp-session-id header')

		const first = await openSessionStream(handle.base, id)
		await triggerPush(handle.base, id)
		await triggerPush(handle.base, id)
		const seen = await takeEvents(first.response, 2)
		first.controller.abort()

		const cursor = seen[0]?.id
		expect(cursor).toBeDefined()
		const second = await openSessionStream(handle.base, id, cursor)
		await triggerPush(handle.base, id)
		const received = await takeEvents(second.response, 1)
		second.controller.abort()
		expect(received[0]?.id).toBe(seen[1]?.id)
	})

	it('returns 404 with a JSON-RPC error body on GET with a MISSING session id', async () => {
		const handle = await startSession(teardown)
		const response = await fetch(`${handle.base}/mcp`, { headers: { accept: 'text/event-stream' } })
		expect(response.status).toBe(404)
		expect(await response.json()).toEqual({
			jsonrpc: '2.0',
			id: null,
			error: { code: -32600, message: 'Session not found' },
		})
	})

	it('returns 404 on GET with an UNKNOWN session id', async () => {
		const handle = await startSession(teardown)
		const response = await fetch(`${handle.base}/mcp`, {
			headers: { accept: 'text/event-stream', [MCP_SESSION_HEADER]: 'never-minted' },
		})
		expect(response.status).toBe(404)
		expect((await response.json()).error.message).toBe('Session not found')
	})
})

describe('createMCPSession — lazy session TTL eviction', () => {
	afterEach(() => teardown.destroy())
	it('treats a session idle past the ttl as absent (a later echo returns 404)', async () => {
		// A 50ms TTL driven by the INJECTED manual clock (`MCPSessionMiddlewareOptions.clock`): mint at t=0,
		// advance PAST the ttl without touching the session, and a subsequent echo finds it evicted
		// (dropped lazily on the next access — no background timer). Manual time — no real wait, no
		// wall-clock race under suite load.
		const clock = createManualClock()
		const handle = await startSession(teardown, { ttl: 50, clock: clock.now })
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()
		clock.advance(80) // > the 50ms ttl, no touch → evicted lazily on the next access
		const after = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 2 }),
		)
		expect(after.status).toBe(404)
	})

	it('keeps an actively-used session alive past the original idle window (touch on access)', async () => {
		// TTL 80ms on the manual clock. Mint at t=0, echo at t=50 (touches → the idle window
		// restarts), echo again at t=100 (only 50ms since the touch) → still live. Touch-on-access
		// keeps an active session young — explicit instants, zero real waits.
		const clock = createManualClock()
		const handle = await startSession(teardown, { ttl: 80, clock: clock.now })
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()
		clock.advance(50)
		const mid = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 2 }),
		)
		expect(mid.status).toBe(200) // touched at t=50 — restarts the window
		clock.advance(50)
		const after = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 3 }),
		)
		expect(after.status).toBe(200) // 50ms since the touch < 80ms → still alive
	})
})

// ── `touched` is the instant of the LAST access ──────────────────────────────
//
// `MCPSessionEntry.touched` is defined as the instant of the last access, and both session
// paths read the clock BEFORE `await next(forwarded)` and installed the entry AFTER it. Every
// existing TTL spec above advances the clock BETWEEN requests, where the two instants are the
// same number, so none of them could ever see the difference. These advance it DURING the
// request instead: `createClockMiddleware` sits behind the session layer and consumes 60ms of
// the injected manual clock inside a 50ms `ttl`, so a session stamped at request START is
// already expired by the time it is stored.

describe('createMCPSession — `touched` is the instant of the last access', () => {
	afterEach(() => teardown.destroy())
	// The MINT path. `createMCPSession` stamps `touched` when it mints, suspends across
	// the whole `initialize` round trip, then inserts that PRE-suspension instant. A handshake
	// that takes longer than the ttl is therefore inserted ALREADY EXPIRED, and the very next
	// request for the id the server advertised is swept before it is resolved → 404.
	it('keeps a session live for the id it advertised when initialize outlasts the ttl', async () => {
		const clock = createManualClock()
		const handle = await startSession(teardown, {
			ttl: 50,
			clock: clock.now,
			elapse: { clock, ms: 60 },
		})

		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()

		const echoed = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 2 }),
		)
		expect(echoed.status).toBe(200)
	})

	// The RESOLVED-EXISTING path, which has the same shape at `:140-141` and needs its
	// own proof: a session that is used CONTINUOUSLY, by requests each of which outlasts the ttl,
	// must never expire. Its `touched` is re-read after each suspension or every long request
	// leaves the session one sweep away from death.
	it('keeps a continuously-used session alive across requests that each outlast the ttl', async () => {
		const clock = createManualClock()
		const handle = await startSession(teardown, {
			ttl: 50,
			clock: clock.now,
			elapse: { clock, ms: 60 },
		})

		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()

		const first = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 2 }),
		)
		expect(first.status).toBe(200)

		// The second echo is the one the resolved path decides: it is swept against a cutoff that
		// has moved 60ms while the FIRST echo was in flight.
		const second = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 3 }),
		)
		expect(second.status).toBe(200)
	})

	// The control, drawn from OUTSIDE the population the preceding rows cover. Those rows are
	// requests whose handler produces a RESULT; this one is a notification, answered `202` by a
	// handler that computes nothing and returns no body. A fix that re-stamped only where it
	// happened to be looking — the result path, the `response.ok` branch, a request carrying an
	// `id` — passes both rows and fails here.
	it('re-stamps touched on a 202 notification even though it answers no request', async () => {
		const clock = createManualClock()
		const handle = await startSession(teardown, {
			ttl: 50,
			clock: clock.now,
			elapse: { clock, ms: 60 },
		})

		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()

		const accepted = await postSession(handle.base, id ?? undefined, {
			jsonrpc: '2.0',
			method: 'notifications/initialized',
		})
		expect(accepted.status).toBe(202)

		const echoed = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 4 }),
		)
		expect(echoed.status).toBe(200)
	})

	// RETAINED, and asserted rather than inspected, so the mint and resolve paths cannot silently
	// invert it. The TTL sweep runs BEFORE the id is resolved: an idle-expired session is gone
	// from the store, not merely refused. Were resolution to run first, the echo would touch the
	// entry and carry it past its own cutoff — a session that never dies while anyone knocks.
	it('sweeps expired sessions before resolving the id, so a stale echo cannot revive one', async () => {
		const clock = createManualClock()
		const handle = await startSession(teardown, { ttl: 50, clock: clock.now })
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()

		clock.advance(80) // idle past the ttl, BETWEEN requests
		const echoed = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 2 }),
		)
		expect(echoed.status).toBe(404)

		// Gone from the STORE, not merely refused by resolution: a DELETE for the same id has
		// nothing to remove either.
		const deleted = await fetch(`${handle.base}/mcp`, {
			method: 'DELETE',
			headers: { [MCP_SESSION_HEADER]: id ?? '' },
		})
		expect(deleted.status).toBe(404)
	})

	// Re-asking after a suspension is the OTHER half of reading the clock late: the write-back
	// consults the store again, because a `DELETE` that lands while a POST is parked downstream
	// has ended the session, and a blind re-stamp would put it back. The same defect class as
	// the WebSocket transport's, at a second door.
	it('prevents write-back from undoing a DELETE that lands during a suspended POST', async () => {
		const handle = await startSession(teardown, { hold: 60 })
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)
		expect(id).not.toBeNull()

		const parked = postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 2 }),
		)
		await waitForDelay(20) // the POST is now inside the session layer's `await next(...)`
		const deleted = await fetch(`${handle.base}/mcp`, {
			method: 'DELETE',
			headers: { [MCP_SESSION_HEADER]: id ?? '' },
		})
		expect(deleted.status).toBe(204)
		expect((await parked).status).toBe(200) // the in-flight request still answers

		// …and the session stays deleted: the write-back found the entry gone and left it gone.
		const after = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 3 }),
		)
		expect(after.status).toBe(404)
	})

	// The other half of the retention ordering claim: a session INSIDE its window is resolved by the
	// same sweep-then-resolve order and answers normally. Without this, "everything 404s" would
	// satisfy the assertion above.
	it('leaves a session inside its window untouched by the sweep', async () => {
		const clock = createManualClock()
		const handle = await startSession(teardown, { ttl: 50, clock: clock.now })
		const init = await postJSON(handle.base, createJSONRPCRequest())
		const id = init.headers.get(MCP_SESSION_HEADER)

		clock.advance(40) // inside the 50ms window
		const echoed = await postSession(
			handle.base,
			id ?? undefined,
			createJSONRPCRequest({ method: 'ping', id: 2 }),
		)
		expect(echoed.status).toBe(200)
	})
})

describe('MCPClient over a server with createMCPSession — the client echoes the session', () => {
	afterEach(() => teardown.destroy())
	it('passes session validation end to end across connect, tools/list, and tools/call', async () => {
		// A real stateful server (createMCPSession + createMCPRoutes); the HTTP client transport
		// captures the `mcp-session-id` from the initialize response and ECHOES it on every later
		// request — so the client clears the 404 session gate without any caller wiring. If the echo
		// were missing, `tools()` (the first post-initialize request) would 404.
		const handle = await startSession(teardown)
		const client = createMCPClient({
			transport: createMCPLegacyClientTransport(
				createHTTPClientTransport({ url: `${handle.base}/mcp` }),
				{ version: MCP_FALLBACK_VERSION },
			),
		})

		await client.connect() // initialize mints the session; the transport captures it
		expect(client.connected).toBe(true)

		const tools = await client.tools() // echoes the session → passes validation
		expect(tools.map((tool) => tool.name)).toEqual(['add', 'boom'])

		const value = await client.call('add', {}) // a tools/call, still echoing the session
		expect(value).toEqual({ resultType: 'complete', value: 5 })

		await client.disconnect()
	})
})
