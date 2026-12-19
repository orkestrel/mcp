import type { JSONRPCMessage } from '@orkestrel/jsonrpc'
import type { MCPMessageTransportEventMap, MCPMessageTransportInterface } from '@src/core'
import type { EmitterInterface } from '@orkestrel/emitter'
import type { BrowserWebSocketClientTransportOptions } from '../types.js'
import { deliverMessage, MCP_WEBSOCKET_SUBPROTOCOL } from '@src/core'
import { isString } from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'

/**
 * Drives a remote MCP server over the native `WebSocket` global from the browser face, as a
 * client {@link MCPMessageTransportInterface}. This class is the browser sibling of the Node
 * face's {@link import('@orkestrel/mcp/server').NodeWebSocketClientTransport}.
 *
 * @remarks
 * - **Host-performed handshake.** `start()` opens `new WebSocket(url, protocols)` and
 *   waits for the native `'open'` event — the RFC 6455 handshake itself is entirely
 *   the host's concern, so this transport carries none of the Node client's
 *   `node:crypto` / `node:http(s)` machinery. A connection failure (the native
 *   `'error'` event while not yet `OPEN`) rejects `start()`.
 * - **Queued sends.** `send` writes each message as one text frame immediately after
 *   the socket is `OPEN`; a `send` issued before `'open'` fires (or before `start()`
 *   is even called) is queued and flushed, in order, the moment the socket opens —
 *   so a caller need not await `start()` before calling `send`. A queue rides one
 *   connection: a close discards whatever is still in it.
 * - **A closed channel rejects.** The native socket confirms nothing about a write, so this
 *   transport answers from its own state: a `send` after `close()`, or on a socket already
 *   reporting `CLOSING` / `CLOSED`, rejects with `WebSocket transport is not connected` rather
 *   than resolving on a frame nobody wrote. Only the closed state rejects — a pre-open `send`
 *   still queues.
 * - **Inbound (`message`).** Each decoded text frame runs through the shared
 *   `deliverMessage` fold (parse, then narrow) — a well-formed {@link JSONRPCMessage}
 *   re-emits on this transport's `message` event; a non-text (binary) frame or a
 *   non-JSON / non-message text frame surfaces on `error` and is dropped (never
 *   throws on malformed or untrusted wire input).
 * - **`close()`** unsubscribes from the underlying socket, closes it, and fires `close`
 *   (idempotent); the socket's native `close` event (a server-initiated close) fires the
 *   same `close` exactly once total — `close()` first flips the guard, so the native event
 *   never double-emits, and the released socket reports its own close to nobody. Closing before
 *   the socket opens resolves the pending `start()` rather than leaving it pending, matching the
 *   Node face. A `send` issued after `close()` rejects (it is never queued), and the
 *   pre-open queue is discarded — by `close()` and by the native `close` event alike — so a
 *   closed transport delivers nothing until a `start()` opens another connection, and nothing
 *   the caller handed the abandoned connection rides that one.
 * - **Observable.** Owns the `emitter` ({@link MCPMessageTransportEventMap}); every
 *   emit the emitter isolates a listener throw; `error` is a domain event (a
 *   transport-level fault).
 *
 * @example
 * ```ts
 * const transport = new BrowserWebSocketClientTransport({ url: 'ws://localhost:3000/mcp' })
 * const client = new MCPClient({ transport })
 * await client.connect() // the browser handshakes, then the MCP initialize runs over WS frames
 * ```
 */
export class BrowserWebSocketClientTransport implements MCPMessageTransportInterface {
	readonly #emitter: Emitter<MCPMessageTransportEventMap>
	readonly #url: string
	readonly #protocols: string | string[] | undefined
	// Bound once, as fields, so `close` can remove exactly the listeners `#bind` installed: an
	// inline arrow is a distinct function on every call and can never be removed by reference.
	readonly #frame = (event: MessageEvent<unknown>): void => this.#receive(event.data)
	readonly #ending = (): void => this.#onClose()
	readonly #failure = (event: Event): void => this.#emitter.emit('error', event)
	readonly #opening = (): void => this.#onOpen()
	readonly #rejection = (): void => this.#onHandshakeError()
	#socket: WebSocket | undefined = undefined
	#handshake: WebSocket | undefined = undefined
	#starting: Promise<void> | undefined = undefined
	#resolve: (() => void) | undefined = undefined
	#reject: ((error: Error) => void) | undefined = undefined
	#queue: string[] = []
	#closed = false

	constructor(options: BrowserWebSocketClientTransportOptions) {
		this.#emitter = new Emitter<MCPMessageTransportEventMap>()
		this.#url = options.url
		const protocols = options.protocols
		// Default to MCP_WEBSOCKET_SUBPROTOCOL when `protocols` is omitted; the server selects it
		// from this offer. An empty array means "no subprotocol",
		// overriding the default explicitly for foreign servers.
		this.#protocols = isString(protocols)
			? protocols
			: protocols === undefined
				? MCP_WEBSOCKET_SUBPROTOCOL
				: protocols.length === 0
					? undefined
					: [...protocols]
	}

	get emitter(): EmitterInterface<MCPMessageTransportEventMap> {
		return this.#emitter
	}

	get session(): string | undefined {
		return undefined
	}

	get duplex(): boolean {
		// A socket is bidirectional for its whole life: either side writes a frame whenever it
		// has one, with no request to attach it to.
		return true
	}

	/** Opens the socket and resolves once the connection is open. */
	async start(): Promise<void> {
		if (this.#starting !== undefined) return this.#starting
		// Already connected — a second `connect()` short-circuits in the client, but guard here
		// too (idempotent open).
		if (this.#socket !== undefined) return
		this.#closed = false
		const socket = new WebSocket(this.#url, this.#protocols)
		this.#socket = socket
		this.#bind(socket)
		const starting = new Promise<void>((resolve, reject) => {
			this.#handshake = socket
			this.#resolve = resolve
			this.#reject = reject
			socket.addEventListener('open', this.#opening)
			socket.addEventListener('error', this.#rejection)
		})
		this.#starting = starting
		try {
			await starting
		} finally {
			if (this.#starting === starting) this.#starting = undefined
		}
	}

	/** Writes one JSON-RPC message as a text frame, queueing it until the socket opens. */
	async send(message: JSONRPCMessage): Promise<void> {
		const socket = this.#socket
		// A closed transport, and a socket the host has already moved past OPEN, each name a
		// channel that will never carry this frame. Resolving would tell the client the message
		// was written and leave its correlated request pending to its own deadline. The socket's
		// own state is a SECOND source rather than a copy of the first: the native `close` event
		// lags the readyState transition, so a server-initiated close leaves this transport's flag
		// clear while the socket already reports `CLOSING`.
		if (
			this.#closed ||
			socket?.readyState === WebSocket.CLOSING ||
			socket?.readyState === WebSocket.CLOSED
		) {
			throw new Error('WebSocket transport is not connected')
		}
		const text = JSON.stringify(message)
		// No socket yet (`start()` has not run) or still `CONNECTING`: queue it, and `#flush`
		// writes the whole queue in order the moment the socket opens.
		if (socket !== undefined && socket.readyState === WebSocket.OPEN) socket.send(text)
		else this.#queue.push(text)
	}

	/** Closes the socket, drops queued frames, and emits `close` once. */
	async close(): Promise<void> {
		if (this.#closed) return
		this.#closed = true
		// The queue belongs to the connection the caller handed those frames to. Keeping it
		// would write them onto whatever socket a later `start()` opens, delivering a message
		// against a connection the caller had already abandoned.
		this.#queue = []
		const socket = this.#socket
		const resolve = this.#resolve
		this.#releaseHandshake()
		this.#release()
		this.#starting = undefined
		this.#socket = undefined
		if (socket !== undefined) socket.close()
		this.#emitter.emit('close')
		resolve?.()
	}

	// Bridge the native socket's events onto the transport: a text frame → `message`
	// (decoded + narrowed), the socket close → `close`, a socket fault → `error`.
	#bind(socket: WebSocket): void {
		socket.addEventListener('message', this.#frame)
		socket.addEventListener('close', this.#ending)
		socket.addEventListener('error', this.#failure)
	}

	// Unsubscribe from the socket this transport holds. A closing socket goes on
	// firing its own events, so a bridge left installed on one this transport has released
	// would report a connection it no longer owns.
	#release(): void {
		const socket = this.#socket
		if (socket === undefined) return
		socket.removeEventListener('message', this.#frame)
		socket.removeEventListener('close', this.#ending)
		socket.removeEventListener('error', this.#failure)
	}

	#releaseHandshake(): void {
		const socket = this.#handshake
		if (socket === undefined) return
		socket.removeEventListener('open', this.#opening)
		socket.removeEventListener('error', this.#rejection)
		this.#handshake = undefined
		this.#resolve = undefined
		this.#reject = undefined
	}

	// Write every queued (pre-open) message, in order, as the socket opens.
	#flush(socket: WebSocket): void {
		for (const text of this.#queue.splice(0)) socket.send(text)
	}

	#onOpen(): void {
		const socket = this.#handshake
		const resolve = this.#resolve
		if (socket === undefined || resolve === undefined) return
		this.#releaseHandshake()
		this.#flush(socket)
		resolve()
	}

	#onHandshakeError(): void {
		const socket = this.#handshake
		const reject = this.#reject
		if (socket === undefined || reject === undefined || socket.readyState === WebSocket.OPEN) return
		this.#closed = true
		this.#queue = []
		this.#starting = undefined
		this.#releaseHandshake()
		this.#release()
		this.#socket = undefined
		socket.close()
		reject(new Error('WebSocket connection failed'))
	}

	// Decode one inbound frame: a non-text (binary) frame is rejected without a throw; a text
	// frame runs through the shared `deliverMessage` fold. A well-formed message re-emits on
	// `message`; an unparsable or non-message frame surfaces on `error` and is dropped
	// (never throws on malformed or untrusted wire input).
	#receive(data: unknown): void {
		if (!isString(data)) {
			this.#emitter.emit('error', new Error('non-text WebSocket frame'))
			return
		}
		deliverMessage(this.#emitter, data, 'non-JSON-RPC WebSocket frame')
	}

	// The socket closed underneath us — fire `close` once. Only the socket this transport still
	// holds can reach here: a superseded one was unsubscribed when it was released, so its own
	// later close cannot end the connection that replaced it.
	#onClose(): void {
		if (this.#closed) return
		this.#closed = true
		// Same rule as `close()`: the ended connection takes its queue with it.
		this.#queue = []
		const reject = this.#reject
		this.#starting = undefined
		this.#releaseHandshake()
		this.#release()
		this.#socket = undefined
		this.#emitter.emit('close')
		reject?.(new Error('WebSocket connection failed'))
	}
}
