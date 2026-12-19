import type { JSONRPCMessage } from '@orkestrel/jsonrpc'
import { isJSONRPCResponse } from '@orkestrel/jsonrpc'
import type { EmitterInterface } from '@orkestrel/emitter'
import type {
	HTTPClientTransportOptions,
	MCPHeaderParameter,
	MCPMessageTransportEventMap,
	MCPMessageTransportInterface,
} from '../types.js'
import { isArray, isRecord, isString } from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import {
	MCP_METHOD_HEADER,
	MCP_NAME_HEADER,
	MCP_PROTOCOL_VERSION_HEADER,
	MCP_SESSION_HEADER,
} from '../constants.js'
import {
	buildHeaderParameters,
	buildHeaderProjection,
	buildResponseError,
	encodeSentinel,
	readEventStream,
} from '../helpers.js'
import { inferRequestVersion } from '../inferers.js'
import { HTTPLifetime } from '../HTTPLifetime.js'
import { parseJSONRPCMessage } from '../parsers.js'
import { isMCPVersion, isModernRequest } from '../validators.js'

/**
 * Drives a remote Streamable-HTTP MCP server over `fetch` — a client
 * {@link MCPMessageTransportInterface} for the Model Context Protocol, the egress mirror of
 * the server's `createMCPRoutes`.
 *
 * @remarks
 * - **One class, both faces.** It touches `fetch`, `Response`, `AbortController`,
 *   `AbortSignal`, and `WeakMap` alone, so it is host-independent and lives in core beside
 *   its `createHTTPClientTransport` factory, and a reply reaches a page and a Node process
 *   through the same decode.
 * - **Request/response over `fetch`.** `send(message)` POSTs the JSON-serialized
 *   message to `options.url` with `content-type: application/json` and an
 *   `Accept` of both `application/json` and `text/event-stream` (so the server may
 *   answer with either framing) — plus any `options.headers` (for example, an `Authorization`
 *   bearer). It then decodes the reply and emits each decoded {@link JSONRPCMessage} on
 *   the `message` event the {@link import('@orkestrel/mcp').MCPClientInterface} subscribes
 *   to.
 * - **Both reply framings.** A `200` with an `application/json` body is parsed with
 *   `parseJSONRPCMessage`; a `200` with a `text/event-stream` body is decoded with the
 *   `@orkestrel/sse` {@link import('@orkestrel/sse').SSEParserInterface} ({@link
 *   readEventStream}) — the inverse of the server's `createStream` seam, so the wire
 *   round-trips. A `202`
 *   Accepted (a notification) carries no body and emits nothing.
 * - **Session and protocol headers.** `start()` is a no-op (a
 *   request/response transport opens no long-lived connection). The
 *   `mcp-session-id` response header, when a stateful server sends one (on
 *   `initialize`), is captured into `session` and then echoed as the
 *   `mcp-session-id` request header on every subsequent request — so an
 *   `MCPClient` passes a stateful server's session validation. The
 *   initialize result's `protocolVersion` is likewise captured, but only
 *   when it is a supported value, and echoed as `mcp-protocol-version` alone on
 *   subsequent legacy requests. Modern requests instead derive protocol and method
 *   headers from the message, plus the name header only for `tools/call` — carried in the
 *   protocol's Base64 sentinel form whenever the tool name cannot ride as plain ASCII.
 *   Before initialize returns, neither captured legacy header is sent.
 *   `close()` clears the captured protocol so a reconnect's `initialize`
 *   POST is headerless; the captured `session` persists across `close()`.
 * - **`close()` releases what is in flight.** Every `fetch` this transport still has open is
 *   aborted, which cancels the response body a `send` is reading — an SSE reply the server
 *   never ends would otherwise outlive the transport, with nothing left able to reach it. The
 *   aborted read surfaces on `error` and the `send` reporting it resolves. `close()` is
 *   idempotent (one `close` event per connected lifetime), and `start()` opens the next one.
 * - **Total at the boundary, and a non-success reply rejects.** Every reply is narrowed
 *   (`parseJSONRPCMessage`, the SSE decoder). A non-message success reply is dropped, never
 *   asserted. A non-success reply that carries no valid JSON-RPC message rejects `send` with
 *   an error naming its HTTP status and body shape — the peer answered, and answering the
 *   caller's request with silence would leave it waiting out its own deadline for a failure
 *   the transport already read. A valid JSON-RPC error body is emitted at any HTTP status,
 *   because the protocol carries that outcome in band. A `fetch` or decode failure on a
 *   success response surfaces on the `error` event rather than propagating out of `send`.
 * - **Observable.** Owns the `emitter` ({@link MCPMessageTransportEventMap}); fires
 *   `message` per decoded reply, `error` on a fault, and `close` on `close()`.
 *
 * @example
 * ```ts
 * const transport = new HTTPClientTransport({ url: 'http://localhost:3000/mcp' })
 * const client = new MCPClient({ transport })
 * await client.connect()
 * ```
 */
export class HTTPClientTransport implements MCPMessageTransportInterface {
	readonly #emitter: Emitter<MCPMessageTransportEventMap>
	readonly #url: string
	readonly #headers: Readonly<Record<string, string>>
	readonly #fetch: typeof fetch
	readonly #timeout: number | undefined
	// Each listed tool's `x-mcp-header` projections, read from the `tools/list` results this
	// transport delivered. The annotations describe a call's own arguments, so the table a
	// `tools/call` projects from is the one the caller was told about and nothing else.
	readonly #parameters = new Map<string, readonly MCPHeaderParameter[]>()
	// The listing lineage each `tools/list` send belongs to, stamped at send time and read back
	// when its answer arrives. `send` opens an independent `fetch` per call, so two listings can
	// answer in the opposite order to their requests; the stamp is what tells an answer from a
	// superseded listing apart from one the current lineage is still owed.
	readonly #stamps = new WeakMap<JSONRPCMessage, number>()
	#session: string | undefined = undefined
	#lifetime: HTTPLifetime | undefined = new HTTPLifetime()
	#generation = 0

	constructor(options: HTTPClientTransportOptions) {
		this.#emitter = new Emitter<MCPMessageTransportEventMap>()
		this.#url = options.url
		this.#headers = options.headers ?? {}
		this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis)
		this.#timeout = options.timeout
	}

	get emitter(): EmitterInterface<MCPMessageTransportEventMap> {
		return this.#emitter
	}

	get session(): string | undefined {
		return this.#session
	}

	get duplex(): boolean {
		// Streamable HTTP carries no client-initiated notification: the dated revision defines
		// none over it, and closing the response stream is the cancellation signal instead.
		return false
	}

	/** Opens the next connected lifetime of this request/response transport. */
	async start(): Promise<void> {
		// A request/response transport opens no long-lived connection — `send` issues each
		// `fetch` on demand. There is nothing to arm; opening the next connected lifetime is all
		// this does, so a transport an earlier `close` ended sends again from here.
		this.#lifetime ??= new HTTPLifetime()
	}

	/** Sends one JSON-RPC message as an HTTP request and emits each reply message. */
	async send(message: JSONRPCMessage): Promise<void> {
		this.#stamp(message)
		const lifetime = this.#lifetime
		const signal = lifetime?.signal
		await this.#exchange(
			message,
			AbortSignal.any([
				...(signal === undefined ? [] : [signal]),
				...(this.#timeout === undefined ? [] : [AbortSignal.timeout(this.#timeout)]),
			]),
			lifetime,
		)
	}

	// Abort every request still on the wire, then clear the captured protocol before emitting
	// `close`, so a reconnect's `initialize` POST carries no `mcp-protocol-version` header (the
	// captured `session` is untouched). Idempotent: a second `close` on a transport this one
	// already ended releases nothing and emits nothing.
	/** Aborts every request still on the wire and ends the connected lifetime. */
	async close(): Promise<void> {
		const lifetime = this.#lifetime
		if (lifetime === undefined) return
		this.#lifetime = undefined
		this.#generation += 1
		lifetime.abort()
		this.#emitter.emit('close')
	}

	// Stamp a `tools/list` send with the listing lineage its answer may cache into, at SEND time:
	// a cursorless listing starts the next lineage, and a continuation joins whichever one was
	// current when it went out. Nothing else is stamped, because nothing else reaches the table.
	#stamp(message: JSONRPCMessage): void {
		if (!isModernRequest(message) || message.method !== 'tools/list') return
		if (message.params?.['cursor'] === undefined) this.#generation += 1
		this.#stamps.set(message, this.#generation)
	}

	// One request/response exchange under `signal`: `close` aborts it, and a `timeout` option
	// composes with it so whichever fires first ends the same fetch and the same body read.
	async #exchange(
		message: JSONRPCMessage,
		signal: AbortSignal,
		lifetime: HTTPLifetime | undefined,
	): Promise<void> {
		const response = await this.#request(message, signal)
		if (response === undefined) return
		if (this.#lifetime !== lifetime) {
			await response.body?.cancel().catch(() => undefined)
			return
		}
		const session = response.headers.get(MCP_SESSION_HEADER)
		if (session !== null) this.#session = session
		await this.#deliver(response, message, lifetime)
	}

	async #request(message: JSONRPCMessage, signal: AbortSignal): Promise<Response | undefined> {
		try {
			return await this.#fetch(this.#url, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					accept: 'application/json, text/event-stream',
					// Echo a captured session id so a STATEFUL server validates the request; before
					// `initialize` returns one `#session` is undefined → no header (safe for a
					// stateless server). A caller `headers` key still wins (merged last).
					...(this.#session === undefined ? {} : { [MCP_SESSION_HEADER]: this.#session }),
					...this.#buildHeaders(message),
					...this.#headers,
				},
				body: JSON.stringify(message),
				signal,
			})
		} catch (error) {
			// A network-level failure (connection refused, DNS) — surface it for observation;
			// the client's per-request deadline still rejects the pending request.
			this.#emitter.emit('error', error)
			return
		}
	}

	// Modern requests announce their own protocol version, so the header is projected from the
	// message through the SHARED `inferRequestVersion` — the same read the server's own
	// expectation performs. Legacy requests carry
	// the version captured from the `initialize` handshake instead. `tools/call` is the one
	// named method `MCPClientInterface` publishes, so it is the one that stamps `Mcp-Name`; the
	// value rides through `encodeSentinel`, which leaves a plain tool name literal and
	// carries anything else as the protocol's Base64 sentinel.
	#buildHeaders(message: JSONRPCMessage): Readonly<Record<string, string>> {
		if (isModernRequest(message)) {
			const version = inferRequestVersion(message)
			const name = message.params?.['name']
			return {
				...(version === undefined ? {} : { [MCP_PROTOCOL_VERSION_HEADER]: version }),
				[MCP_METHOD_HEADER]: message.method,
				...(message.method === 'tools/call' && isString(name)
					? {
							[MCP_NAME_HEADER]: encodeSentinel(name),
							...buildHeaderProjection(
								this.#parameters.get(name) ?? [],
								message.params?.['arguments'],
							),
						}
					: {}),
			}
		}
		const version = this.#lifetime?.version
		return version === undefined ? {} : { [MCP_PROTOCOL_VERSION_HEADER]: version }
	}

	// Decode a reply and emit each carried message. A 202 (notification accepted) has no
	// body — emit nothing. An `application/json` body is one envelope; a `text/event-stream`
	// body is decoded with the core SSEParser (one or more `data:` events). A non-success reply
	// with no valid envelope rejects with its status and body shape. A success decode failure
	// surfaces on `error` rather than propagating out.
	async #deliver(
		response: Response,
		sent: JSONRPCMessage,
		lifetime: HTTPLifetime | undefined,
	): Promise<void> {
		if (response.status === 202) return
		const type = response.headers.get('content-type') ?? ''
		const decoded = await this.#decode(response, type).then(
			(messages) => ({ messages }),
			(error: unknown) => ({ error }),
		)
		if (this.#lifetime !== lifetime) {
			if ('error' in decoded) this.#emitter.emit('error', decoded.error)
			return
		}
		const messages = 'messages' in decoded ? decoded.messages : []
		for (const message of messages) this.#capture(message, sent, lifetime)
		if (!response.ok && messages.length === 0) throw buildResponseError(response, type)
		if ('error' in decoded) this.#emitter.emit('error', decoded.error)
	}

	async #decode(response: Response, type: string): Promise<readonly JSONRPCMessage[]> {
		if (type.includes('text/event-stream')) return await readEventStream(response)
		if (!type.includes('application/json')) return []
		const message = parseJSONRPCMessage(await response.json())
		return message === undefined ? [] : [message]
	}

	// Capture the negotiated SUPPORTED protocol from the initialize result before emitting
	// the message, so the next request carries its required protocol-version header; any
	// other value (missing or unsupported) leaves the lifetime's version unchanged. A
	// `tools/list` answer additionally passes through `#select`, which is where SEP-2243's
	// client-side exclusion happens — before the caller ever sees the result.
	#capture(
		message: JSONRPCMessage,
		sent: JSONRPCMessage,
		lifetime: HTTPLifetime | undefined,
	): void {
		if (
			isJSONRPCResponse(message) &&
			isRecord(message.result) &&
			isMCPVersion(message.result['protocolVersion'])
		) {
			lifetime?.accept(message.result['protocolVersion'])
		}
		this.#emitter.emit('message', this.#select(message, sent))
	}

	// SEP-2243's client half, derived from the traffic this transport already carries: cache
	// each listed tool's projections, and DROP every definition whose annotations violate the
	// constraints, so a tool this transport could not project headers for never reaches the
	// caller's `tools/list` result. Each exclusion is reported on `error` naming the tool,
	// which is this transport's observation channel for a contained fault a `send` swallows.
	// Everything else in the result — the cache stamps, the metadata, the valid siblings —
	// travels through unchanged.
	//
	// The SENT request decides whether this page joins the table or replaces it. A
	// `tools/list` carrying no `cursor` is a FRESH listing, so the table is cleared before
	// this page is cached: what the caller has been told is this listing and nothing
	// earlier. A continuation carries the cursor the previous page handed back, so its page
	// accumulates onto the ones before it. Without the split, a tool the fresh listing OMITS
	// keeps projecting headers from a listing the caller has already been told is superseded.
	//
	// Arrival order decides nothing, because the SEND's own lineage stamp does. A listing another
	// cursorless `tools/list` superseded before its answer arrived is DELIVERED whole — the
	// exclusion and its `error` still apply — and caches nothing, so the table describes the
	// most recent fresh listing and its own continuations however overlapping answers interleave. A
	// caller working from a superseded page projects nothing for its tools, which is the safe
	// direction: the server's own bounded lookup stays the validation authority.
	#select(message: JSONRPCMessage, sent: JSONRPCMessage): JSONRPCMessage {
		if (!isModernRequest(sent) || sent.method !== 'tools/list') return message
		if (!isJSONRPCResponse(message) || message.error !== undefined) return message
		const result = message.result
		const listed = isRecord(result) ? result['tools'] : undefined
		if (!isRecord(result) || !isArray(listed)) return message
		const current = this.#stamps.get(sent) === this.#generation
		if (current && sent.params?.['cursor'] === undefined) this.#parameters.clear()
		const kept: unknown[] = []
		for (const tool of listed) {
			if (!isRecord(tool) || !isString(tool['name'])) {
				kept.push(tool)
				continue
			}
			const parameters = buildHeaderParameters(tool['inputSchema'])
			if (parameters === undefined) {
				this.#emitter.emit(
					'error',
					new Error(
						`MCP tool '${tool['name']}' is excluded from tools/list: its inputSchema carries an invalid x-mcp-header annotation`,
					),
				)
				continue
			}
			if (current) this.#parameters.set(tool['name'], parameters)
			kept.push(tool)
		}
		return { ...message, result: { ...result, tools: kept } }
	}
}
