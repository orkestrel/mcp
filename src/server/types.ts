// The MCP server-transport surface — the source of truth. The transports
// for the Model Context Protocol over the server spine: the Streamable HTTP transport
// (route handlers through `createMCPRoutes`, answered by the core `fetch` egress
// `createHTTPClientTransport`)
// and the WebSocket transport (an ingress `createWebSocketServer` over the spine's
// `upgrade` seam + the egress `createNodeWebSocketClientTransport` over `node:http(s)`).
//
// The HTTP transport mounts a transport-agnostic `MCPServerInterface` (the `@src/core` MCP
// dispatch core) on a spine `Server` through `createMCPRoutes`, pumping each POST body through
// `mcp.dispatch`. It is MECHANISM, never policy — auth / rate-limiting compose IN FRONT as
// ordinary middleware, while the protocol-required origin mechanism takes its policy from the
// consumer's shared `origin` options. `createMCPRoutes` is STATELESS — a single `POST {path}`. Statefulness is
// a SEPARATE, plug-and-play middleware: `server.use(createMCPSession())` mounts the session
// layer IN FRONT (mirroring `createRateLimiter` — a closure owning the session `Map` + lazy
// TTL), minting + validating a session id (the `mcp-session-id` header), serving a `DELETE
// {path}` session-end AND a resumable `GET {path}` server→client SSE channel (each `MCPSession`
// folds in its own replay log; `session.push` appends + fans out; a reconnect with
// `Last-Event-ID` replays the missed events). The middleware sets the resolved session as the
// `context.state.session` property (the `MCPSessionState` slice) so an in-request handler can
// `push` to it. The request/response streaming surface is the spine's generic SSE seam
// (`createStream`), reused
// for a Streamable-HTTP SSE response when the client `Accept`s `text/event-stream` AND for the
// long-lived resumable GET stream.
//
// The WebSocket transport composes the lean RFC 6455 `NodeWebSocket` wrapper (D2) over the
// spine's generic `upgrade` seam (D3): `createWebSocketServer` returns an `UpgradeHandler`
// that claims an MCP WebSocket upgrade and pumps each decoded JSON-RPC request through
// `mcp.dispatch`; `createNodeWebSocketClientTransport` opens an upgrade `GET`, validates the
// handshake accept, and bridges the masked client frames as a `MCPMessageTransportInterface` an
// `MCPClient` drives. Both transports speak the SAME transport-agnostic `MCPServerInterface`
// / `MCPMessageTransportInterface` the HTTP pair does — the wire framing differs, the dispatch
// core does not.

import type { JSONRPCMessage, JSONRPCResponse } from '@orkestrel/jsonrpc'
import type {
	MCPMessageTransportInterface,
	MCPVersion,
	WebSocketClientTransportOptions,
} from '@src/core'
import type { EmitterInterface } from '@orkestrel/emitter'
import type { Supervisor } from '@orkestrel/process/server'
import type { RouteContext } from '@orkestrel/router'
import type { ServerEventMap, SSEStreamInterface } from '@orkestrel/server'
import type { MCPSession } from './MCPSession.js'

/**
 * Reports one required MCP HTTP header that is absent or disagrees with its server-derived
 * value.
 *
 * @remarks
 * - `header` — the canonical HTTP field name safe to show to an integrator.
 * - `reason` — whether the field is absent or carries a mismatched value.
 * - `message` — the refusal message naming the expected body, session, or server value without
 *   echoing the client-supplied header value.
 */
export interface MCPHeaderIssue {
	readonly header: 'MCP-Protocol-Version' | 'Mcp-Method' | 'Mcp-Name'
	readonly reason: 'missing' | 'mismatched'
	readonly message: string
}

/**
 * Configures the protocol-required HTTP `Origin` validation shared by the route and session
 * enforcement sites.
 *
 * @remarks
 * - `enabled` — whether this package validates `Origin`; defaults to `true`. Set `false` only
 *   when an upstream layer performs the validation for the deployment.
 * - `origins` — the exact serialized non-loopback origins accepted when an `Origin` header is
 *   present. Omission still accepts requests without `Origin` and canonical loopback-literal
 *   origins (`localhost`, `[::1]`, and `127.0.0.0/8`).
 */
export interface MCPOriginOptions {
	readonly enabled?: boolean
	readonly origins?: readonly string[]
}

/**
 * Configures the shared SSE keepalive for held-open HTTP responses.
 *
 * @remarks
 * - `interval` — milliseconds between SSE comment frames. Defaults to {@link
 *   import('./constants.js').DEFAULT_MCP_KEEPALIVE_INTERVAL}. Each comment keeps an idle
 *   connection live through intermediaries and bounds how long a dead client can remain
 *   unobserved by the HTTP writer.
 */
export interface MCPKeepaliveOptions {
	readonly interval?: number
}

/**
 * Composes one incoming HTTP request lifetime with one MCP-owned SSE response lifetime.
 *
 * @remarks
 * The class is built over the request's `AbortSignal` and an optional {@link MCPKeepaliveOptions}
 * — its one primary input and its one options object. `signal` observes request abort and every
 * way the response can end without one: consumer cancellation of the bridged body, a forwarding
 * failure mid-pump, and a keepalive tick that finds the SSE stream already closed. Graceful
 * upstream completion is the one terminal that does not abort. One instance serves one request
 * and one response, so it bridges once.
 */
export interface HTTPDisconnectInterface {
	/** Holds the signal aborted by the incoming request, or by any end of the response that is not its graceful completion. */
	readonly signal: AbortSignal
	/**
	 * Bridges one open SSE response through cancellation-aware byte forwarding and keepalives.
	 *
	 * @remarks
	 * The returned response preserves the source status, status text, and headers. Consumer
	 * cancellation, a read failure while forwarding, and a keepalive tick that finds the stream
	 * already closed each abort {@link signal}; consumer cancellation also cancels the upstream
	 * reader. Upstream completion closes the returned body without an abort. Every terminal path
	 * clears the keepalive timer and detaches the bridge's own abort listener.
	 *
	 * @param stream - The open SSE stream whose response the HTTP writer will consume
	 * @returns A one-use response carrying the SSE body bytes and the stream's status and headers
	 * @throws When this instance has already bridged a stream, or the stream's response has no body
	 */
	bridge(stream: SSEStreamInterface): Response
}

/**
 * Extracts consumer-asserted caller context synchronously from an HTTP request after the
 * transport has validated it for dispatch.
 *
 * @remarks
 * Authentication belongs to middleware composed in front of the MCP route. This handler only
 * reads what that middleware already resolved. Returning `undefined` supplies no caller; a
 * throw propagates as a route-handler throw. The result remains `unknown` because this package
 * cannot verify caller identity.
 *
 * @typeParam TState - The consumer's opaque per-request route state type
 * @param request - The validated Fetch request that will dispatch
 * @param context - The router context, or `undefined` for direct handler invocation
 * @returns Consumer-asserted caller context, or `undefined` for no caller
 */
export type MCPCallerHandler<TState = unknown> = (
	request: Request,
	context: RouteContext<string, TState> | undefined,
) => unknown

/**
 * Options shared by the MCP Streamable-HTTP POST handler and route factory.
 *
 * @remarks
 * - `stream` — when `true` (the default) the transport MAY answer with a
 *   Server-Sent-Events response (one `data:` event carrying the JSON-RPC reply, then
 *   the stream ends) whenever the client's `Accept` header includes
 *   `text/event-stream`; when `false` it always answers with a plain JSON body. Either
 *   mode carries the same JSON-RPC response envelope — the choice is purely the wire
 *   framing the Streamable-HTTP spec lets the client negotiate.
 * - `origin` — the shared origin-validation options passed to both the route and session
 *   enforcement sites. Validation is enabled by default: requests without `Origin` pass,
 *   canonical loopback-literal origins pass, and every other present `Origin` must occur
 *   exactly in `origin.origins`. Set `origin.enabled` to `false` only when validation is
 *   delegated upstream; `origins` is ignored in that mode. Both enforcement sites must receive
 *   the same value.
 * - `keepalive` — the SSE liveness options for held-open responses. `interval` defaults to
 *   {@link import('./constants.js').DEFAULT_MCP_KEEPALIVE_INTERVAL}. Keepalives never apply
 *   to unary responses.
 * - `caller` — the synchronous extractor for consumer-asserted caller context already resolved
 *   by front middleware. It runs only for a validated request that will dispatch. Returning
 *   `undefined` omits caller context; a throw propagates.
 */
export interface HTTPHandlerOptions<TState = unknown> {
	readonly stream?: boolean
	/** Requires the session layer's value; `origins` is ignored when `enabled` is `false`. */
	readonly origin?: MCPOriginOptions
	readonly keepalive?: MCPKeepaliveOptions
	readonly caller?: MCPCallerHandler<TState>
}

/**
 * Options for `createMCPRoutes` — the mount path plus the shared POST-handler options.
 * `createMCPRoutes` is stateless; sessions are a separate middleware ({@link
 * import('./middlewares.js').createMCPSession}), composed with `server.use`.
 *
 * @remarks
 * `path` is the request path the single `POST` route answers; it defaults to {@link
 * import('./constants.js').DEFAULT_MCP_PATH} (`'/mcp'`). `GET` / `DELETE` to this path get
 * the spine's automatic `405` unless a {@link import('./middlewares.js').createMCPSession}
 * middleware owning the same path is mounted in front. The remaining options are inherited
 * from {@link HTTPHandlerOptions}.
 */
export interface HTTPTransportOptions<TState = unknown> extends HTTPHandlerOptions<TState> {
	readonly path?: string
}

/**
 * Options for the {@link MCPSession} entity — its folded replay log's capacity and per-event
 * lifetime.
 *
 * @remarks
 * - `capacity` — the maximum number of pushed server→client messages retained for replay
 *   before the oldest is evicted. Omit it for the {@link
 *   import('./constants.js').DEFAULT_MCP_SESSION_CAPACITY} default.
 * - `ttl` — the PER-EVENT idle lifetime in milliseconds: a log entry older than `ttl` is
 *   dropped by the lazy sweep `push` and `replay` run, which bounds how far a reconnecting
 *   client may replay. Omit it for the {@link
 *   import('./constants.js').DEFAULT_MCP_SESSION_TTL} default; a non-positive value means no
 *   entry ever ages out by time.
 * - `clock` — the `() => number` epoch-ms clock the log's lazy TTL sweep reads; defaults to
 *   `Date.now`.
 *
 * The middleware's own knobs — the owned path, the idle-SESSION sweep window, origin
 * validation, and keepalive — live on {@link MCPSessionMiddlewareOptions}. This type's `ttl`
 * and that one's measure different things, which is why they sit on different types.
 */
export interface MCPSessionOptions {
	readonly capacity?: number
	readonly ttl?: number
	readonly clock?: () => number
}

/**
 * Options for `createMCPSession` — the path the session middleware owns, the session idle
 * time-to-live, and the per-session resumable event-log bound.
 *
 * @remarks
 * - `path` — the request path the session middleware owns (must match the `createMCPRoutes`
 *   `path` it fronts); a request to any other path passes straight through. Defaults to
 *   {@link import('./constants.js').DEFAULT_MCP_PATH} (`'/mcp'`).
 * - `ttl` — the session idle lifetime in milliseconds: a session not accessed within `ttl`
 *   is treated as absent and lazily evicted on the next access (no background timer — the
 *   `createRateLimiter` lazy-window idiom). Omit it for sessions that live until an explicit
 *   `DELETE`.
 * - `session` — the knobs forwarded to each minted {@link MCPSession}: `capacity` bounds its
 *   replay log and `ttl` is that log's per-event lifetime. This type's own `ttl` bounds the
 *   session instead. An omitted leaf takes its {@link MCPSessionOptions} default, and an
 *   omitted `session.clock` inherits this type's own `clock`, so one injected clock governs
 *   both the store sweep and the log sweep unless a caller names a different one.
 * - `clock` — the `() => number` epoch-ms clock {@link import('./middlewares.js').createMCPSession}
 *   uses directly for its own session-touch / TTL-sweep bookkeeping; defaults to `Date.now`. The
 *   deterministic clock a TTL test advances explicitly instead of racing a real idle window
 *   against wall-clock. Production never sets it.
 * - `origin` — the same shared origin-validation options supplied to `createMCPRoutes`.
 *   Validation is enabled by default, accepts canonical loopback-literal origins, and rejects
 *   every other present origin outside its exact list before any session is minted. Set
 *   `origin.enabled` to `false` only when validation is delegated upstream; `origins` is ignored
 *   in that mode. Both enforcement sites must receive the same value.
 * - `keepalive` — the SSE liveness options for the held-open resumable response. `interval`
 *   defaults to {@link import('./constants.js').DEFAULT_MCP_KEEPALIVE_INTERVAL}.
 */
export interface MCPSessionMiddlewareOptions {
	readonly path?: string
	readonly ttl?: number
	readonly session?: MCPSessionOptions
	readonly clock?: () => number
	/** Requires the route layer's value; `origins` is ignored when `enabled` is `false`. */
	readonly origin?: MCPOriginOptions
	readonly keepalive?: MCPKeepaliveOptions
	/** Supplies the session table; omission creates an isolated in-memory table. */
	readonly store?: MCPSessionStoreInterface
}

/** Stores negotiated legacy sessions and removes entries at an explicit idle cutoff. */
export interface MCPSessionStoreInterface {
	/** Reads the session associated with an opaque protocol identifier. */
	get(id: string): MCPSessionEntry | undefined
	/** Publishes an entry under the identifier its session owns. */
	set(entry: MCPSessionEntry): void
	/** Removes a session and reports whether its identifier was present. */
	delete(id: string): boolean
	/** Removes every entry last touched at or before the idle cutoff. */
	sweep(cutoff: number): void
}

/**
 * Represents one MCP transport session — the per-session entity a {@link
 * import('./middlewares.js').createMCPSession} middleware owns (the {@link
 * import('./MCPSession.js').MCPSession} entity), carrying the resumable server→client push
 * channel with its bounded replay log folded in.
 *
 * @remarks
 * The application addresses a session through `context.state.session`, the {@link
 * MCPSessionState} slice {@link import('./middlewares.js').createMCPSession} sets. A pushed
 * message with no attached stream is still logged, so a client that connects or reconnects
 * later replays it, and the resumable `GET {path}` handler writes a replay ahead of live
 * pushes.
 */
export interface MCPSessionInterface {
	/** Holds the opaque session id, a `crypto.randomUUID()` value echoed in the `mcp-session-id` header. */
	readonly id: string
	/**
	 * Registers an open server→client SSE stream, a resumable `GET {path}`, so a later pushed
	 * message reaches it.
	 */
	attach(stream: SSEStreamInterface): void
	/** Unregisters a stream — the middleware calls it when the client disconnects. */
	detach(stream: SSEStreamInterface): void
	/**
	 * Appends a message to the folded replay log under a fresh monotone event id, returns that id,
	 * and fans the message out to every attached stream as one `id:`-tagged SSE event.
	 */
	push(message: JSONRPCMessage): string
	/**
	 * Returns every retained log entry strictly after a cursor, in append order; an unknown or
	 * evicted cursor replays nothing.
	 */
	replay(afterId: string): readonly MCPSessionEvent[]
}

/**
 * Declares the `context.state` slice a {@link import('./middlewares.js').createMCPSession}
 * middleware sets on a validated / minted request — a consumer's `TState` extends
 * this so the downstream route handler can read `context.state.session` to `push`
 * a server-initiated message onto the session's resumable stream.
 *
 * @remarks
 * `session` is set on `initialize` (the candidate or resolved live session) and on every validated
 * non-`initialize` `POST` (the resolved one); absent when the request never
 * reached a resolved session (the middleware short-circuits those as a `404`
 * before calling `next`). A refused candidate remains in request state but is never
 * stored or advertised. A live session's response header is returned unchanged.
 */
export interface MCPSessionState {
	readonly session?: MCPSessionInterface
	/** Holds the initialization dispatch response before HTTP framing, used to admit a session. */
	readonly initialization?: JSONRPCResponse
}

/**
 * Represents one entry of an {@link MCPSessionInterface}'s folded replay log — a single pushed
 * {@link JSONRPCMessage} tagged with the monotone event `id` the session assigned and the
 * `timestamp` it was appended at (for the lazy-TTL replay window).
 *
 * @remarks
 * - `id` — the session-assigned, monotonically-increasing event id (a base36 string), the
 *   value a resumable client echoes back as its `Last-Event-ID` to replay from here.
 * - `message` — the server→client {@link JSONRPCMessage} that was pushed.
 * - `timestamp` — the epoch-ms instant the entry was appended, read by the TTL eviction.
 *
 * A plain value record (no behavior) — the unit {@link MCPSessionInterface.replay}
 * returns.
 */
export interface MCPSessionEvent {
	readonly id: string
	readonly message: JSONRPCMessage
	readonly timestamp: number
}

/**
 * Represents the closure store entry a {@link import('./middlewares.js').createMCPSession}
 * middleware keeps per minted session — the live {@link MCPSession} entity plus the epoch-ms
 * instant it was last touched (the lazy-TTL sweep's idle clock, independent of the session's
 * own replay-log TTL).
 *
 * @remarks
 * - `session` — the live {@link MCPSession} entity the store keys by session id.
 * - `touched` — the epoch-ms instant of the last access; the entry is replaced on every
 *   resolved request so the middleware's lazy sweep can evict an idle entry past `ttl`.
 * - `version` — the legacy revision negotiated by the session's initialize request, used
 *   when a later live-session request legitimately omits its protocol header.
 */
export interface MCPSessionEntry {
	readonly session: MCPSession
	readonly touched: number
	/** Holds the legacy revision negotiated when this session was minted. */
	readonly version: MCPVersion
}

/**
 * Options for `createWebSocketServer` — the spine lifecycle the ingress follows, plus where
 * the WebSocket upgrade is accepted and the subprotocol negotiated.
 *
 * @remarks
 * - `emitter` — the emitter of the `@orkestrel/server` spine this handler is registered on
 *   (`server.emitter`). Required: on its `stop` event the handler closes every socket it
 *   still owns with the RFC 6455 close handshake, so the spine's drain settles at once. An
 *   upgraded socket is detached from the connection set the spine's own close walks, so
 *   nothing but the claimant can end it — leave it open and `stop()` spends its whole
 *   `drain` budget and then cuts the connection mid-protocol.
 * - `path` — the request path the upgrade handler claims; defaults to
 *   {@link import('./constants.js').DEFAULT_MCP_PATH} (`'/mcp'`, the same path the HTTP
 *   transport mounts at). A protocol-upgrade request to any other path is declined
 *   (the handler returns `false`, so the spine fans it to the next handler or destroys it).
 * - `subprotocol` — the WebSocket subprotocol selected in the `101` handshake's
 *   `Sec-WebSocket-Protocol`; defaults to {@link import('@orkestrel/mcp').MCP_WEBSOCKET_SUBPROTOCOL}
 *   (`'mcp'`). It is sent only when the client's offer contains that token.
 *
 * Auth / origin policy is deliberately absent: like the HTTP transport, the WebSocket
 * transport is mechanism — compose a guard in front (a `Server.upgrade` handler registered
 * before this one can decline an unauthenticated upgrade).
 */
export interface WebSocketServerOptions {
	readonly emitter: EmitterInterface<ServerEventMap>
	readonly path?: string
	readonly subprotocol?: string
}

/**
 * Options for `createNodeWebSocketClientTransport` — the remote MCP WebSocket endpoint and any
 * extra handshake headers.
 *
 * @remarks
 * - `url` — the absolute URL of the remote server's WebSocket endpoint. Accepts a `ws://` /
 *   `wss://` URL or an `http://` / `https://` one (a `ws(s)` scheme is converted to `http(s)`
 *   for the underlying `node:http(s)` upgrade request; either reaches the same endpoint).
 *   Required.
 * - `headers` — extra request headers merged onto the upgrade `GET` (for example, an `Authorization`
 *   bearer for a guarded server). The transport always sets `Connection: Upgrade`,
 *   `Upgrade: websocket`, a random `Sec-WebSocket-Key`, `Sec-WebSocket-Version: 13`, and
 *   `Sec-WebSocket-Protocol: mcp`; a header supplied here is merged on top.
 *
 * **`headers` exists here and not on the browser face's `{ url, protocols }`, and that
 * divergence is deliberate rather than a lag: the host performs the WebSocket handshake.**
 * This face owns its own `node:http(s)` upgrade request, so it can set any header on it. A
 * page cannot — the native `WebSocket` constructor takes a URL and subprotocols and nothing
 * else — so a `headers` key over there would be an option that silently did nothing. Do not
 * "harmonize" the option shapes.
 */
export interface NodeWebSocketClientTransportOptions extends WebSocketClientTransportOptions {
	readonly headers?: Readonly<Record<string, string>>
}

/**
 * Options for `createStdioClientTransport` — the child process to spawn as a
 * stdio-framed MCP server (newline-delimited JSON-RPC over `stdin`/`stdout`).
 *
 * @remarks
 * - `command` — the executable to spawn (for example, `'node'`, `'./my-mcp-server'`). Required.
 * - `args` — the command-line arguments passed to `command`; defaults to none.
 * - `env` — environment variable overrides merged over the parent `process.env` for the
 *   spawned child (the composed `@orkestrel/process` supervisor's merge semantics): when
 *   omitted the child inherits the full `process.env`, when provided each named key overrides
 *   the inherited value while every unlisted key is still inherited. This transport cannot
 *   replace the inherited environment entirely — the supervisor always merges over the parent.
 * - `delivery` — the bound in milliseconds on one unconfirmed write to the child's `stdin`;
 *   an explicit `0` opts out. Defaults to {@link import('./constants.js').DEFAULT_MCP_DELIVERY}.
 */
export interface StdioClientTransportOptions {
	readonly command: string
	readonly args?: readonly string[]
	readonly env?: Readonly<Record<string, string>>
	/**
	 * Bounds the wait on one unconfirmed `send` write to the child's `stdin`, in milliseconds.
	 *
	 * @remarks
	 * A full pipe is the case this bounds: a live child that never reads its `stdin` leaves the
	 * kernel unable to confirm the write, and the supervisor holds that write open. When the
	 * window elapses the supervisor answers that write `false`, which this transport surfaces as
	 * a rejection, so the caller learns the message did not land instead of waiting on a peer
	 * that will never read it. Default: {@link import('./constants.js').DEFAULT_MCP_DELIVERY}.
	 *
	 * An explicit `0` opts out: the bound is off, and an unconfirmed write stays pending until
	 * the channel faults or teardown settles it. Omission does not opt out here, which is where
	 * this option diverges from the supervisor's own `delivery` on {@link
	 * import('@orkestrel/process').ProcessOptions} — omitted there disables the bound, omitted
	 * here selects the default.
	 *
	 * An out-of-range value surfaces at `start()` rather than at construction. This transport
	 * forwards the value verbatim and adds no validator of its own, so the supervisor's own timer
	 * range is what rejects it, at the moment it spawns the child.
	 */
	readonly delivery?: number
}

/**
 * Declares the contract `createStdioClientTransport` returns — a
 * {@link MCPMessageTransportInterface} that also reports the supervised child's stderr tail, the
 * diagnostic a child that dies at startup leaves behind.
 *
 * @remarks
 * This contract adds `evidence` and changes nothing else: `emitter`, `session`, `duplex`,
 * `start`, `send`, and `close` are the shared client-transport surface, unchanged. It sits here
 * rather than on {@link MCPMessageTransportInterface} because a transport that supervises no child —
 * Streamable HTTP, WebSocket, a `MessagePort` pair — has no such tail, and a member every one
 * of them answers `undefined` to forever is a stdio detail rather than a shared contract. A
 * consumer that widens this value back to {@link MCPMessageTransportInterface}, including by
 * reading `client.transport`, loses the reader and must keep the original reference.
 * Closing ends the child's input, waits up to {@link import('./constants.js').MCP_STDIO_GRACE}
 * for native exit, and then uses the supervisor's bounded termination if the child remains alive.
 * The input flush shares that bound; the supervisor's stream-drain bound follows native exit.
 * A child that exits on input end within the grace receives no termination signal and must end
 * its own child processes on input end; only escalation reaches its process tree. If an
 * `MCPClient` request `timeout` is shorter than the grace and the close outlasts that timeout,
 * `disconnect()` rejects with `MCP transport close timed out after <timeout>ms`. The close keeps
 * running, and a later caller joins it while it remains pending.
 */
export interface StdioClientTransportInterface extends MCPMessageTransportInterface {
	/**
	 * Reports the supervised child's decoded stderr tail — live while a child is held, and the
	 * value captured at that child's end afterwards.
	 *
	 * @remarks
	 * - **Readings.** `undefined` while no child has run and none has been captured — before the
	 *   first `start()`. The live tail while a child is held, which reads `''` from the moment
	 *   that child is spawned until it writes. The captured tail after the child ended, whether
	 *   it exited on its own or `close()` terminated it, and `''` there for a child that ran and
	 *   wrote nothing — an empty tail is a real reading of a silent child, distinct from the
	 *   absent one.
	 * - **Lifetime.** The tail follows the child that produced it. The supervisor freezes it at
	 *   that child's terminal moment — the moment `close()`'s teardown resolves past, and the
	 *   moment the exit that fires this transport's `close` settles at — and this transport keeps
	 *   reading that same child afterwards. The frozen value never moves again, which is what
	 *   makes a late read stable: a detached descendant holding the child's inherited stderr can
	 *   still write bytes after `close()` resolves, and those bytes reach no reading this
	 *   transport reports. The next `start()` replaces the held child, so a replacement never
	 *   reports its predecessor's stderr as current. Lifetimes never overlap: a `start()` issued
	 *   while a `close()` is still tearing down waits for that teardown to report `close` before
	 *   it opens the next one, so an older tail cannot arrive over a newer one however the calls
	 *   interleave. Read the tail before you open a replacement, and read how far it reaches
	 *   inside one `close` emit off the way the lifetime ended. An explicit `close()` still holds
	 *   its teardown barrier while those listeners run, so a `start()` one of them calls parks
	 *   behind it and every later listener reads the ended child's frozen tail. A natural exit
	 *   holds that barrier only across the `error` it reports at that end, so a restart begun
	 *   there parks until `close` has been delivered, while a `close` listener that calls
	 *   `start()` opens the next lifetime itself and replaces the value every listener after it
	 *   would have read.
	 * - **What the close path carries.** The frozen value is what the supervisor had received by
	 *   that terminal moment, not the child's complete output.
	 *   After the input grace expires, Windows ends the tree with `taskkill /F /T`, which nothing
	 *   in the child can intercept: a
	 *   `SIGTERM` handler never runs there, so the bytes it would have written never exist. A
	 *   child that ends on its own closes its stderr first, and that tail is complete.
	 *   Where that moment arrived at the supervisor's `drain` bound rather than at the child's
	 *   own stream close, the tail stops at the cutoff and later diagnostics may have existed;
	 *   the transport emits an `error` naming that lifetime, so a partial tail reads as partial.
	 * - **Bound.** The supervisor keeps the end of the child's raw stderr bytes, at most
	 *   `@orkestrel/process`'s {@link import('@orkestrel/process').PROCESS_EVIDENCE} (2048
	 *   bytes under 0.0.6). A child that writes more than the bound loses its earliest output
	 *   and keeps its last, which is the half that names why it died. The bound counts raw
	 *   bytes before decoding rather than characters, so multibyte output yields fewer
	 *   characters than an ASCII run over the same byte window. The kept bytes never begin
	 *   inside a multibyte sequence: where the cut lands mid-character the start retreats to
	 *   that character's first byte, so the tail decodes without a replacement character and
	 *   can hold a few bytes fewer than the bound.
	 * - **A spawn fault leaves no tail.** A spawn that produced no child wrote no stderr, so
	 *   `evidence` reads `''` for that lifetime. Its cause — the host's `ENOENT` for a command
	 *   that does not resolve — arrives on the `error` event instead.
	 */
	readonly evidence: string | undefined
}

/**
 * Configures one {@link StdioLifetimeInterface}.
 *
 * @remarks
 * - `transport` — the stdio client transport options the lifetime spawns its child from.
 *   Required. The key names the owner of the options, {@link StdioClientTransportOptions}.
 * - `predecessor` — the lifetime this one replaces. Omit it for the first lifetime. The
 *   successor reads the predecessor's `evidence` until its own child exists and, when it closes
 *   before it starts, waits for the predecessor to end.
 *
 * The constructor admits the options bag through `resolveOptionFields` (`requiredOption` and
 * `optionalOption`).
 *
 * @throws {ContractError} From the constructor, when the options bag is refused
 */
export interface StdioLifetimeOptions {
	readonly transport: StdioClientTransportOptions
	readonly predecessor?: StdioLifetimeInterface
}

/**
 * Owns one stdio child, its line reader, and the ordering of its terminal report.
 *
 * @remarks
 * The stdio client transport opens one lifetime per `start`. A lifetime is built over the
 * transport's emitter, which receives every decoded `message` line, the faults the child
 * reports, and exactly one `close`, and over one {@link StdioLifetimeOptions}. `start` spawns the
 * child; `close` ends it. The terminal report — the `error` that flags partial evidence, then
 * `close` — is ordered so `reported` is set exactly when it was delivered, and lifetimes never
 * overlap because a successor waits on its predecessor's `ended`.
 */
export interface StdioLifetimeInterface {
	/** Holds the child's stderr tail, or its predecessor's while no child is held, or `undefined` when neither exists. */
	readonly evidence: string | undefined
	/** Holds the supervised child while this lifetime is running, and `undefined` before `start` and once closing began. */
	readonly child: Supervisor | undefined
	/** Reports whether this lifetime began its terminal teardown, whether through `close` or the child's exit. */
	readonly closed: boolean
	/** Reports whether this lifetime delivered its terminal report. */
	readonly reported: boolean
	/** Settles after the terminal report was delivered and the lifetime ended. */
	readonly ended: Promise<void>
	/** Settles when `start` has spawned the child, or when `close` ended this lifetime before `start`. */
	readonly started: Promise<void>
	/**
	 * Spawns the child and begins forwarding its stdout lines to the emitter's `message` event.
	 *
	 * @remarks
	 * Drops the reference to the predecessor, so a lifetime that started no longer reports its
	 * predecessor's evidence. When this lifetime was already closed before `start`, `start` does
	 * nothing and spawns no child.
	 *
	 * @throws The supervisor's failure to construct the child, such as an invalid `delivery`
	 * bound
	 */
	start(): void
	/**
	 * Ends the child and delivers the terminal report once.
	 *
	 * @remarks
	 * With a child, it ends the child's input, waits up to
	 * {@link import('./constants.js').MCP_STDIO_GRACE} for exit, destroys the child, emits an
	 * `error` when the supervisor's drain bound cut the evidence off, and emits `close`. A repeated
	 * call joins the close already running.
	 *
	 * With no child held — a close before `start` — the lifetime never spawns one afterwards:
	 * - With a `predecessor`, `close` marks `closed` immediately, waits for `predecessor.ended`,
	 *   marks `reported`, and resolves `started` and `ended`. It emits no duplicate `close` event,
	 *   because the predecessor's own terminal report already delivered the one `close`.
	 * - With no `predecessor`, `close` marks `closed`, emits `close` once, marks `reported`, and
	 *   resolves `started` and `ended`.
	 *
	 * @returns Resolves after the terminal report was delivered
	 */
	close(): Promise<void>
}

/**
 * Options for `createStdioServer` — the injectable stdin/stdout streams the server
 * transport reads newline-delimited JSON-RPC requests from and writes responses to.
 *
 * @remarks
 * - `input` — the readable stream carrying newline-delimited JSON-RPC requests;
 *   defaults to `process.stdin`. Injectable for a test double.
 * - `output` — the writable stream newline-delimited JSON-RPC responses are written
 *   to; defaults to `process.stdout`. Injectable for a test double.
 */
export interface StdioServerOptions {
	readonly input?: NodeJS.ReadableStream
	readonly output?: NodeJS.WritableStream
}

/**
 * Arms and tears down the newline-delimited JSON-RPC pump over the {@link StdioServerOptions}
 * stream pair — the stdio ingress handle {@link import('./factories.js').createStdioServer}
 * returns.
 *
 * @remarks
 * The subscriptions are attached, and the release complete, by the time each call returns. One
 * lifetime per handle: the `stop` method ends it permanently, a `start` call issued afterwards
 * arms nothing, and serving again takes a fresh
 * {@link import('./factories.js').createStdioServer} over a live stream pair.
 */
export interface StdioServerInterface {
	/**
	 * Arms the pump: subscribes to `input` and dispatches every complete line through the bound
	 * {@link import('@src/core').MCPDispatcherInterface}, writing each defined response back to
	 * `output`. The pump arms once, so a repeated call attaches nothing further and an inbound
	 * request still draws exactly one reply.
	 */
	start(): void
	/**
	 * Unbinds the pump and closes the transport: removes the listeners the `start` method put on
	 * `input` and `output`, rejects every pending write, and releases `input` so the process can
	 * exit. A repeated call does nothing.
	 */
	stop(): void
}

/**
 * Represents the result of folding one more chunk of raw stdio bytes into a newline-framed
 * buffer — every complete line extracted (newline-terminated in the wire bytes) plus
 * the trailing partial line carried forward as the next `remainder`.
 *
 * @remarks
 * A plain value record (no behavior) {@link import('./helpers.js').extractLines}
 * returns; the caller threads `remainder` back in as the next call's `buffer`.
 */
export interface LineExtraction {
	readonly lines: readonly string[]
	readonly remainder: string
}
