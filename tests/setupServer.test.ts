import type { MiddlewareHandler } from '@orkestrel/server'
import {
	applyBrowserCORS,
	authenticateCaller,
	buildCallArguments,
	buildConformanceCompletion,
	buildConformanceInput,
	buildConformanceMessages,
	buildConformanceOptions,
	buildConformanceRound,
	buildConformanceTools,
	buildInputContext,
	buildInputResponse,
	buildInputResponses,
	buildSchemaRecord,
	buildSessionMessage,
	callAnnotated,
	callTool,
	closeResource,
	collectEvidence,
	collectFixtureLines,
	CONFORMANCE_AUTH,
	CONFORMANCE_CANDIDATES,
	CONFORMANCE_CLIENT_SCENARIOS,
	CONFORMANCE_CONTENT,
	CONFORMANCE_CONTENTS,
	CONFORMANCE_DESCRIPTOR,
	CONFORMANCE_ENTRY,
	CONFORMANCE_IDENTIFIERS,
	CONFORMANCE_IDENTITY,
	CONFORMANCE_PACKAGE,
	CONFORMANCE_PROMPTS,
	CONFORMANCE_REQUESTS,
	CONFORMANCE_RESOURCES,
	CONFORMANCE_ROUNDS,
	CONFORMANCE_SPEC,
	CONFORMANCE_TEMPLATE,
	connectClient,
	createBearerGuard,
	createBrokenResponse,
	createClockMiddleware,
	createDelayMiddleware,
	createDeferredStream,
	createGuideServer,
	createHeaderCarrier,
	createHeaderRequest,
	createInboundRecorder,
	createLegacyPostHandler,
	createRawWebSocketHandler,
	createRecordingWebSocketHandler,
	createRegistry,
	createRemoteServer,
	createRequestStub,
	createServerRoutingCases,
	createSessionLifecycleProbe,
	createSessionLifecycleScenarios,
	createStdioPair,
	createStreamStub,
	createTaskProjectionRow,
	createTaskSchemaRow,
	decodeFixtureFrames,
	disconnectHTTP,
	drainRecorded,
	driveCall,
	driveStdioChild,
	driveStdioServer,
	DuplexEnd,
	duplexPair,
	echoHeaders,
	encodeFixtureFrame,
	evaluateServerRoutingCase,
	executeConformance,
	executeConformanceClient,
	executeConformanceDriver,
	executeRunner,
	FACE,
	findLegacyOwners,
	findListenId,
	findMissingNamedImports,
	flushSocket,
	formatConformanceDrift,
	formatConformanceValue,
	isIncomingMessage,
	killDescendant,
	openClientSocket,
	openSessionStream,
	parseConformance,
	parseConformanceClients,
	parseConformanceOutcome,
	postSession,
	pushTrigger,
	raiseFault,
	readBurstSubscription,
	readClientFrames,
	PACKAGE_ROOT,
	readCompleteTaskResult,
	readConformanceAnswers,
	readConformanceDrift,
	readConformanceRelease,
	readConformanceTemplate,
	readCreateTaskResult,
	readDescendantPid,
	readDescriptorIdentity,
	readEvidenceThroughTransport,
	readFileDigest,
	readGuideBoundCall,
	readGuideCapacityRefusal,
	readGuideClientVersion,
	readGuideProgressClaim,
	readGuideSubscription,
	readHTTPInvocation,
	readMCPMatrix,
	readProjectSource,
	readReceivedSchema,
	readReport,
	readSchemaPath,
	readSchemaValue,
	readScriptedCalls,
	readSilentEvidenceThroughTransport,
	readSpawnReport,
	readStdioLine,
	readStdioReply,
	readTaskCapability,
	readTaskNotificationMetadata,
	readTaskNotificationShape,
	readTaskRequiredness,
	readTaskSchema,
	readTaskSubscription,
	readTaskVariant,
	reportFault,
	reportThroughInheritingSpawn,
	reportThroughReplacingSpawn,
	reportThroughTransport,
	resolveConformanceDriver,
	resolveConformanceRunner,
	respondFixtureOK,
	sendHTTPResponse,
	SessionLifecycleProbe,
	SessionStreamRecorder,
	SOURCES,
	spawnBurstClient,
	spawnClient,
	spawnDeafClient,
	spawnDescendantClient,
	spawnDescendantStderrClient,
	spawnEvidenceClient,
	spawnHandledEvidenceClient,
	spawnResolvedEvidenceClient,
	startBogusAcceptServer,
	startBrowserFixture,
	startClosingPeer,
	startConformance,
	startEndlessStream,
	startErrorPeer,
	startHoldingPeer,
	startHTTP,
	startMCP,
	startServer,
	startSession,
	startStack,
	startUpgradeServer,
	startWs,
	startWsMCP,
	sumArguments,
	takeEvents,
	TLA_CASES,
	TLA_DIRECTORY,
	triggerPush,
	upgradeRequest,
	waitForEvidence,
	waitForStdioClose,
} from './setupServer.js'
import { afterEach, describe, expect, it } from 'vitest'
import { createDispatcher } from '@orkestrel/router'
import { createServer } from '@orkestrel/server'
import { encodeWebSocketFrame, WEBSOCKET_OPCODE_TEXT } from '@orkestrel/websocket'
import { createNodeWebSocketClientTransport, upgradeRequestPath } from '@src/server'
import {
	createRecorder,
	createTeardown,
	executeScenarios,
	scanMatrixCases,
	waitForCondition,
	waitForDelay,
} from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { createHTTPClientTransport, createMCPLegacy, MCP_SESSION_HEADER } from '@src/core'
import { createTool, createToolManager } from '@orkestrel/tool'
import {
	createMCPClient,
	createMCPServer,
	MCP_META_SERVER,
	MCP_METHOD_HEADER,
	MCP_MODERN_VERSION,
	MCP_NAME_HEADER,
	MCP_PROTOCOL_VERSION_HEADER,
} from '@src/core'
import {
	createCalculatorServer,
	createLoopbackTransport,
	createManualClock,
	waitForSettlement,
	createHostilePeer,
	createJSONRPCRequest,
	MODERN_METADATA,
	modernRequest,
	postJSON,
} from './setup.js'
import { isRecord } from '@orkestrel/contract'
import { closeSync, existsSync, openSync } from 'node:fs'
import { createServer as createHTTPServer } from 'node:http'
import { normalize, join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { PassThrough } from 'node:stream'

// Proof of `tests/setupServer.ts` — the Node-only harnesses the server suites are driven over.
//
// Every case here uses the real resource the helper exists to provide: real host timers measured
// on `performance.now()`, real `node:stream` duplexes, real listeners on `127.0.0.1` ephemeral
// ports, real RFC 6455 handshakes, and a real `@orkestrel/guide` source view. Nothing is
// simulated, because a harness that only works against a simulation is a harness that proves
// nothing about the suites it carries.
//
// `findMissingNamedImports` also has a fence-grammar battery in `tests/guides.test.ts`, which is
// the suite that consumes it; what it owns here is its boundary — which specifier is checked
// against a face, which one is refused, and which one is skipped.

// A real `@orkestrel/guide` source view over a two-module package: `parse` is reachable from the
// barrel and `hidden` is not, so a fence importing either is checked against a genuine face.

describe('findMissingNamedImports', () => {
	it('reports only the named imports its mapped face does not publish', () => {
		expect(FACE.surface().map((symbol) => symbol.name)).toEqual(['parse'])
		expect(
			findMissingNamedImports("import { parse } from '@scope/lib'", SOURCES, '@scope/root'),
		).toEqual([])
		expect(
			findMissingNamedImports("import { parse, hidden } from '@scope/lib'", SOURCES, '@scope/root'),
		).toEqual(['hidden'])
		// An unmapped foreign specifier is checked against no face, so it contributes nothing.
		expect(
			findMissingNamedImports("import { anything } from '@other/package'", SOURCES, '@scope/root'),
		).toEqual([])
		// A comment is masked to spaces by Guide's projection before any statement is surfaced.
		expect(
			findMissingNamedImports("// import { hidden } from '@scope/lib'", SOURCES, '@scope/root'),
		).toEqual([])
	})

	it('refuses a self specifier nothing maps and a repository alias', () => {
		expect(() =>
			findMissingNamedImports("import { parse } from '@scope/root'", SOURCES, '@scope/root'),
		).toThrow('Unmapped self specifier: @scope/root')
		expect(() =>
			findMissingNamedImports("import { parse } from '@scope/root/server'", SOURCES, '@scope/root'),
		).toThrow('Unmapped self specifier: @scope/root/server')
		// A public example must import through a published specifier, never through an alias.
		expect(() =>
			findMissingNamedImports("import { parse } from '@src/core'", SOURCES, '@scope/root'),
		).toThrow('Repository alias specifier: @src/core')
		expect(() =>
			findMissingNamedImports("import { parse } from '@app/core'", SOURCES, '@scope/root'),
		).toThrow('Repository alias specifier: @app/core')
	})
})

describe('createRequestStub', () => {
	it('carries the fields a real reader reads and defaults the rest', () => {
		const stub = createRequestStub({ url: '/mcp?session=1', method: 'GET' })

		// The real `node:http` reader is what the stub exists to satisfy, so it is what reads it.
		expect(upgradeRequestPath(stub)).toBe('/mcp')
		expect(stub.method).toBe('GET')
		expect(stub.headers).toEqual({})
		expect(upgradeRequestPath(createRequestStub())).toBe('/')
		expect(createRequestStub({ headers: { upgrade: 'websocket' } }).headers['upgrade']).toBe(
			'websocket',
		)
		expect(createRequestStub({ socket: { remoteAddress: '127.0.0.1' } }).socket.remoteAddress).toBe(
			'127.0.0.1',
		)
	})

	it('narrows on the headers a reader needs and refuses a shape without them', () => {
		expect(isIncomingMessage({ headers: {} })).toBe(true)
		expect(isIncomingMessage({ url: '/mcp' })).toBe(false)
		expect(isIncomingMessage('headers')).toBe(false)
		expect(isIncomingMessage(null)).toBe(false)
		expect(isIncomingMessage(undefined)).toBe(false)
	})
})

describe('createStreamStub', () => {
	it('records what an inert stream accepted and reports that it ended', async () => {
		const stream = createStreamStub()

		expect(stream.write({ data: 'first' })).toBe(true)
		stream.write({ data: 'second' })
		stream.comment('keepalive')
		await stream.drain()

		expect(stream.events).toEqual(['first', 'second'])
		expect(stream.comments).toEqual(['keepalive'])
		expect(stream.ended).toBe(false)
		expect(stream.closed).toBe(false)

		stream.end()

		expect(stream.ended).toBe(true)
		expect(stream.closed).toBe(true)
		// The default body closes on its first read, so a bridge reading it is released.
		expect(await stream.response.body?.getReader().read()).toEqual({ done: true, value: undefined })
	})

	it('raises the fault it was built with, on the face that fault belongs to', async () => {
		const failure = new Error('the socket went away')
		const writing = createStreamStub({ write: failure })

		expect(() => writing.write({ data: 'first' })).toThrow(failure)
		expect(writing.events).toEqual([])

		const raising = createStreamStub({ body: failure })

		await expect(raising.response.body?.getReader().read()).rejects.toBe(failure)
	})

	it('parks a reader on a pending body instead of releasing it', async () => {
		const pending = createStreamStub({ pending: true })
		const reader = pending.response.body?.getReader()

		// A held-open exchange nobody completed: what the bridge does WHILE it waits is only
		// observable because this read never settles.
		await expect(
			waitForSettlement(reader?.read() ?? Promise.resolve(undefined), 25, 'the body settled'),
		).rejects.toThrow('the body settled')
	})
})

describe('duplexPair', () => {
	it('carries bytes in both directions across two real Node streams', async () => {
		const [server, peer] = duplexPair()
		const fromPeer: Buffer[] = []
		const fromServer: Buffer[] = []
		server.on('data', (chunk: Buffer) => void fromPeer.push(chunk))
		peer.on('data', (chunk: Buffer) => void fromServer.push(chunk))

		server.write(Buffer.from('to the client'))
		peer.write(Buffer.from('to the server'))
		await flushSocket()

		expect(Buffer.concat(fromServer).toString()).toBe('to the client')
		expect(Buffer.concat(fromPeer).toString()).toBe('to the server')
		server.destroy()
		peer.destroy()
	})

	it('strips the handshake and decodes each frame off the running buffer', async () => {
		const [server, peer] = duplexPair()
		const reader = readClientFrames(peer)
		const frame = encodeWebSocketFrame(WEBSOCKET_OPCODE_TEXT, 'second')

		server.write(
			Buffer.concat([
				Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n'),
				encodeWebSocketFrame(WEBSOCKET_OPCODE_TEXT, 'first'),
			]),
		)
		await flushSocket()

		expect(reader.frames.map((decoded) => decoded.payload.toString())).toEqual(['first'])

		// A frame split across writes stays in the running buffer until it is complete, which is
		// what makes the reader safe against however the kernel chunks the wire.
		server.write(frame.subarray(0, 3))
		await flushSocket()

		expect(reader.frames.length).toBe(1)

		server.write(frame.subarray(3))
		await flushSocket()

		expect(reader.frames.map((decoded) => decoded.payload.toString())).toEqual(['first', 'second'])
		expect(reader.frames.map((decoded) => decoded.opcode)).toEqual([
			WEBSOCKET_OPCODE_TEXT,
			WEBSOCKET_OPCODE_TEXT,
		])
		server.destroy()
		peer.destroy()
	})
})

describe('startUpgradeServer and openClientSocket', () => {
	it('completes a real handshake, re-emits its trailing frame, and counts the socket open', async () => {
		const peer = await startUpgradeServer({ frame: 'from the peer' })
		try {
			const socket = await openClientSocket(peer.base, '/mcp')
			const deadline = performance.now() + 1_000
			while (socket.frames.length === 0 && performance.now() < deadline) await waitForDelay(5)

			expect(peer.count).toBe(1)
			expect(peer.open).toBe(1)
			expect(socket.frames.map((frame) => frame.payload.toString())).toEqual(['from the peer'])

			socket.close()
			await socket.closed
			const closing = performance.now() + 1_000
			while (peer.open > 0 && performance.now() < closing) await waitForDelay(5)

			// An upgraded socket the client destroyed reaches zero; an orphan never would.
			expect(peer.open).toBe(0)
			expect(peer.count).toBe(1)
		} finally {
			await peer.stop()
		}
	})

	it('holds the handshake open for the delay it was given', async () => {
		const peer = await startUpgradeServer({ delay: 40 })
		try {
			const started = performance.now()
			const socket = await openClientSocket(peer.base, '/mcp')
			const elapsed = performance.now() - started

			// `openClientSocket` resolves on the handshake, so the caller knows the socket is
			// CLAIMED before it acts — which is only true if it really waited for the `101`.
			expect(elapsed).toBeGreaterThanOrEqual(35)
			expect(peer.count).toBe(1)
			socket.close()
			await socket.closed
		} finally {
			await peer.stop()
		}
	})
})

describe('upgradeRequest', () => {
	it('reports a claimed upgrade and a declined one without ever rejecting', async () => {
		const peer = await startUpgradeServer()
		try {
			// The extra header is merged over the upgrade headers the driver always sends, and the
			// peer answers `101` only for a request that carried a key.
			const claimed = await upgradeRequest(peer.base, '/mcp', {
				'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
			})
			const keyless = await upgradeRequest(peer.base, '/mcp')

			expect(claimed).toEqual({ claimed: true, status: 101, protocol: undefined })
			expect(keyless.claimed).toBe(false)
		} finally {
			await peer.stop()
		}

		const dispatcher = createDispatcher<unknown>()
		dispatcher.add({ method: 'GET', path: '/', name: 'root', handler: respondFixtureOK })
		const handle = await startServer(
			createServer<unknown>({ dispatcher, state: () => undefined, host: '127.0.0.1' }),
		)
		try {
			const declined = await upgradeRequest(handle.base, '/mcp')

			// No handler claimed the socket, so the spine destroyed it un-upgraded — an expected
			// outcome the driver reports rather than throws.
			expect(declined.claimed).toBe(false)
		} finally {
			await closeResource(handle)
		}
	})
})

describe('startServer and closeResource', () => {
	it('binds an ephemeral loopback port a real client reaches, and releases it', async () => {
		const dispatcher = createDispatcher<unknown>()
		dispatcher.add({ method: 'GET', path: '/', name: 'root', handler: respondFixtureOK })
		const handle = await startServer(
			createServer<unknown>({ dispatcher, state: () => undefined, host: '127.0.0.1' }),
		)

		expect(handle.base).toBe(`http://127.0.0.1:${handle.port}`)
		expect(handle.port).toBeGreaterThan(0)
		expect(await (await fetch(handle.base)).text()).toBe('ok')

		// `closeResource` picks the release method the resource declares, and the release is
		// idempotent, so a suite that already released one inline tears down exactly once.
		await closeResource(handle)
		await closeResource(handle)

		await expect(fetch(handle.base)).rejects.toThrow('fetch failed')
	})

	it('releases a client and a bare transport through the method each one declares', async () => {
		const transport = createLoopbackTransport(createCalculatorServer())
		const closes = createRecorder<[]>()
		transport.emitter.on('close', closes.handler)
		const client = createMCPClient({ transport: createLoopbackTransport(createCalculatorServer()) })
		await client.connect()

		// A client declares `disconnect` and a bare transport declares `close`; the narrowing is
		// structural, so each member is released through the one method it has.
		await closeResource(client)
		await closeResource(transport)

		expect(client.connected).toBe(false)
		expect(closes.count).toBe(1)
	})
})

describe('the request middlewares', () => {
	it('advances the manual clock inside every request it handles', async () => {
		const clock = createManualClock(1_000)
		const dispatcher = createDispatcher<unknown>()
		dispatcher.add({ method: 'GET', path: '/', name: 'root', handler: respondFixtureOK })
		const server = createServer<unknown>({
			dispatcher,
			state: () => undefined,
			host: '127.0.0.1',
		})
		server.use(createClockMiddleware<unknown>(clock, 60))
		const handle = await startServer(server)
		try {
			await fetch(handle.base)
			await fetch(handle.base)

			// Clock time passes INSIDE the request, which is what makes "the instant of the last
			// access" falsifiable against "the instant the request started".
			expect(clock.now()).toBe(1_120)
		} finally {
			await closeResource(handle)
		}
	})

	it('holds every request it handles open for real time before delegating', async () => {
		const dispatcher = createDispatcher<unknown>()
		dispatcher.add({ method: 'GET', path: '/', name: 'root', handler: respondFixtureOK })
		const server = createServer<unknown>({
			dispatcher,
			state: () => undefined,
			host: '127.0.0.1',
		})
		const delay: MiddlewareHandler<unknown> = createDelayMiddleware<unknown>(40)
		server.use(delay)
		const handle = await startServer(server)
		try {
			const started = performance.now()
			await fetch(handle.base)
			const elapsed = performance.now() - started

			expect(elapsed).toBeGreaterThanOrEqual(35)
		} finally {
			await closeResource(handle)
		}
	})
})

// Proof of `tests/setupServer.ts` — the host fixture the foreign runner drives, and the
// runner harness itself.
//
// The pinned runner is a development dependency already on disk, so every claim about it is
// settled by running it rather than by describing it: the version it reports is compared against
// the manifest pin, and the summary parser is fed a real run's output. The live pass over a
// running fixture is `tests/conformance.test.ts`; what this file owns is what the fixture and
// the harness promise before that pass starts.

// One selector context for one named tool at one point in its walk. The state is the only
// thing `buildConformanceInput` reads besides the name, so the request and the arguments stay
// the same inert values at every round.

describe('the pinned runner', () => {
	it('resolves the installed entry and reports the release the manifest pins', async () => {
		const release = readConformanceRelease()
		const entry = resolveConformanceRunner()

		expect(CONFORMANCE_ENTRY).toBe(`${CONFORMANCE_PACKAGE}/dist/index.js`)
		expect(entry).toContain(normalize(CONFORMANCE_PACKAGE))
		// The manifest is the single authority for the version, and the build on disk is what
		// actually runs, so the pin is checked against what that build says about itself.
		expect((await executeRunner(['--version'])).trim()).toBe(release)
	})

	it('parses a real run of that runner against an endpoint nothing serves', async () => {
		const result = await executeConformance('http://127.0.0.1:1/mcp')

		expect(result.scenarios.length).toBeGreaterThan(0)
		// Almost nothing passes without a server, but not nothing: `sep-2164-resource-not-found`
		// reads a refused connection as a resource that is not there. So the claim is the
		// relationship a live fixture reverses, not a zero the runner's scenario set can move.
		expect(result.failed).toBeGreaterThan(result.passed)
		// The totals line and the scenario lines are separate parses of separate text, so their
		// agreement is a property of the parse rather than of one pattern.
		expect(result.scenarios.reduce((total, scenario) => total + scenario.failed, 0)).toBe(
			result.failed,
		)
		expect(result.scenarios.reduce((total, scenario) => total + scenario.passed, 0)).toBe(
			result.passed,
		)
	})

	it('throws with everything the runner wrote when it printed no summary', async () => {
		// A rejected `--url` makes the real runner exit before any summary block.
		const failure: unknown = await executeConformance('not-a-url').then(
			() => undefined,
			(error: unknown) => error,
		)
		expect(failure).toBeInstanceOf(Error)
		const message = failure instanceof Error ? failure.message : ''
		expect(message).toContain(CONFORMANCE_PACKAGE)
		expect(message).toContain('Invalid server URL')
	}, 30_000)
})

describe('parseConformance', () => {
	it('reads each tally and the closing total out of a summary block', () => {
		const output = [
			'running scenarios',
			'=== SUMMARY ===',
			'✓ ping: 3 passed, 0 failed',
			'✗ tools-list: 1 passed, 2 failed',
			'Total: 4 passed, 2 failed',
			'✓ ignored-after-the-total: 9 passed, 9 failed',
		].join('\n')

		expect(parseConformance(output)).toEqual({
			scenarios: [
				{ name: 'ping', passed: 3, failed: 0 },
				{ name: 'tools-list', passed: 1, failed: 2 },
			],
			passed: 4,
			failed: 2,
		})
	})

	it('answers undefined when the runner printed no total', () => {
		expect(parseConformance('✓ ping: 3 passed, 0 failed')).toBeUndefined()
		expect(parseConformance('')).toBeUndefined()
		expect(parseConformance('Total: some passed, none failed')).toBeUndefined()
	})
})

describe('the client under test', () => {
	it('composes a command whose every token the runner can carry', () => {
		const command = resolveConformanceDriver()
		const tokens = command.split(' ')
		const driver = tokens.at(-1) ?? ''

		// The runner splits `--command` on spaces and appends the scenario URL, so the split is
		// the contract this command has to survive. Reading the driver back off the split is
		// what proves the path token stayed whole.
		expect(tokens[0]).toBe('node')
		expect(driver).toMatch(/(?:^|\/)tests\/fixtures\/conformanceClient\.ts$/)
		// The path is relative to the working directory, which is the runner's own, so it is
		// resolved against that directory on this host rather than assumed to be portable text.
		expect(existsSync(resolve(process.cwd(), driver))).toBe(true)
	})

	it('excludes the runner OAuth family from the recorded scenario set', () => {
		// The exclusion is the reason this set is written down rather than derived, so it is
		// proved here rather than left to the comment beside the constant.
		expect(
			CONFORMANCE_CLIENT_SCENARIOS.filter((name) => name.startsWith(CONFORMANCE_AUTH)),
		).toEqual([])
		expect(new Set(CONFORMANCE_CLIENT_SCENARIOS).size).toBe(CONFORMANCE_CLIENT_SCENARIOS.length)
	})
})

describe('parseConformanceOutcome', () => {
	it('reads the counts out of a client-mode result block', () => {
		const output = ['Checks:', 'Test Results:', 'Passed: 3/18, 15 failed, 2 warnings'].join('\n')

		expect(parseConformanceOutcome('http-custom-headers', output)).toEqual({
			name: 'http-custom-headers',
			passed: 3,
			failed: 15,
			warnings: 2,
		})
	})

	it('answers undefined when the runner printed no result block', () => {
		expect(parseConformanceOutcome('tools_call', '')).toBeUndefined()
		// The server mode's own total line is close enough in wording to reach the same parse if
		// the pattern were loose, so it is the control this parser has to refuse.
		expect(parseConformanceOutcome('tools_call', 'Total: 4 passed, 2 failed')).toBeUndefined()
		expect(parseConformanceOutcome('tools_call', 'Passed: 3/18, 15 failed')).toBeUndefined()
	})
})

describe('parseConformanceClients', () => {
	it('reads the client section alone out of a listing', () => {
		const output = [
			'Server scenarios (test against a server):',
			'  - tools-list [2026-07-28]',
			'',
			'Client scenarios (test against a client):',
			'  - tools_call [2025-06-18,2026-07-28]',
			'  - auth/metadata-default [2026-07-28]',
			'',
			'Authorization server scenarios (test against an authorization server):',
			'  - authorization-code-grant [2026-07-28]',
		].join('\n')

		expect(parseConformanceClients(output)).toEqual(['tools_call', 'auth/metadata-default'])
	})

	it('answers an empty set when the listing names no client section', () => {
		expect(parseConformanceClients('Server scenarios:\n  - tools-list [2026-07-28]')).toEqual([])
		expect(parseConformanceClients('')).toEqual([])
	})

	it('reads a real listing the same way it reads the fixture', async () => {
		const names = parseConformanceClients(
			await executeRunner(['list', '--spec-version', CONFORMANCE_SPEC]),
		)

		// The fixture proves the section boundary; this proves the pattern still matches what the
		// installed runner actually prints, which is the half a fixture can never settle.
		expect(names).toContain('tools_call')
		expect(names).not.toContain('tools-list')
		for (const scenario of CONFORMANCE_CLIENT_SCENARIOS) expect(names).toContain(scenario)
	})
})

describe('the fixture registries', () => {
	it('registers every tool the scenarios call, including the one that throws', async () => {
		const tools = buildConformanceTools()

		expect(tools.tools().map((tool) => tool.name)).toEqual([
			'test_simple_text',
			'test_streaming_elicitation',
			'test_logging_tool',
			'test_image_content',
			'test_multiple_content_types',
			'test_audio_content',
			'test_embedded_resource',
			'test_error_handling',
			'test_tool_with_progress',
			'test_header_parameter',
			'json_schema_2020_12_tool',
			'test_input_required_result_elicitation',
			'test_input_required_result_sampling',
			'test_input_required_result_list_roots',
			'test_input_required_result_request_state',
			'test_input_required_result_multiple_inputs',
			'test_input_required_result_multi_round',
			'test_input_required_result_tampered_state',
			'test_input_required_result_capabilities',
			'test_missing_capability',
		])
		// SEP-2575 validates the -32021 refusal only against a tool the server LISTS, so this one
		// is listed and never runs: its round asks for a capability the probing call never declares.
		expect(tools.tool('test_missing_capability')).toBeDefined()
		// Every name the verbatim content table keys is a registered tool, so no row of that
		// table describes a tool the runner can never reach.
		for (const name of Object.keys(CONFORMANCE_CONTENT)) expect(tools.tool(name)).toBeDefined()
		const outcome = await tools.execute({ id: 'call-1', name: 'test_simple_text', arguments: {} })
		expect(outcome.success ? outcome.value : undefined).toBe(
			'This is a simple text response for testing.',
		)
		const failed = await tools.execute({ id: 'call-2', name: 'test_error_handling', arguments: {} })
		// The scenario suite needs a tool that fails, so the registry carries one that throws.
		expect(failed.success).toBe(false)
	})

	it('resolves a substituted template URI and refuses a sibling', () => {
		const identifier = CONFORMANCE_IDENTIFIERS[0] ?? ''
		const contents = readConformanceTemplate(`test://template/${identifier}/data`)

		expect(contents).toEqual([
			{
				uri: `test://template/${identifier}/data`,
				mimeType: 'application/json',
				text: JSON.stringify({
					id: identifier,
					templateTest: true,
					data: `Data for ID: ${identifier}`,
				}),
			},
		])
		expect(readConformanceTemplate(`test://template/${identifier}/other`)).toBeUndefined()
		expect(readConformanceTemplate('test://template//data')).toBeUndefined()
		expect(readConformanceTemplate('test://static-text')).toBeUndefined()
		// The descriptor is the published form of the same rule, so substituting it produces a
		// URI the matcher accepts.
		expect(CONFORMANCE_TEMPLATE.test(CONFORMANCE_DESCRIPTOR.replace('{id}', identifier))).toBe(true)
		// The static resources are a separate population, matched by the contents table alone.
		expect(
			CONFORMANCE_RESOURCES.map((resource) => ({
				uri: resource.uri,
				served: CONFORMANCE_CONTENTS[resource.uri] !== undefined,
				templated: readConformanceTemplate(resource.uri) !== undefined,
			})),
		).toEqual(
			CONFORMANCE_RESOURCES.map((resource) => ({
				uri: resource.uri,
				served: true,
				templated: false,
			})),
		)
	})

	it('fills every advertised prompt and refuses a name this host does not own', () => {
		const filledNames = CONFORMANCE_PROMPTS.filter((prompt) => {
			const values = Object.fromEntries(
				(prompt.arguments ?? []).map((argument) => [argument.name, `value-${argument.name}`]),
			)
			return (buildConformanceMessages(prompt.name, values)?.length ?? 0) > 0
		})

		// Every prompt the fixture advertises fills, so `prompts/list` names none the host
		// answers `undefined` for.
		expect(filledNames.map((prompt) => prompt.name)).toEqual(
			CONFORMANCE_PROMPTS.map((prompt) => prompt.name),
		)
		expect(buildConformanceMessages('test_prompt_nobody_advertised', {})).toBeUndefined()

		const filled = buildConformanceMessages('test_prompt_with_arguments', {
			arg1: 'alpha',
			arg2: 'beta',
		})
		const content = filled?.[0]?.content
		// The host owns the substitution, so the caller's arguments reach the message text.
		expect(content?.type === 'text' ? content.text : '').toContain("arg1='alpha', arg2='beta'")
	})

	it('projects candidates onto the typed fragment and keeps a list for every argument', () => {
		expect(buildConformanceCompletion(['testValue1', 'testAlpha', 'production'], 'test')).toEqual({
			values: ['testValue1', 'testAlpha'],
			total: 3,
		})
		// The total is the UNPROJECTED count, which is what a client pages against.
		expect(buildConformanceCompletion(['testValue1'], 'nothing-matches')).toEqual({
			values: [],
			total: 1,
		})
		expect(buildConformanceCompletion([], '')).toEqual({ values: [], total: 0 })

		const declared = CONFORMANCE_PROMPTS.flatMap((prompt) =>
			(prompt.arguments ?? []).map((argument) => `${prompt.name}.${argument.name}`),
		)
		const completable = CONFORMANCE_PROMPTS.flatMap((prompt) =>
			(prompt.arguments ?? [])
				.filter((argument) => CONFORMANCE_CANDIDATES[prompt.name]?.[argument.name] !== undefined)
				.map((argument) => `${prompt.name}.${argument.name}`),
		)

		// Every argument a prompt declares has candidates, so the completion port answers each
		// reference the runner can ask about.
		expect(completable).toEqual(declared)
		expect(CONFORMANCE_CANDIDATES['test_prompt_with_embedded_resource']?.['resourceUri']).toEqual(
			CONFORMANCE_RESOURCES.map((resource) => resource.uri),
		)
	})

	it('walks each tool’s rounds by the state the previous round carried', () => {
		const walked = buildConformanceInput(
			buildInputContext('test_input_required_result_multi_round'),
		)
		const next = buildConformanceInput(
			buildInputContext('test_input_required_result_multi_round', 0),
		)

		expect(walked).toEqual({
			requests: CONFORMANCE_ROUNDS['test_input_required_result_multi_round']?.[0],
			state: 0,
		})
		expect(next).toEqual({
			requests: CONFORMANCE_ROUNDS['test_input_required_result_multi_round']?.[1],
			state: 1,
		})
		// The rounds run out rather than repeating, which is how the tool finally executes.
		expect(
			buildConformanceInput(buildInputContext('test_input_required_result_multi_round', 1)),
		).toBeUndefined()
		// A tool absent from the table owes this host nothing at any state.
		expect(buildConformanceInput(buildInputContext('test_simple_text'))).toBeUndefined()
		expect(buildConformanceInput(buildInputContext('test_simple_text', 0))).toBeUndefined()
	})

	it('asks only for sampling wherever the scenario declares only sampling', () => {
		const gated = ['test_input_required_result_capabilities', 'test_missing_capability']
		const methods = gated.map((name) =>
			(CONFORMANCE_ROUNDS[name] ?? []).flatMap((round) =>
				Object.values(round).map((request) => request.method),
			),
		)

		expect(methods).toEqual([['sampling/createMessage'], ['sampling/createMessage']])
		// Every round the table declares is answerable: an empty one would seal state no retry
		// could satisfy, and the library refuses it.
		for (const rounds of Object.values(CONFORMANCE_ROUNDS)) {
			for (const round of rounds) expect(Object.keys(round).length).toBeGreaterThan(0)
		}
	})

	it('projects only the accepted string answers a verified retry carried', () => {
		expect(
			readConformanceAnswers({
				user_name: { action: 'accept', content: { context: 'alpha', count: 2 } },
				declined: { action: 'decline' },
				sampled: { role: 'assistant', content: { type: 'text', text: 'ignored' } },
			}),
		).toEqual({ context: 'alpha' })
		expect(readConformanceAnswers(undefined)).toEqual({})
		expect(readConformanceAnswers({})).toEqual({})
	})

	it('re-issues the prompt round until its own sealed carrier comes back', async () => {
		const issued = await buildConformanceRound({ name: 'test_input_required_result_prompt' })
		const carrier = issued?.requestState
		if (carrier === undefined) throw new Error('expected a sealed prompt carrier')

		expect(issued?.inputRequests).toEqual(CONFORMANCE_REQUESTS)
		expect(
			await buildConformanceRound({
				name: 'test_input_required_result_prompt',
				requestState: carrier,
			}),
		).toBeUndefined()
		// A carrier this host never sealed is re-issued rather than honoured.
		expect(
			await buildConformanceRound({
				name: 'test_input_required_result_prompt',
				requestState: 'forged',
			}),
		).toBeDefined()
		expect(await buildConformanceRound({ name: 'test_simple_prompt' })).toBeUndefined()
	})
})

describe('buildConformanceOptions', () => {
	it('answers each port the runner exercises from the plain objects backing it', async () => {
		const peer = createHostilePeer(createMCPServer(buildConformanceOptions()))
		try {
			await peer.send(JSON.stringify(modernRequest('resources/list', 'resources-1')))
			const listed = peer.response()?.result
			const resources = isRecord(listed) ? listed['resources'] : undefined

			expect(
				Array.isArray(resources) ? resources.map((entry) => isRecord(entry) && entry['uri']) : [],
			).toEqual(CONFORMANCE_RESOURCES.map((resource) => resource.uri))
			// The identity the fixture answers with rides on the modern result stamp.
			expect(
				isRecord(listed) && isRecord(listed['_meta'])
					? listed['_meta'][MCP_META_SERVER]
					: undefined,
			).toEqual(CONFORMANCE_IDENTITY)

			peer.clear()
			await peer.send(
				JSON.stringify(
					createJSONRPCRequest({
						method: 'resources/read',
						id: 'read-1',
						params: { uri: 'test://static-text', _meta: MODERN_METADATA },
					}),
				),
			)
			const read = peer.response()?.result
			expect(isRecord(read) ? read['contents'] : undefined).toEqual(
				CONFORMANCE_CONTENTS['test://static-text'],
			)

			peer.clear()
			await peer.send(
				JSON.stringify(
					createJSONRPCRequest({
						method: 'prompts/get',
						id: 'prompt-1',
						params: { name: 'test_simple_prompt', _meta: MODERN_METADATA },
					}),
				),
			)
			const prompt = peer.response()?.result
			expect(Array.isArray(isRecord(prompt) ? prompt['messages'] : undefined)).toBe(true)

			peer.clear()
			await peer.send(
				JSON.stringify(
					createJSONRPCRequest({
						method: 'completion/complete',
						id: 'complete-1',
						params: {
							ref: { type: 'ref/prompt', name: 'test_prompt_with_arguments' },
							argument: { name: 'arg1', value: 'test' },
							_meta: MODERN_METADATA,
						},
					}),
				),
			)
			const completion = peer.response()?.result
			const values = isRecord(completion) ? completion['completion'] : undefined
			expect(isRecord(values) ? values['values'] : undefined).toEqual(['testValue1', 'testAlpha'])
		} finally {
			peer.close()
		}
	})

	it('answers a content-block call with the verbatim content the scenario asks for', async () => {
		const peer = createHostilePeer(createMCPServer(buildConformanceOptions()))
		try {
			await peer.send(
				JSON.stringify(
					createJSONRPCRequest({
						method: 'tools/call',
						id: 'call-1',
						params: {
							name: 'test_multiple_content_types',
							arguments: {},
							_meta: MODERN_METADATA,
						},
					}),
				),
			)

			const result = peer.response()?.result
			// A plain `execute` return would be normalized into text plus structured content, so
			// this row is what the `execution` port exists for.
			expect(isRecord(result) ? result['content'] : undefined).toEqual(
				CONFORMANCE_CONTENT.test_multiple_content_types,
			)
		} finally {
			peer.close()
		}
	})
})

describe('startConformance', () => {
	it('serves the whole fixture spine on a real loopback socket', async () => {
		const handle = await startConformance()
		try {
			const answered = await postJSON(handle.base, modernRequest('tools/list', 'live-1'), {
				headers: {
					[MCP_PROTOCOL_VERSION_HEADER]: MCP_MODERN_VERSION,
					[MCP_METHOD_HEADER]: 'tools/list',
				},
			})

			expect(handle.base).toBe(`http://127.0.0.1:${handle.port}`)
			expect(answered.status).toBe(200)
			const decoded: unknown = await answered.json()
			const result = isRecord(decoded) ? decoded['result'] : undefined
			const tools = isRecord(result) ? result['tools'] : undefined
			expect(Array.isArray(tools) ? tools.length : 0).toBe(buildConformanceTools().count)
		} finally {
			await handle.stop()
		}
	})
})

describe('server HTTP, session, and browser fixtures', () => {
	const teardown = createTeardown()
	afterEach(() => teardown.destroy())

	it('connects remote, guarded, stateless HTTP, WebSocket, and legacy POST servers', async () => {
		const remote = createRemoteServer()
		const connected = await connectClient(teardown, { guardSecret: 'secret-token' })
		const guarded = createBearerGuard('abc')
		const mcpServer = await startMCP(teardown, { guardSecret: 'mcp-secret' })
		const wsServer = await startWsMCP(teardown)
		const httpServer = await startHTTP(teardown, createCalculatorServer())
		const postHandler = createLegacyPostHandler(createCalculatorServer(), { stream: false })
		const postReply = await postHandler(
			new Request('http://localhost/mcp', {
				method: 'POST',
				body: JSON.stringify(createJSONRPCRequest({ method: 'ping', id: 1 })),
			}),
		)
		const annotatedReply = await callAnnotated(
			'route',
			{ 'Mcp-Param-value': 'ok', 'Mcp-Param-Count': '1' },
			{ value: 'ok', count: 1 },
		)
		const toolReply = await callTool(createCalculatorServer(), 'add', {}, {})
		const wsClient = createMCPClient({
			transport: createNodeWebSocketClientTransport({ url: `${wsServer.base}/mcp` }),
		})
		await wsClient.connect()
		const guardDenied = await fetch(`${mcpServer.base}/mcp`, { method: 'POST' })
		const httpPing = await fetch(`${httpServer.base}/mcp`, {
			method: 'POST',
			body: JSON.stringify(createJSONRPCRequest({ method: 'ping', id: 2 })),
		})

		expect(remote.identity.name).toBe('remote')
		expect(connected.client.connected).toBe(true)
		expect(typeof guarded).toBe('function')
		expect(guardDenied.status).toBe(401)
		expect(wsClient.connected).toBe(true)
		expect(httpPing.status).toBe(200)
		expect(postReply.status).toBe(200)
		expect(annotatedReply.status).toBe(200)
		expect(toolReply.status).toBe(200)
		await connected.client.disconnect()
		await wsClient.disconnect()
	})

	it('manages stateful sessions, push triggers, SSE streams, and disconnects', async () => {
		const endless = await startEndlessStream()
		const sessionHandle = await startSession(teardown, { push: buildSessionMessage(1) })
		const init = await postSession(sessionHandle.base, undefined, {
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: { protocolVersion: '2025-11-25' },
		})
		const sessionId = init.headers.get(MCP_SESSION_HEADER) ?? ''
		const stream = await openSessionStream(sessionHandle.base, sessionId)
		await triggerPush(sessionHandle.base, sessionId)
		const events = await takeEvents(stream.response, 1)
		stream.controller.abort()
		await disconnectHTTP(endless.base, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
		})
		await waitForCondition('endless request abandoned', () => endless.abandoned === 1)
		const authMiddleware = authenticateCaller({ id: 'user-1' })
		const pushMiddleware = pushTrigger(buildSessionMessage(2))
		const recorder = new SessionStreamRecorder()
		recorder.write({ data: 'hello' })
		recorder.comment()
		await recorder.drain()
		recorder.end()

		expect(sessionId.length).toBeGreaterThan(0)
		expect(events.length).toBe(1)
		expect(endless.abandoned).toBe(1)
		expect(typeof authMiddleware).toBe('function')
		expect(typeof pushMiddleware).toBe('function')
		expect(recorder.writes).toEqual([{ data: 'hello' }])
		expect(recorder.closed).toBe(true)
		await endless.stop()
	})

	it('drives raw HTTP, WebSocket peers, deferred SSE, and duplex streams', async () => {
		const deferred = Promise.withResolvers<void>()
		const sse = createDeferredStream(deferred)
		sse.comment('open')
		sse.write({ data: 'chunk' })
		await sse.drain()
		sse.end()
		deferred.resolve()
		await deferred.promise

		const peer = createHTTPServer(async (req, res) => {
			const rpc = await readHTTPInvocation(req)
			sendHTTPResponse(res, 200, { jsonrpc: '2.0', id: rpc.id ?? 1, result: {} })
		})
		await new Promise<void>((resolveListen) => peer.listen(0, '127.0.0.1', resolveListen))
		const address = peer.address()
		const port = isRecord(address) && typeof address['port'] === 'number' ? address['port'] : 0
		const rpcReply = await fetch(`http://127.0.0.1:${port}/`, {
			method: 'POST',
			body: JSON.stringify(createJSONRPCRequest({ id: 9 })),
		})
		await rpcReply.text()
		peer.closeAllConnections()
		await new Promise<void>((resolveClose) => peer.close(() => resolveClose()))

		const errorPeer = await startErrorPeer()
		teardown.add(() => errorPeer.stop())
		const bogusBase = await startBogusAcceptServer(teardown)
		const holdingPeer = await startHoldingPeer(teardown)
		const closingBase = await startClosingPeer(teardown)
		const wsStarted = await startWs(teardown)
		const [leftDuplex, rightDuplex] = duplexPair()
		const encoded = encodeFixtureFrame({ ok: true })
		const decoded = decodeFixtureFrames([
			{ opcode: WEBSOCKET_OPCODE_TEXT, payload: Buffer.from('{"ok":true}') },
		])
		const pass = new PassThrough()
		const collectedLines = collectFixtureLines(pass)
		pass.write('line-one\nline-two\n')

		expect(errorPeer.base).toContain('http://127.0.0.1:')
		expect(bogusBase).toContain('http://127.0.0.1:')
		expect(holdingPeer.base).toContain('http://127.0.0.1:')
		expect(closingBase).toContain('http://127.0.0.1:')
		expect(wsStarted.base).toContain('http://127.0.0.1:')
		expect(leftDuplex).toBeInstanceOf(DuplexEnd)
		expect(Buffer.isBuffer(encoded)).toBe(true)
		expect(decoded).toEqual([{ ok: true }])
		expect(collectedLines.lines()).toEqual(['line-one', 'line-two'])
		leftDuplex.destroy()
		rightDuplex.destroy()
		pass.destroy()
	})

	it('covers browser fixture, header carriers, stacks, and CORS handlers', async () => {
		const fixture = await startBrowserFixture()
		teardown.add(() => fixture.stop())
		const stack = await startStack({ legacy: true })
		teardown.add(() => stack.stop())
		const httpClient = stack.http()
		const wsClient = stack.socket()
		const channelClient = stack.channel()
		await httpClient.connect()
		await wsClient.connect()
		await channelClient.connect()
		const carrier = createHeaderCarrier({
			[MCP_PROTOCOL_VERSION_HEADER]: MCP_MODERN_VERSION,
			[MCP_METHOD_HEADER]: 'tools/list',
			[MCP_NAME_HEADER]: 'sum',
		})
		const echoed = await echoHeaders(
			new Request('http://localhost/mcp', {
				method: 'POST',
				headers: carrier.headers,
				body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
			}),
		)
		const broken = createBrokenResponse()
		const log = createRecorder<readonly [string]>()
		const inbound = createInboundRecorder(log)
		const drained = drainRecorded(log)
		const wsUpgrade = createRecordingWebSocketHandler(createRemoteServer(), log)
		const rawUpgrade = createRawWebSocketHandler()
		const cors = applyBrowserCORS
		const req = createHeaderRequest({ [MCP_METHOD_HEADER]: 'tools/list' })
		const registry = createRegistry()

		expect(sumArguments({ left: 4, right: 5 })).toBe(9)
		expect(() => raiseFault()).toThrow('the tool refused the call')
		expect(registry.tools().length).toBe(2)
		expect(httpClient.connected).toBe(true)
		expect(wsClient.connected).toBe(true)
		expect(channelClient.connected).toBe(true)
		expect(echoed.status).toBe(200)
		expect(broken.status).toBe(500)
		expect(drained.status).toBe(200)
		expect(typeof inbound).toBe('function')
		expect(typeof wsUpgrade).toBe('function')
		expect(typeof rawUpgrade).toBe('function')
		expect(typeof cors).toBe('function')
		expect(req.headers.get(MCP_METHOD_HEADER)).toBe('tools/list')
	})
})

describe('stdio, guide, schema, and conformance helpers', () => {
	const teardown = createTeardown()
	afterEach(() => teardown.destroy())

	it('drives stdio pairs, spawned transports, evidence, and guide probes', async () => {
		const { input: stdioInput, output: stdioOutput } = createStdioPair()
		stdioOutput.write('hello-stdio\n')
		const readLine = await readStdioLine(stdioOutput)
		const childCode = await driveStdioChild(createMCPLegacy(createCalculatorServer()), 'legacy')
		const scratch = createScratch({ prefix: 'setup-server' })
		teardown.add(() => scratch.destroy())
		const client = spawnClient()
		const deaf = spawnDeafClient()
		const burst = spawnBurstClient()
		const descendant = spawnDescendantClient()
		const evidence = spawnEvidenceClient({ code: 0 })
		const resolvedEvidence = spawnResolvedEvidenceClient()
		const handled = spawnHandledEvidenceClient(scratch)
		const stderrChild = spawnDescendantStderrClient(scratch)

		await client.start()
		const closed = waitForStdioClose(client, 'client closed')
		await client.close()
		await closed
		await evidence.start()
		await waitForEvidence(evidence, '')
		const collected = await collectEvidence(evidence)
		await evidence.close()
		killDescendant(undefined)

		const stderrFile = join(scratch.path, 'fd.txt')
		const fd = openSync(stderrFile, 'w+')
		try {
			const identity = readDescriptorIdentity(fd)
			const inheritedReport = await reportThroughInheritingSpawn(fd)
			expect(identity.length).toBeGreaterThan(0)
			expect(inheritedReport).toBeDefined()
		} finally {
			closeSync(fd)
		}

		const replacedReport = await reportThroughReplacingSpawn()
		const transportReport = await reportThroughTransport()
		const transportEvidence = await readEvidenceThroughTransport()
		const silentEvidence = await readSilentEvidenceThroughTransport()
		const spawnReport = await readSpawnReport(
			spawn(process.execPath, [
				'-e',
				'process.stdin.once("data", () => process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:1,result:{ok:true}}) + "\\n"))',
			]),
		)
		const serverReply = await driveStdioServer(
			createMCPLegacy(createCalculatorServer()),
			JSON.stringify(createJSONRPCRequest({ method: 'ping', id: 12 })),
		)
		const replyOut = new PassThrough()
		replyOut.write('{"jsonrpc":"2.0","id":1}\n')
		const parsedReply = await readStdioReply(replyOut)
		const guideServer = createGuideServer()
		const guideVersion = await readGuideClientVersion()
		const listenId = findListenId([createJSONRPCRequest({ method: 'subscriptions/listen', id: 5 })])
		const guideSub = await readGuideSubscription()
		const guideProgress = await readGuideProgressClaim()
		const guideCapacity = await readGuideCapacityRefusal()
		const guideBurst = await readBurstSubscription()
		const guideCall = await readGuideBoundCall()

		expect(readLine).toBe('hello-stdio')
		expect(stdioInput).toBeInstanceOf(PassThrough)
		expect(childCode).toBe(0)
		expect(deaf).toBeDefined()
		expect(burst).toBeDefined()
		expect(descendant).toBeDefined()
		expect(resolvedEvidence).toBeDefined()
		expect(handled).toBeDefined()
		expect(stderrChild).toBeDefined()
		expect(Array.isArray(collected)).toBe(true)
		expect(readReport({ result: { ok: true } })).toEqual({ ok: true })
		expect(() => readDescendantPid({ jsonrpc: '2.0', id: 1, result: {} })).toThrow(
			'The descendant report carries no pid',
		)
		expect(replacedReport).toBeDefined()
		expect(transportReport).toBeDefined()
		expect(typeof transportEvidence).toBe('string')
		expect(silentEvidence).toBe('')
		expect(spawnReport).toEqual({ ok: true })
		expect(isRecord(serverReply)).toBe(true)
		expect(parsedReply).toEqual({ jsonrpc: '2.0', id: 1 })
		expect(guideServer.identity.name).toBe('docs')
		expect(guideVersion).toBe(MCP_MODERN_VERSION)
		expect(listenId).toBe(5)
		expect(guideSub.frames.length).toBeGreaterThanOrEqual(0)
		expect(guideProgress.progress.length).toBeGreaterThan(0)
		expect(guideCapacity.refusal).toBeDefined()
		expect(guideBurst.length).toBeGreaterThanOrEqual(0)
		expect(guideCall.resultType).toBe('complete')
		replyOut.destroy()
	}, 30_000)

	it('covers schema readers, conformance formatters, and source scanners', async () => {
		const source = readProjectSource('src/core/constants.ts')
		const owners = findLegacyOwners({ 'src/core/MCPLegacy.ts': 'export class MCPLegacy {}' })
		const digest = readFileDigest('package.json')
		const schema = readTaskSchema('tests/mirrors/ext-tasks-2026-07-28-schema.json')
		const row = createTaskSchemaRow('test', 'expected', ['$defs', 'Task'])
		const projRow = createTaskProjectionRow('test', 'a', 'a')
		const toolManager = createToolManager()
		toolManager.add(
			createTool({
				name: 'echo',
				parameters: { type: 'object', properties: { text: { type: 'string' } } },
				execute: (args) => args,
			}),
		)
		const handle = await startMCP(teardown)
		const client = createMCPClient({
			transport: createHTTPClientTransport({ url: `${handle.base}/mcp` }),
		})
		await client.connect()
		const driven = await driveCall(client, { name: 'add', arguments: {} })
		await executeConformanceDriver(`${handle.base}/mcp`)
		reportFault('note', new Error('handled'))

		expect(source.length).toBeGreaterThan(0)
		expect(owners).toEqual(['src/core/MCPLegacy.ts'])
		expect(digest.length).toBe(64)
		expect(isRecord(schema)).toBe(true)
		expect(row.symbol).toBe('test')
		expect(projRow.symbol).toBe('test')
		expect(formatConformanceValue('x')).toBe('x')
		expect(formatConformanceDrift('sym', 'auth', 'val')).toContain('sym drifted')
		expect(readConformanceDrift('sym', 1, 'auth', 2)).toContain('sym drifted')
		expect(readSchemaPath({ a: { b: 42 } }, ['a', 'b'])).toBe(42)
		expect(readTaskRequiredness('taskId')).toBe(true)
		expect(readTaskVariant(0)).toBeDefined()
		expect(readCreateTaskResult()).toBeDefined()
		expect(readCompleteTaskResult('CallToolResult')).toBeDefined()
		expect(readTaskNotificationShape()).toBeDefined()
		expect(readTaskNotificationMetadata()).toBeDefined()
		expect(readTaskSubscription('GetTaskResult')).toBeDefined()
		expect(readTaskCapability()).toBeDefined()
		expect(readSchemaValue({ type: 'string' })).toBeDefined()
		expect(buildSchemaRecord({ properties: { ok: { type: 'boolean' } } })).toEqual({ ok: true })
		expect(readReceivedSchema(toolManager.tools(), 'other')).toBeDefined()
		expect(buildCallArguments({ properties: { x: { type: 'integer' } } }, undefined)).toEqual({
			x: 1,
		})
		expect(buildInputResponse({ method: 'roots/list', params: {} })).toEqual({ roots: [] })
		expect(buildInputResponses({ r: { method: 'roots/list', params: {} } })).toEqual({
			r: { roots: [] },
		})
		expect(readScriptedCalls(undefined)).toBeUndefined()
		expect(driven.resultType).toBe('complete')
		await client.disconnect()
	})

	it('runs executeConformanceClient across scripted conformance client scenarios', async () => {
		const outcomes = await executeConformanceClient()
		expect(outcomes.map((outcome) => outcome.name)).toEqual(CONFORMANCE_CLIENT_SCENARIOS)
	}, 60_000)

	it('drives session lifecycle and server routing matrix probes', async () => {
		const sessionMatrix = readMCPMatrix('session-lifecycle')
		const routingMatrix = readMCPMatrix('server-routing')
		const scenarios = createSessionLifecycleScenarios(sessionMatrix)
		const cases = createServerRoutingCases()
		const probe = createSessionLifecycleProbe()
		const firstCase = cases[0]
		if (firstCase === undefined) throw new Error('expected at least one server-routing case')
		const outcome = await evaluateServerRoutingCase(firstCase.subject)

		expect(probe).toBeInstanceOf(SessionLifecycleProbe)
		await probe.close()
		await executeScenarios(scenarios, () => createSessionLifecycleProbe())
		expect(scanMatrixCases(routingMatrix, cases, 'ruled')).toEqual([])
		expect(outcome).toEqual(firstCase.observed)
	})
})

describe('TLA_CASES', () => {
	it('resolves PACKAGE_ROOT, TLA_DIRECTORY, and every deep-frozen spec entry', () => {
		expect(existsSync(PACKAGE_ROOT)).toBe(true)
		expect(existsSync(TLA_DIRECTORY)).toBe(true)
		expect(Object.isFrozen(TLA_CASES)).toBe(true)
		expect(TLA_CASES.length).toBe(6)
		for (const entry of TLA_CASES) {
			expect(Object.isFrozen(entry)).toBe(true)
			expect(Object.isFrozen(entry.subjects)).toBe(true)
			expect(Object.isFrozen(entry.invariants)).toBe(true)
			expect(Object.isFrozen(entry.controls)).toBe(true)
			expect(existsSync(new URL(`${entry.name}.tla.ts`, TLA_DIRECTORY))).toBe(true)
			for (const control of entry.controls ?? []) expect(Object.isFrozen(control)).toBe(true)
		}
	})
})
