import type {
	JSONRPCError,
	JSONRPCId,
	JSONRPCInvocation,
	JSONRPCMessage,
	JSONRPCNotification,
	JSONRPCRequest,
	JSONRPCResponse,
} from '@orkestrel/jsonrpc'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import type { ContractInterface, JSONValue } from '@orkestrel/contract'
import type { ToolCall, ToolInterface, ToolManagerInterface, ToolResult } from '@orkestrel/tool'

// Wire-modelling types carry protocol field names verbatim. Everywhere the library
// speaks for itself, the repository naming laws bind fully (`identity`, `instructions`,
// `cache.ttl`, `version`, `discover()`, and `era`).

// MCP protocol shapes — the result payloads the dispatch methods return, mapped
// onto the JSON-RPC `result` member.

/**
 * Represents one modern MCP result — the open contract every dated-revision result satisfies.
 *
 * @remarks
 * Transliterates the MCP `2026-07-28` wire protocol `Result` schema (`resultType`, `_meta`),
 * keeping `resultType` verbatim. That schema requires a `resultType` on every modern result and
 * leaves the rest of the object open, so this contract does the same: `resultType` is a string
 * rather than a closed union because the protocol keeps issuing additional ones (`task`
 * alongside `complete` and `input_required`), and the index signature is the schema's own
 * openness rather than a gap in this package's knowledge.
 *
 * Concrete results — {@link MCPCallResult}, {@link MCPDiscoverResult},
 * {@link MCPListResult}, {@link MCPPromptListResult}, {@link MCPPromptGetResult},
 * {@link MCPCompletionResult}, {@link MCPInputResult}, and
 * {@link MCPSubscriptionResult} — stay closed and keep their literal
 * `resultType`, so a caller that knows which method it called still narrows to a
 * literal through that result's guard. Openness lives here, at the arm a server may
 * answer any registered method through, and nowhere else.
 */
export interface MCPResult {
	/**
	 * Names the MCP `2026-07-28` wire protocol `resultType` discriminator (`'complete'`,
	 * `'input_required'`, or a later revision value).
	 */
	readonly resultType: string
	/** Carries open modern protocol metadata, including reserved namespaced keys. */
	readonly _meta?: MCPResultMetaObject
	readonly [key: string]: unknown
}

/**
 * Represents one legacy-era result — the payload of an answer produced by the fixed legacy
 * method switch.
 *
 * @remarks
 * Legacy revisions (`2025-11-25` and `2025-06-18`) have no result-discriminator concept, so a
 * legacy result carries no `resultType` (the discriminator field introduced by the MCP `2026-07-28`
 * wire protocol `Result` schema). That absence is the whole distinction, which is why it is
 * declared `never` rather than optional: an {@link MCPResult} is not assignable
 * here, this type is not assignable to {@link MCPResult}, and
 * `result.resultType === undefined` narrows an `MCPResult | MCPLegacyResult` union to the
 * legacy arm.
 *
 * This arm exists only for the optional legacy server decorator and client transport adapter.
 */
export interface MCPLegacyResult {
	/** Forbids the MCP `2026-07-28` wire protocol `resultType` field; legacy revisions have no result discriminator. */
	readonly resultType?: never
	readonly [key: string]: unknown
}

/** Names a modern protocol revision supported by the bare MCP server. */
export type MCPModernVersion = '2026-07-28'

/** Names a legacy protocol revision supported by the optional legacy decorators. */
export type MCPLegacyVersion = '2025-11-25' | '2025-06-18'

/** Names a protocol revision supported by an MCP package surface. */
export type MCPVersion = MCPModernVersion | MCPLegacyVersion

/**
 * Represents the exact finite JSON metadata carried by MCP `_meta` envelopes.
 *
 * @remarks
 * The `Object` suffix is not a role suffix from the type table — it names the shape.
 * `_meta` is a JSON object whose values are exact JSON, and a reader who sees
 * `MCPMeta` cannot tell that from a key, a string, or an entry. The same holds for
 * {@link MCPResultMetaObject} and {@link MCPSubscriptionResultMetaObject}, which are
 * that object narrowed by one reserved key each.
 */
export type MCPMetaObject = Readonly<Record<string, JSONValue>>

/** Names the dated logging levels accepted by MCP request metadata. */
export type MCPLoggingLevel =
	| 'debug'
	| 'info'
	| 'notice'
	| 'warning'
	| 'error'
	| 'critical'
	| 'alert'
	| 'emergency'

/** Represents the open dated client-capability declaration carried by modern requests. */
export type MCPClientCapabilities = Readonly<Record<string, MCPMetaObject>> & {
	readonly experimental?: Readonly<Record<string, MCPMetaObject>>
	readonly roots?: MCPMetaObject
	readonly sampling?: MCPMetaObject & {
		readonly context?: MCPMetaObject
		readonly tools?: MCPMetaObject
	}
	readonly elicitation?: MCPMetaObject & {
		readonly form?: MCPMetaObject
		readonly url?: MCPMetaObject
	}
	readonly extensions?: Readonly<Record<string, MCPMetaObject>>
}

/** Represents the open dated server-capability declaration returned by discovery. */
export type MCPServerCapabilities = Readonly<Record<string, MCPMetaObject>> & {
	readonly experimental?: Readonly<Record<string, MCPMetaObject>>
	readonly logging?: MCPMetaObject
	readonly completions?: MCPMetaObject
	readonly prompts?: MCPMetaObject & { readonly listChanged?: boolean }
	readonly resources?: MCPMetaObject & {
		readonly subscribe?: boolean
		readonly listChanged?: boolean
	}
	readonly tools?: MCPMetaObject & { readonly listChanged?: boolean }
	readonly extensions?: Readonly<Record<string, MCPMetaObject>>
}

/**
 * Names the wire era selected by an MCP request's structure.
 *
 * @remarks
 * `'modern'` and `'legacy'`, and not the boolean such a union would usually be: this is
 * a genuine protocol discriminant, not a behavioural switch. It names which
 * published wire shape a request took — a fact the request already carries — and it
 * is emitted on {@link MCPServerEventMap}'s `request` event, where an observer logs
 * or partitions by it. A boolean `modern` would publish the same fact under a name
 * that stops being readable the day another era exists.
 */
export type MCPEra = 'modern' | 'legacy'

/** Names the intended recipient of annotated MCP content. */
export type MCPRole = 'user' | 'assistant'

/** Represents the optional audience, importance, and modification hints on MCP content. */
export interface MCPAnnotations {
	readonly audience?: readonly MCPRole[]
	readonly priority?: number
	readonly lastModified?: string
}

/** Represents one sized, themed icon associated with an MCP resource link. */
export type MCPIcon = MCPMetaObject & {
	readonly src: string
	readonly mimeType?: string
	readonly sizes?: readonly string[]
	readonly theme?: 'light' | 'dark'
}

/** Represents a textual MCP content block. */
export interface MCPTextContent {
	readonly type: 'text'
	readonly text: string
	readonly annotations?: MCPAnnotations
	readonly _meta?: MCPMetaObject
}

/** Represents a base64-encoded image MCP content block. */
export interface MCPImageContent {
	readonly type: 'image'
	readonly data: string
	readonly mimeType: string
	readonly annotations?: MCPAnnotations
	readonly _meta?: MCPMetaObject
}

/** Represents a base64-encoded audio MCP content block. */
export interface MCPAudioContent {
	readonly type: 'audio'
	readonly data: string
	readonly mimeType: string
	readonly annotations?: MCPAnnotations
	readonly _meta?: MCPMetaObject
}

/** Represents a link to an MCP resource, including its exact dated-schema metadata. */
export interface MCPResourceLink {
	readonly type: 'resource_link'
	readonly name: string
	readonly title?: string
	readonly icons?: readonly MCPIcon[]
	readonly uri: string
	readonly description?: string
	readonly mimeType?: string
	readonly annotations?: MCPAnnotations
	readonly size?: number
	readonly _meta?: MCPMetaObject
}

/** Represents one resource descriptor advertised by `resources/list`. */
export interface MCPResource {
	readonly uri: string
	readonly name: string
	readonly title?: string
	readonly description?: string
	readonly mimeType?: string
	readonly annotations?: MCPAnnotations
	readonly size?: number
	readonly icons?: readonly MCPIcon[]
	readonly _meta?: MCPMetaObject
}

/**
 * Represents one RFC 6570 resource-template descriptor advertised by `resources/templates/list`.
 *
 * @remarks
 * The `uriTemplate` member is published as a string and forwarded verbatim: this package never
 * parses or expands it, and no RFC 6570 level is implied.
 */
export interface MCPResourceTemplate {
	readonly uriTemplate: string
	readonly name: string
	readonly title?: string
	readonly description?: string
	readonly mimeType?: string
	readonly annotations?: MCPAnnotations
	readonly icons?: readonly MCPIcon[]
	readonly _meta?: MCPMetaObject
}

/** Represents one argument descriptor advertised with an MCP prompt. */
export interface MCPPromptArgument {
	readonly name: string
	readonly title?: string
	readonly description?: string
	readonly required?: boolean
}

/** Represents one prompt descriptor advertised by `prompts/list`. */
export interface MCPPrompt {
	readonly name: string
	readonly title?: string
	readonly description?: string
	readonly arguments?: readonly MCPPromptArgument[]
	readonly icons?: readonly MCPIcon[]
	readonly _meta?: MCPMetaObject
}

/** Represents one user or assistant message returned by `prompts/get`. */
export interface MCPPromptMessage {
	readonly role: 'user' | 'assistant'
	readonly content: MCPContent
}

/** Represents embedded textual resource contents. */
export interface MCPTextResource {
	readonly uri: string
	readonly mimeType?: string
	readonly _meta?: MCPMetaObject
	readonly text: string
}

/** Represents embedded base64-encoded resource contents. */
export interface MCPBlobResource {
	readonly uri: string
	readonly mimeType?: string
	readonly _meta?: MCPMetaObject
	readonly blob: string
}

/**
 * Represents the resource contents returned by `resources/read`.
 *
 * @remarks
 * The wire has no tag field. Presence of `text` or `blob` is the structural
 * discriminator, and each arm forbids the other member so a value can carry exactly one.
 */
export type MCPResourceContents =
	| (MCPTextResource & { readonly blob?: never })
	| (MCPBlobResource & { readonly text?: never })

/** Represents an MCP content block carrying embedded text or blob resource contents. */
export interface MCPEmbeddedResource {
	readonly type: 'resource'
	readonly resource: MCPTextResource | MCPBlobResource
	readonly annotations?: MCPAnnotations
	readonly _meta?: MCPMetaObject
}

/** Represents one exact dated-schema tool content block. */
export type MCPContent =
	| MCPTextContent
	| MCPImageContent
	| MCPAudioContent
	| MCPResourceLink
	| MCPEmbeddedResource

/** Represents a model's request to call one tool, carried inside a sampling completion. */
export interface MCPToolUseContent {
	readonly type: 'tool_use'
	readonly id: string
	readonly name: string
	readonly input: Readonly<Record<string, unknown>>
	readonly _meta?: MCPMetaObject
}

/** Represents one tool's outcome returned to the model, carried in a sampling completion. */
export interface MCPToolResultContent {
	readonly type: 'tool_result'
	readonly toolUseId: string
	readonly content: readonly MCPContent[]
	readonly isError?: boolean
	readonly structuredContent?: JSONValue
	readonly _meta?: MCPMetaObject
}

/**
 * Represents one block a sampling completion may carry.
 *
 * @remarks
 * The dated schema's `SamplingMessageContentBlock`: the text, image, and audio blocks
 * {@link MCPContent} also admits, plus the tool blocks a tool-using model produces. The
 * resource arms of {@link MCPContent} are deliberately absent — the schema leaves them out of
 * a sampling completion.
 */
export type MCPSampleContent =
	| MCPTextContent
	| MCPImageContent
	| MCPAudioContent
	| MCPToolUseContent
	| MCPToolResultContent

/**
 * Represents a `tools/call` result before the modern stamp — the executed tool's output as
 * `content` blocks, with `isError` flagging a tool failure.
 *
 * @remarks
 * The name states the whole distinction: this is the tool-call result without
 * `resultType`, which is the only shape the legacy revision has for one.
 * {@link MCPCallResult} is this payload plus the modern `'complete'` stamp, so
 * stamping is the one difference between the modern and legacy answers to `tools/call`.
 * `MCPServer` produces it before modern stamping, and `MCPLegacy` projects the
 * stamped answer back to this shape.
 *
 * A success carries the tool's value in its serialized form in one `text` content block, and a
 * record value travels unchanged as `structuredContent` beside it, because the specification
 * defines that member as a JSON object. A value-less success omits
 * `structuredContent`. A tool failure (the `success: false` branch the registry
 * isolated) carries its `error` text in `content` and sets `isError: true`, so the
 * model sees the failure as a tool result it can react to rather than a protocol
 * error.
 */
export type MCPUnstampedCallResult = {
	readonly content: readonly MCPContent[]
	/** Holds a successful tool's record value in its original structure; absent for any other value. */
	readonly structuredContent?: Readonly<Record<string, JSONValue>>
	/** Flags a failed tool — its error text is in `content`. */
	readonly isError?: boolean
	/** Carries open modern protocol metadata, including reserved namespaced keys. */
	readonly _meta?: MCPResultMetaObject
}

/** Represents a required complete modern `tools/call` result. */
export type MCPCallResult = MCPUnstampedCallResult & { readonly resultType: 'complete' }

/** Names the primitive value shapes accepted in an MCP form elicitation response. */
export type MCPElicitValue = string | number | boolean | readonly string[]

/** Represents one titled value in a form elicitation's single- or multi-select schema. */
export interface MCPElicitChoice {
	readonly const: string
	readonly title: string
}

/** Represents one restricted single-field schema accepted by MCP form-mode elicitation. */
export type MCPElicitFieldSchema =
	| {
			readonly type: 'boolean'
			readonly title?: string
			readonly description?: string
			readonly default?: boolean
	  }
	| {
			readonly type: 'number' | 'integer'
			readonly title?: string
			readonly description?: string
			readonly minimum?: number
			readonly maximum?: number
			readonly default?: number
	  }
	| {
			readonly type: 'string'
			readonly title?: string
			readonly description?: string
			readonly minLength?: number
			readonly maxLength?: number
			readonly format?: 'uri' | 'email' | 'date' | 'date-time'
			readonly default?: string
	  }
	| {
			readonly type: 'string'
			readonly title?: string
			readonly description?: string
			readonly enum: readonly string[]
			readonly default?: string
	  }
	| {
			readonly type: 'string'
			readonly title?: string
			readonly description?: string
			readonly oneOf: readonly MCPElicitChoice[]
			readonly default?: string
	  }
	| {
			readonly type: 'string'
			readonly title?: string
			readonly description?: string
			readonly enum: readonly string[]
			readonly enumNames: readonly string[]
			readonly default?: string
	  }
	| {
			readonly type: 'array'
			readonly title?: string
			readonly description?: string
			readonly minItems?: number
			readonly maxItems?: number
			readonly default?: readonly string[]
			readonly items:
				| {
						readonly type: 'string'
						readonly enum: readonly string[]
				  }
				| {
						readonly anyOf: readonly MCPElicitChoice[]
				  }
	  }

/** Represents the restricted top-level object schema in a form-mode elicitation request. */
export interface MCPElicitSchema extends Readonly<Record<string, unknown>> {
	readonly $schema?: string
	readonly type: 'object'
	readonly properties: Readonly<Record<string, MCPElicitFieldSchema>>
	readonly required?: readonly string[]
}

/** Represents the parameters of a form-mode `elicitation/create` request. */
export interface MCPElicitForm {
	readonly mode?: 'form'
	readonly message: string
	readonly requestedSchema: MCPElicitSchema
}

/**
 * Represents the parameters of a URL-mode `elicitation/create` request.
 *
 * @remarks
 * A consumer round may compose one, and the client must declare `elicitation.url` to receive it.
 */
export interface MCPElicitURL {
	readonly mode: 'url'
	readonly message: string
	readonly url: string
}

/** Represents the mode-discriminated parameters of an `elicitation/create` request. */
export type MCPElicitParams = MCPElicitForm | MCPElicitURL

/** Represents an embedded MCP request asking the client to elicit input from its operator. */
export interface MCPElicitRequest {
	readonly method: 'elicitation/create'
	readonly params: MCPElicitParams
}

/** Represents the result supplied by a client for one embedded {@link MCPElicitRequest}. */
export interface MCPElicitResult {
	readonly action: 'accept' | 'decline' | 'cancel'
	readonly content?: Readonly<Record<string, MCPElicitValue>>
}

/**
 * Represents one embedded multi-round-trip request.
 *
 * @remarks
 * A consumer composes any of the arms into an {@link MCPInputRound}, and this server
 * issues whichever arms that round carries. The elicitation arm is fully typed because this
 * package issues its schema and enforces the answer against it. The sampling and roots arms
 * keep open parameter records: the dated schema leaves their request bodies to the caller, and
 * narrowing them here would refuse parameters the protocol permits.
 */
export type MCPInputRequest =
	| MCPElicitRequest
	| {
			readonly method: 'sampling/createMessage'
			readonly params: Readonly<Record<string, unknown>>
	  }
	| {
			readonly method: 'roots/list'
			readonly params?: Readonly<Record<string, unknown>>
	  }

/** Represents a consumer-keyed map of embedded requests the client must fulfil. */
export type MCPInputRequestMap = Readonly<Record<string, MCPInputRequest>>

/** Represents one filesystem root a client exposes to a server. */
export interface MCPRoot {
	readonly uri: string
	readonly name?: string
	readonly _meta?: MCPMetaObject
}

/** Represents the client's answer to one embedded `roots/list` request. */
export interface MCPRootResult {
	readonly roots: readonly MCPRoot[]
	readonly _meta?: MCPMetaObject
}

/**
 * Represents the client's answer to one embedded `sampling/createMessage` request.
 *
 * @remarks
 * `content` is the dated schema's own `anyOf`: one {@link MCPSampleContent} block, or an array
 * of them. A tool-using model answers with `tool_use` and `tool_result` blocks, and a model
 * answering in several parts answers with the array, so narrowing this to a single text, image,
 * or audio block would refuse completions the schema permits. `stopReason` is an open string
 * because the schema names `endTurn`, `stopSequence`, `maxTokens`, and `toolUse` while
 * permitting any other value a provider reports.
 */
export interface MCPSampleResult {
	readonly role: 'user' | 'assistant'
	readonly content: MCPSampleContent | readonly MCPSampleContent[]
	readonly model: string
	readonly stopReason?: string
	readonly _meta?: MCPMetaObject
}

/**
 * Represents one client answer to one embedded input request.
 *
 * @remarks
 * The arms are discriminated by their own required members — `action` for an elicitation,
 * `roots` for a roots listing, and `model` beside `role` for a sampling completion — because
 * the protocol gives a response no `method` of its own. The server knows which arm applies
 * from the request it issued under that key, so {@link MCPInputHandler} receives every answer
 * already checked against the question it answers.
 */
export type MCPInputResponse = MCPElicitResult | MCPSampleResult | MCPRootResult

/** Represents a consumer-keyed map of the client's answers to one issued round. */
export type MCPInputResponseMap = Readonly<Record<string, MCPInputResponse>>

/**
 * Represents an incomplete modern result carrying input requests, protected request state,
 * or both.
 *
 * @remarks
 * Transliterates the MCP `2026-07-28` wire protocol `input_required` result schema
 * (`resultType: 'input_required'`, `inputRequests`, `requestState`, `_meta`), keeping those wire
 * field names and the `'input_required'` discriminant verbatim. The union enforces the protocol's
 * at-least-one-of rule at the type boundary: every value has `inputRequests`, `requestState`, or
 * both.
 */
export type MCPInputResult =
	| {
			readonly resultType: 'input_required'
			readonly inputRequests: MCPInputRequestMap
			readonly requestState?: string
			readonly _meta?: MCPResultMetaObject
	  }
	| {
			readonly resultType: 'input_required'
			readonly inputRequests?: MCPInputRequestMap
			readonly requestState: string
			readonly _meta?: MCPResultMetaObject
	  }

/**
 * Represents the integrity-protected payload carried inside an opaque `requestState` token.
 *
 * @remarks
 * `id` is the first round's request id and stays bound across every later round, so a
 * multi-round exchange remains one correlated call rather than a chain whose origin is lost
 * after the second hop. `requests` is the exact round that was issued: it carries the keys the
 * retry must answer and, for a form elicitation, the schema {@link isElicitContent} enforces
 * an accepted answer against — a round that is bound but never enforced buys nothing.
 * `requests` and `expiry` are re-minted every round; `principal`, `id`, `version`, `method`,
 * `name`, and `digest` are the bindings that must not move.
 */
export interface MCPInputState {
	readonly principal: string
	readonly expiry: number
	readonly id: JSONRPCId
	readonly version: string
	readonly method: string
	/** Holds the exact round issued under this state, enforced answer by answer on the retry. */
	readonly requests: MCPInputRequestMap
	readonly name: string
	readonly digest: string
	readonly state?: JSONValue
}

/** Represents the call-in-hand context supplied to an {@link MCPInputHandler}. */
export interface MCPInputContext {
	readonly request: JSONRPCRequest
	readonly name: string
	readonly arguments: Readonly<Record<string, unknown>>
	/** Holds every verified answer to the previous round, under the keys that round assigned. */
	readonly responses?: MCPInputResponseMap
	readonly state?: JSONValue
}

/**
 * Represents one consumer-composed round of embedded requests, before MCP seals its
 * continuation state.
 *
 * @remarks
 * The consumer owns the keys and the request kinds, because the keys are how it correlates
 * each answer and the kinds are what its own policy needs. MCP owns everything protective
 * around the round: the capability gate, the seal, the expiry, and the per-answer check on
 * the retry.
 */
export interface MCPInputRound {
	readonly requests: MCPInputRequestMap
	readonly state?: JSONValue
}

/** Represents the host-neutral integrity and storage port for opaque MRTR continuation state. */
export interface MCPContinuationInterface {
	/** Protects a canonical state string and returns the opaque client carrier. */
	seal(value: string): Promise<string>
	/** Recovers a protected canonical state string, or `undefined` when invalid. */
	open(value: string): Promise<string | undefined>
}

/**
 * Decides whether the current `tools/call` still needs input from the client.
 *
 * @param context - The original call plus every verified answer and state on a retry
 * @param options - The resolved per-request method options
 * @returns The next round to send, or `undefined` to continue into the tool registry
 */
export type MCPInputHandler = (
	context: MCPInputContext,
	options: MCPMethodOptions,
) => MCPInputRound | undefined | Promise<MCPInputRound | undefined>

/**
 * Derives the deployment-authenticated principal bound into signed request state.
 *
 * @param request - The parsed `tools/call` request
 * @param options - The resolved per-request method options
 * @returns The authenticated principal to bind into protected state
 */
export type MCPPrincipalHandler = (
	request: JSONRPCRequest,
	options: MCPMethodOptions,
) => string | Promise<string>

/**
 * Configures the consumer policy for the server's multi-round-trip input mechanism.
 * The injected clock is trusted and must return finite epoch milliseconds.
 */
export interface MCPInputOptions {
	/** Holds the host-neutral integrity/storage port for the opaque continuation carrier. */
	readonly continuation: MCPContinuationInterface
	/**
	 * Supplies epoch milliseconds for continuation expiry checks.
	 * The injected clock is trusted and must return finite epoch milliseconds. Default: `Date.now`.
	 */
	readonly clock?: () => number
	/**
	 * Sets the continuation lifetime in milliseconds; required so MCP never invents an expiry policy.
	 */
	readonly ttl: number
	/** Resolves the authenticated principal for the call in hand. */
	readonly principal: MCPPrincipalHandler
	/** Composes the next round of input requests, including on verified retries. */
	readonly selector: MCPInputHandler
}

/** Represents one official request-scoped progress payload. */
export interface MCPProgress {
	readonly progress: number
	readonly total?: number
	readonly message?: string
}

/**
 * Reports request-scoped progress under backpressure — the reporter supplied to an explicit
 * executor.
 */
export interface MCPProgressInterface {
	/** Reports one finite, strictly increasing progress value and awaits its consumption. */
	report(progress: MCPProgress): Promise<void>
}

/**
 * Represents the owning half of one progress slot — {@link MCPProgressInterface} plus the
 * consuming and stopping the slot's owner performs.
 *
 * @remarks
 * A second interface over one entity because the executor and the owner hold it and they are
 * owed different powers. An executor receives the narrow {@link MCPProgressInterface} through
 * {@link MCPExecutionContext} and can publish and nothing else; the MCP-owned response stream
 * that created the slot holds this one and also drains it and shuts it down. Naming the owner's
 * half is what keeps `take` and `stop` documented as contract rather than as extra surface a
 * class happens to expose.
 *
 * @example
 * ```ts
 * const owner: MCPProgressOwnerInterface = new MCPProgressReporter(id, limits, signal)
 * const notification = await owner.take()
 * owner.stop()
 * ```
 */
export interface MCPProgressOwnerInterface extends MCPProgressInterface {
	/** Takes the next progress notification, waiting for the single producer slot when empty. */
	take(): Promise<JSONRPCNotification>
	/** Stops the reporter permanently, rejects pending work, and detaches its abort listener. */
	stop(): void
}

/**
 * Receives one progress report a peer published for a request this client issued.
 *
 * @remarks
 * The receiving half of {@link MCPProgressInterface}, and deliberately not its mirror:
 * the reporter awaits consumption because a server must not outrun the stream carrying
 * its frames, while a client consuming an already-delivered frame has nothing left to
 * push back on. So this returns `void` — a handler that throws is isolated by nothing
 * and would surface on the client's `error` event, and one that needs to await
 * something owns that lifetime itself.
 *
 * The handler is registered for the lifetime of one request and is released the moment
 * that request settles, whichever way it settles. A frame that arrives afterwards is a
 * late frame for a request nobody is waiting on, and reaches the `notification` event
 * like any other unclaimed server-initiated message.
 */
export type MCPProgressHandler = (progress: MCPProgress) => void

/**
 * Represents the explicit, host-neutral context for one modern tool execution.
 *
 * @remarks
 * The default execution path forwards the request signal and caller to the tool manager.
 * A delegating execution handler forwards `signal` and `caller` itself.
 */
export interface MCPExecutionContext {
	readonly request: JSONRPCRequest
	readonly call: ToolCall
	readonly tools: ToolManagerInterface
	readonly signal: AbortSignal
	readonly caller?: unknown
	readonly progress?: MCPProgressInterface
}

/** Executes one canonical tool call or returns a fully formed complete MCP result. */
export type MCPExecutionHandler = (
	context: MCPExecutionContext,
) => ToolResult | MCPCallResult | Promise<ToolResult | MCPCallResult>

// THE TASKS EXTENSION — a `tools/call` policy, beside the preceding input
// mechanism and execution handler. A TASK is a durable operation that
// OUTLIVES the request that created it: the server answers `resultType: 'task'`
// immediately, and the client comes back for the outcome later.
//
// The extension is the STABLE, immutable snapshot dated 2026-07-28
// (`io.modelcontextprotocol/tasks`), whose generated schema id is
// `https://modelcontextprotocol.io/ext-tasks/2026-07-28/schema.json`. That snapshot is
// fixed, so every type in this family is written against it and a later revision arrives
// as its own dated snapshot rather than as a change to this one.
//
// The whole of it is CONSUMER-OWNED. This package decides one thing — whether the
// call in hand is deferred — and otherwise carries requests to the underlying manager
// and its answers back: `tasks/get` reports a snapshot, `tasks/update` forwards
// responses verbatim, `tasks/cancel` forwards an advisory ask.
// It stores no task, runs no timer, and derives no status, because a durable
// operation outlives the process that answered the request and MCP has no durable
// place to keep one. Read that as the contract it is: everything a task does
// between creation and its terminal status happens somewhere this package cannot
// see, so every obligation the extension states lands on the underlying manager rather
// than on the server.

/**
 * Names the lifecycle state of one durable task.
 *
 * @remarks
 * `completed`, `failed`, and `cancelled` are terminal: a task that reaches one never
 * moves again. `failed` reports that the deferred call could not be executed at all —
 * a JSON-RPC-level failure. A tool that ran and returned an error is `completed`
 * carrying an `isError: true` result, exactly as an inline `tools/call` would answer,
 * because the deferral must not change what the tool's own failure means.
 *
 * `input_required` collides by spelling with {@link MCPInputResult}'s `resultType`
 * and is a different mechanism: that one suspends a live request and resumes through
 * a protected `requestState` on the next `tools/call`, while this one suspends a
 * durable task and resumes through `tasks/update`. Neither spelling is this package's
 * to change — both are on the wire.
 */
export type MCPTaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled'

/**
 * Represents one durable task's wire snapshot — the payload a deferred `tools/call` answers
 * with.
 *
 * @remarks
 * Every field name here is a wire spelling carried verbatim from the extension's
 * schema, so the compound-member prohibition does not reach them; the type name is
 * this library's own. `ttlMs` is `null` — not absent — when the task has no expiry,
 * because the schema distinguishes absence from `null`. `createdAt` and `lastUpdatedAt` are
 * described as ISO 8601 instants, though the generated schema validates only a
 * string, so this package carries whatever the manager produced without reformatting
 * it. `pollIntervalMs` is the manager's hint about how often the client can ask
 * again; a manager that pushes notifications instead omits it.
 */
export type MCPTask = {
	/** Holds the durable handle a later `tasks/get` / `tasks/update` / `tasks/cancel` names. */
	readonly taskId: string
	readonly status: MCPTaskStatus
	/** Carries optional human-readable detail about the current status. */
	readonly statusMessage?: string
	readonly createdAt: string
	readonly lastUpdatedAt: string
	/** Reports the remaining lifetime in milliseconds, or `null` when the task does not expire. */
	readonly ttlMs: number | null
	/** Suggests the milliseconds between polls; absent when the manager suggests none. */
	readonly pollIntervalMs?: number
}

/**
 * Represents one task snapshot together with whatever its status carries — the shape
 * `tasks/get` and a task notification report.
 *
 * @remarks
 * The union is the schema's own: `input_required` carries the requests to answer,
 * `completed` carries the deferred call's result, `failed` carries the JSON-RPC error
 * that ended it, and `working` / `cancelled` carry nothing extra. Narrow on `status`.
 *
 * `result` is an open record rather than an {@link MCPResult} or an
 * {@link MCPCallResult}, because the schema declares it one: a completed task's payload
 * is whatever the deferred method answered, and the extension constrains nothing inside
 * it — not even a `resultType`. Only `tools/call` can be deferred today, and the
 * extension says nothing that fixes the payload to one method forever, so a reader that
 * knows which call it deferred narrows this record with that method's own guard.
 */
export type MCPTaskDetail =
	| (MCPTask & { readonly status: 'working' })
	| (MCPTask & { readonly status: 'input_required'; readonly inputRequests: MCPInputRequestMap })
	| (MCPTask & {
			readonly status: 'completed'
			readonly result: Readonly<Record<string, unknown>>
	  })
	| (MCPTask & { readonly status: 'failed'; readonly error: JSONRPCError })
	| (MCPTask & { readonly status: 'cancelled' })

/**
 * Represents the wire answer to `tasks/get` — one snapshot under the completed-result stamp.
 *
 * @remarks
 * distinct from {@link MCPTaskDetail}, and the distinction is the whole point. A detail is
 * what the consumer's {@link MCPTaskManagerInterface} answers, unstamped, because a durable
 * store knows nothing about the request that read it. This is what a `tasks/get` reply
 * carries: the schema types that reply as the detail intersected with the standard result,
 * so `resultType: 'complete'` is required rather than incidental and a peer that omits it
 * has answered something other than the method's declared result.
 *
 * `complete`, not `task`. Only the creation answer ({@link MCPTaskResult}) carries
 * `resultType: 'task'`; reading a task is an ordinary completed call whose payload happens
 * to be a task.
 */
export type MCPTaskDetailResult = MCPTaskDetail & {
	readonly resultType: 'complete'
	/** Carries open modern protocol metadata, including reserved namespaced keys. */
	readonly _meta?: MCPResultMetaObject
}

/**
 * Represents the parameters of a `notifications/tasks` frame — one snapshot, flat, optionally
 * stamped with the subscription that delivered it.
 *
 * @remarks
 * flat, and that is the schema's shape rather than a choice: the extension types these
 * parameters as the notification envelope intersected with the detail, so every task field
 * sits directly under `params` and no `task` wrapper member exists. Narrow on `status`
 * exactly as with {@link MCPTaskDetail}.
 *
 * The index signature is the envelope's own openness, carried through. `_meta` is optional
 * because the reserved subscription stamp is present only on a frame delivered down a
 * `subscriptions/listen` stream and absent on one delivered any other way — see
 * {@link MCPNotificationMetaObject}.
 */
export type MCPTaskNotificationParams = MCPTaskDetail & {
	/** Carries open notification metadata, including the reserved subscription stamp. */
	readonly _meta?: MCPNotificationMetaObject
	readonly [key: string]: unknown
}

/**
 * Represents one well-formed `notifications/tasks` frame — the notification
 * {@link import('./validators.js').isMCPTaskNotification} admits.
 *
 * @remarks
 * The name of what that guard proves. A consumer reading `notification.params.taskId` off an
 * admitted frame narrows to this type, so the narrowing has a name it can annotate, pass, and
 * return rather than an anonymous intersection re-spelled at each site.
 */
export type MCPTaskNotification = JSONRPCNotification & {
	readonly method: 'notifications/tasks'
	readonly params: MCPTaskNotificationParams
}

/**
 * Represents the modern `tools/call` result announcing that the call became a durable task.
 *
 * @remarks
 * The only result in this package whose `resultType` is `'task'`. It is flat — the
 * task's fields sit beside the discriminator rather than under a `task` member — and
 * it carries no terminal payload, because a task at creation has no
 * outcome yet. The outcome arrives through {@link MCPTaskDetail}.
 */
export type MCPTaskResult = MCPTask & {
	readonly resultType: 'task'
	/** Carries open modern protocol metadata, including reserved namespaced keys. */
	readonly _meta?: MCPResultMetaObject
}

/**
 * Represents the call-in-hand context supplied to an {@link MCPTaskHandler} and to
 * {@link MCPTaskManagerInterface.start}.
 *
 * @remarks
 * It carries no cancellation signal, and that absence is deliberate rather than an
 * omission. The signal on the accompanying {@link MCPMethodOptions} is the request's
 * lifetime, and a deferred request ends the moment its `resultType: 'task'` answer is
 * written — a transport aborts it when the response body flushes. A manager
 * that plumbs `options.signal` into the task's work therefore loses every task it
 * creates, milliseconds after creating it, and the loss looks exactly like a client
 * that disconnected. Use `options.signal` for work that must finish before the
 * answer is written, and give the task's own work a lifetime the manager owns.
 *
 * `call` is the canonical tool call the deferral is standing in for, so a manager
 * needs nothing from `request.params` to run the work; `request` is supplied whole
 * because the deferral decision legitimately reads metadata the call does not carry.
 * `tools` is the same live registry the inline path would have executed against.
 */
export interface MCPTaskContext {
	readonly request: JSONRPCRequest
	readonly call: ToolCall
	readonly tools: ToolManagerInterface
}

/**
 * Represents the consumer-owned durable store behind the Tasks extension — the port this
 * package creates tasks through and reads them back from.
 *
 * @remarks
 * There is deliberately no plural accessor. The extension defines no `tasks/list`, and
 * a port that could enumerate tasks would invite one; the absence is how this contract
 * states the non-goal.
 *
 * {@link task} answers `undefined` for a task that never existed, one whose TTL purged
 * it, and one this caller is not entitled to see. They are indistinguishable on
 * purpose: they all become the same `-32602`, so a `taskId` cannot be probed for
 * existence. A manager that distinguishes them — by throwing for the unauthorized case,
 * say — turns its own store into an enumeration oracle no matter what this package does.
 *
 * Every method receives the resolved per-request options and is expected to
 * authorize the call itself: the extension requires authorization on each task request,
 * and this package has no principal of its own to check one against.
 */
export interface MCPTaskManagerInterface {
	/**
	 * Creates — or returns the existing — durable task for one stable operation key.
	 *
	 * @remarks
	 * The obligations this package cannot enforce, and one consequence a reader can miss:
	 *
	 * - **Durability before return.** The returned task MUST already be retrievable by
	 *   {@link task} when this resolves. This package awaits `start` before it builds the
	 *   answer, which is its whole half of that rule; a manager that resolves before its
	 *   write lands hands the client a `taskId` that a prompt `tasks/get` cannot find.
	 * - **A `taskId` must resist enumeration.** It is a bearer handle over a durable
	 *   operation. Mint it from a cryptographic source; do not derive it from `key`, from
	 *   a counter, or from anything a caller can predict.
	 * - **Deduplicate by key, and scope the key to its principal.** Returning the existing
	 *   task for a repeated key is what makes a retried call idempotent. But a key that is
	 *   not scoped to the caller means two principals submitting the same key receive the
	 *   same task — one principal reading another's work through a handle it merely
	 *   guessed. This package forwards `key` unchanged, exactly as the handler produced
	 *   it, and has no principal to scope it by; the scoping belongs here, or in the
	 *   handler that mints the key.
	 *
	 * @param key - The stable operation key, forwarded unchanged from {@link MCPTaskHandler}
	 * @param context - The call in hand (see {@link MCPTaskContext} — it carries no signal)
	 * @param options - The resolved per-request method options
	 * @returns The durable task, already retrievable by {@link task}
	 */
	start(key: string, context: MCPTaskContext, options: MCPMethodOptions): Promise<MCPTask>
	/**
	 * Reads one task's current snapshot.
	 *
	 * @remarks
	 * every `tasks/*` method runs through here first, not only `tasks/get`. {@link update}
	 * and {@link abort} answer `void`, so neither has a way to say "no such task" and neither
	 * can be the place authorization is decided; this is. Expect one read of the named task
	 * before every update and every cancellation, and expect an `undefined` answer to end that
	 * request before the second call is made.
	 *
	 * @param id - The `taskId` the client asked about
	 * @param options - The resolved per-request method options
	 * @returns The task's detail, or `undefined` when it is unknown, purged, or not this caller's
	 */
	task(id: string, options: MCPMethodOptions): Promise<MCPTaskDetail | undefined>
	/**
	 * Answers the input requests an `input_required` task is waiting on.
	 *
	 * @remarks
	 * Responses are keyed by the request keys the task published. A key the task does not
	 * recognize, or has already been answered, is ignored rather than refused, and a
	 * partial set of answers is acceptable. This package forwards the client's record
	 * verbatim — it holds none of the task's keys, so the ignoring is this method's to do.
	 *
	 * This is the second multi-round-trip mechanism in the package, and it is the weaker one.
	 * The built-in input path binds each round with a sealed `requestState`, an argument digest,
	 * an absolute expiry, and the resolved principal; this path has none of them, because MCP
	 * neither issued the question nor owns the channel it is answered on. Anything equivalent
	 * has to live here: bind each published key to the principal that may answer it, expire
	 * unanswered keys, and treat a response that arrives after the task moved on as stale.
	 *
	 * @param id - The `taskId` the responses belong to
	 * @param responses - The client's answers, keyed by the task's own request keys
	 * @param options - The resolved per-request method options
	 */
	update(
		id: string,
		responses: Readonly<Record<string, unknown>>,
		options: MCPMethodOptions,
	): Promise<void>
	/**
	 * Asks one task to stop.
	 *
	 * @remarks
	 * Cancellation is cooperative: a task that has already finished, or one whose work
	 * cannot be interrupted, may legally reach `completed` after this resolves. The
	 * acknowledgement says the request was accepted, never that the task stopped.
	 *
	 * @param id - The `taskId` to stop
	 * @param options - The resolved per-request method options
	 */
	abort(id: string, options: MCPMethodOptions): Promise<void>
}

/**
 * Decides whether the `tools/call` in hand becomes a durable task.
 *
 * @remarks
 * Deferral is entirely the server's decision. The extension gives a client no flag and
 * no parameter to ask for a task; the client only declares that it can cope with one.
 * So this handler is where the policy lives — long-running tool, queue depth, caller
 * tier, time of day — and it is consulted only for a client that declared the
 * capability on the request in hand.
 *
 * The returned string is the stable operation key the manager deduplicates on: the same
 * logical call must produce the same key, and two different calls must not. Mint it from
 * `options.caller` and the canonical call — never from `call.id`, which is the client's own
 * JSON-RPC request id: a retry of one logical call changes it, so dedup never fires, and
 * two principals whose clients both started counting at 1 collide on it.
 *
 * Returning `undefined` runs the call inline in the ordinary way, which is always a legal
 * answer, and it is the only spelling of that answer. An empty string is not a second one:
 * it cannot identify an operation, so it is refused as `-32603` rather than quietly routed
 * down the inline path where nobody would find it.
 *
 * @param context - The call in hand (see {@link MCPTaskContext} — it carries no signal)
 * @param options - The resolved per-request method options
 * @returns The stable operation key to defer under, or `undefined` to run the call inline
 */
export type MCPTaskHandler = (
	context: MCPTaskContext,
	options: MCPMethodOptions,
) => string | undefined | Promise<string | undefined>

/**
 * Configures the consumer policy for the server's stable Tasks extension.
 *
 * @remarks
 * Supplying this is what turns the extension on: an unconfigured server advertises
 * nothing, defers nothing, and answers the `tasks/*` methods `-32601` — the honest
 * reply from a server that does not implement an optional extension.
 */
export interface MCPTaskOptions {
	/** Holds the durable store the server creates tasks in and reads them back from. */
	readonly tasks: MCPTaskManagerInterface
	/** Decides whether the call in hand is deferred, and under which stable key. */
	readonly deferral: MCPTaskHandler
}

/**
 * Represents one entry of the MCP `tools/list` result with its display metadata and JSON-Schema input.
 *
 * @remarks
 * The wire renaming of a `ToolDefinition`: `name` / `description` carry through,
 * and `parameters` becomes `inputSchema` (the MCP field name). A tool that declares none
 * advertises a closed empty object, so a call that sends a key is refused.
 */
export interface MCPToolDescriptor {
	readonly name: string
	readonly title?: string
	readonly description?: string
	readonly inputSchema: Readonly<Record<string, unknown>>
	readonly annotations?: MCPToolAnnotations
}

/**
 * Holds one `tools/list` entry past the members a client refuses a listing without.
 *
 * @remarks
 * `name` and `inputSchema` are proved, and a present `outputSchema` is a record. Every other
 * member is a remote peer's unread value, typed `unknown` until its own guard runs.
 */
export type MCPListedTool = Readonly<Record<string, unknown>> &
	Pick<MCPToolDescriptor, 'name' | 'inputSchema'>

/**
 * Holds one `tools/list` page a client has read.
 *
 * @remarks
 * `nextCursor` mirrors the wire field: present means the listing continues past this page, and
 * a page that ended with `null` holds none.
 */
export interface MCPToolPage {
	readonly tools: readonly MCPListedTool[]
	readonly nextCursor?: string
}

/**
 * Describes tool hints using the MCP 2026-07-28 specification's wire field names.
 *
 * @remarks
 * These hints describe behavior; they do not authorize execution. The domain projection
 * carries `pure` as `readOnlyHint` and `consequential` as `destructiveHint`.
 */
export interface MCPToolAnnotations {
	readonly title?: string
	readonly readOnlyHint?: boolean
	readonly destructiveHint?: boolean
	readonly idempotentHint?: boolean
	readonly openWorldHint?: boolean
}

/**
 * Names the JSON Schema types an `x-mcp-header` annotation may sit on.
 *
 * @remarks
 * The protocol admits primitives alone, and it splits the JSON Schema number tower: `integer`
 * carries a decimal rendering an HTTP field can hold exactly, while `number` has no
 * interoperable text form and is refused. `object`, `array`, and `null` are refused for the
 * same reason — a header field carries text, not structure.
 */
export type MCPHeaderPrimitive = 'boolean' | 'integer' | 'string'

/**
 * Represents one `x-mcp-header` projection a tool's `inputSchema` declares.
 *
 * @remarks
 * - `name` — the annotation's own value, appended verbatim to {@link MCP_PARAM_PREFIX} to
 *   form the request field name.
 * - `path` — the `properties` keys leading from the `inputSchema` root to the annotated
 *   leaf, which is also the path the call's `arguments` carry the value at.
 * - `primitive` — the leaf's declared type, which fixes the value's text rendering and, for
 *   `integer`, makes the server's comparison numeric rather than textual.
 */
export interface MCPHeaderParameter {
	readonly name: string
	readonly path: readonly string[]
	readonly primitive: MCPHeaderPrimitive
}

/**
 * Represents the cursor parameters shared by every paginated modern list method.
 *
 * @remarks
 * The cursor is opaque to this package, and the consumer's own manager mints it.
 */
export interface MCPPaginationParams {
	/** Holds the opaque cursor returned by the preceding page. */
	readonly cursor?: string
}

/**
 * Represents the cursor result fields shared by every paginated modern list method.
 *
 * @remarks
 * An absent `nextCursor` member means the answered page was the final one.
 */
export interface MCPPaginationResult {
	/** Holds the opaque cursor for the following page; absent when this is the final page. */
	readonly nextCursor?: string
}

/** Represents one consumer-owned page projected by `resources/list`. */
export interface MCPResourcePage extends MCPPaginationResult {
	readonly resources: readonly MCPResource[]
}

/** Represents one consumer-owned page projected by `resources/templates/list`. */
export interface MCPResourceTemplatePage extends MCPPaginationResult {
	readonly resourceTemplates: readonly MCPResourceTemplate[]
}

/** Represents one consumer-owned page projected by `prompts/list`. */
export interface MCPPromptPage extends MCPPaginationResult {
	readonly prompts: readonly MCPPrompt[]
}

/**
 * Represents the parameters `resources/read` accepts — a concrete `uri` plus the optional
 * multi-round continuation carriers.
 *
 * @remarks
 * Transliterates the MCP `2026-07-28` wire protocol `ReadResourceRequestParams` schema (`uri`,
 * `inputResponses`, `requestState`), keeping `inputResponses` and `requestState` verbatim.
 */
export interface MCPResourceReadParams {
	readonly uri: string
	/** Carries client answers transliterated from the MCP `2026-07-28` `inputResponses` wire field. */
	readonly inputResponses?: Readonly<Record<string, unknown>>
	/** Carries the opaque continuation token transliterated from the MCP `2026-07-28` `requestState` wire field. */
	readonly requestState?: string
}

/**
 * Represents the parameters `prompts/get` accepts — a prompt name plus the optional argument
 * values and multi-round continuation carriers.
 *
 * @remarks
 * Transliterates the MCP `2026-07-28` wire protocol `GetPromptRequestParams` schema (`name`,
 * `arguments`, `inputResponses`, `requestState`), keeping `inputResponses` and `requestState`
 * verbatim. Argument values are strings by contract, which is what the prompt wire shape requires.
 */
export interface MCPPromptGetParams {
	readonly name: string
	readonly arguments?: Readonly<Record<string, string>>
	readonly inputResponses?: Readonly<Record<string, unknown>>
	readonly requestState?: string
}

/** Represents the complete cacheable `resources/list` result. */
export type MCPResourceListResult = MCPResourcePage & {
	readonly resultType: 'complete'
	readonly ttlMs: number
	readonly cacheScope: 'public' | 'private'
	readonly _meta?: MCPResultMetaObject
}

/** Represents the complete cacheable `resources/read` result. */
export type MCPResourceReadResult = {
	readonly contents: readonly MCPResourceContents[]
	readonly resultType: 'complete'
	readonly ttlMs: number
	readonly cacheScope: 'public' | 'private'
	readonly _meta?: MCPResultMetaObject
}

/** Represents the complete cacheable `resources/templates/list` result. */
export type MCPResourceTemplateListResult = MCPResourceTemplatePage & {
	readonly resultType: 'complete'
	readonly ttlMs: number
	readonly cacheScope: 'public' | 'private'
	readonly _meta?: MCPResultMetaObject
}

/** Represents the complete cacheable `prompts/list` result. */
export type MCPPromptListResult = MCPPromptPage & {
	readonly resultType: 'complete'
	readonly ttlMs: number
	readonly cacheScope: 'public' | 'private'
	readonly _meta?: MCPResultMetaObject
}

/** Represents the complete, non-cacheable `prompts/get` result. */
export interface MCPPromptGetResult {
	readonly resultType: 'complete'
	readonly description?: string
	readonly messages: readonly MCPPromptMessage[]
	readonly _meta?: MCPResultMetaObject
}

/**
 * Represents the consumer-supplied resource registry port.
 *
 * @remarks
 * MCP owns no storage and no template engine. The host may back this port with memory, a
 * workspace, a database, or any other registry. The list methods carry the shared cursor contract verbatim;
 * `resource` returns `undefined` when the URI does not resolve and may instead return an
 * {@link MCPInputResult} for a modern multi-round interaction.
 */
export interface MCPResourceManagerInterface {
	/**
	 * Reads one resource page.
	 *
	 * @param pagination - The optional opaque cursor
	 * @param options - The resolved per-request options
	 * @returns The advertised resources and optional following-page cursor
	 */
	resources(
		pagination: MCPPaginationParams,
		options: MCPMethodOptions,
	): MCPResourcePage | Promise<MCPResourcePage>
	/**
	 * Reads one concrete resource URI.
	 *
	 * @param params - The URI and optional multi-round response carrier
	 * @param options - The resolved per-request options
	 * @returns Resource contents, an input-required result, or `undefined` when not found
	 */
	resource(
		params: MCPResourceReadParams,
		options: MCPMethodOptions,
	):
		| readonly MCPResourceContents[]
		| MCPInputResult
		| undefined
		| Promise<readonly MCPResourceContents[] | MCPInputResult | undefined>
	/**
	 * Reads one resource-template page.
	 *
	 * @remarks
	 * `uriTemplate` values are RFC 6570 strings. Expansion belongs to the manager that resolves
	 * the later concrete URI; MCP does not expand a template or impose a storage policy.
	 *
	 * @param pagination - The optional opaque cursor
	 * @param options - The resolved per-request options
	 * @returns The advertised templates and optional following-page cursor
	 */
	templates(
		pagination: MCPPaginationParams,
		options: MCPMethodOptions,
	): MCPResourceTemplatePage | Promise<MCPResourceTemplatePage>
}

/**
 * Represents the consumer-supplied prompt registry port.
 *
 * @remarks
 * MCP owns no prompt storage. The host projects one shared-cursor page at a time and resolves
 * a named prompt to its messages, an input-required result, or `undefined` when not found.
 */
export interface MCPPromptManagerInterface {
	/**
	 * Reads one prompt page.
	 *
	 * @param pagination - The optional opaque cursor
	 * @param options - The resolved per-request options
	 * @returns The advertised prompts and optional following-page cursor
	 */
	prompts(
		pagination: MCPPaginationParams,
		options: MCPMethodOptions,
	): MCPPromptPage | Promise<MCPPromptPage>
	/**
	 * Resolves one named prompt.
	 *
	 * @param params - The prompt name, string arguments, and optional multi-round response carrier
	 * @param options - The resolved per-request options
	 * @returns A complete prompt result, an input-required result, or `undefined` when not found
	 */
	prompt(
		params: MCPPromptGetParams,
		options: MCPMethodOptions,
	):
		| MCPPromptGetResult
		| MCPInputResult
		| undefined
		| Promise<MCPPromptGetResult | MCPInputResult | undefined>
}

/** Represents a completion reference to one named prompt. */
export interface MCPPromptReference {
	readonly type: 'ref/prompt'
	readonly name: string
}

/**
 * Represents a completion reference to one resource-template URI descriptor.
 *
 * @remarks
 * The `uri` member may itself be a template, and it is forwarded to the host verbatim.
 */
export interface MCPResourceTemplateReference {
	readonly type: 'ref/resource'
	readonly uri: string
}

/** Represents the prompt or resource-template reference accepted by `completion/complete`. */
export type MCPCompletionReference = MCPPromptReference | MCPResourceTemplateReference

/** Represents the argument fragment being completed. */
export interface MCPCompletionArgument {
	readonly name: string
	readonly value: string
}

/** Holds previously resolved string arguments supplied as completion context. */
export interface MCPCompletionContext {
	readonly arguments?: Readonly<Record<string, string>>
}

/**
 * Represents the parameters `completion/complete` accepts — a reference, the argument fragment
 * being completed, and the optional resolved context.
 */
export interface MCPCompletionParams {
	readonly ref: MCPCompletionReference
	readonly argument: MCPCompletionArgument
	readonly context?: MCPCompletionContext
}

/** Represents one completion candidate set before the protocol's 100-value projection cap. */
export interface MCPCompletion {
	readonly values: readonly string[]
	readonly total?: number
	readonly hasMore?: boolean
}

/**
 * Represents the complete `completion/complete` result.
 *
 * @remarks
 * The candidate set is capped at 100 values, and `hasMore` reads `true` whenever that cap
 * truncated the host's own answer.
 */
export interface MCPCompletionResult {
	readonly resultType: 'complete'
	readonly completion: MCPCompletion
	readonly _meta?: MCPResultMetaObject
}

/**
 * Represents the consumer-supplied completion port for prompt and resource-template arguments.
 *
 * @remarks
 * The host owns reference lookup and template-variable knowledge. MCP forwards the reference
 * verbatim and performs no template parsing or expansion. Returning `undefined` means the
 * referenced prompt or resource template does not exist.
 *
 * This is the port that produces a {@link MCPCompletion}, not the behavioural face of one: the
 * candidate set is the data type, and this contract is the single method a host answers it from.
 */
export interface MCPCompletionInterface {
	/**
	 * Completes one argument against its host-owned reference.
	 *
	 * @param params - The reference, argument fragment, and optional resolved context
	 * @param options - The resolved per-request options
	 * @returns Completion candidates or `undefined` when the reference is not found
	 */
	complete(
		params: MCPCompletionParams,
		options: MCPMethodOptions,
	): MCPCompletion | undefined | Promise<MCPCompletion | undefined>
}

/**
 * Represents the MCP `tools/list` result — tool descriptors plus optional modern result
 * stamps.
 *
 * @remarks
 * The wire field names remain verbatim. A modern result requires `resultType`,
 * `ttlMs`, and `cacheScope`; the unstamped legacy `tools/list` answer is an
 * {@link MCPLegacyResult} instead, so none of them is optional here.
 */
export type MCPListResult = {
	readonly tools: readonly MCPToolDescriptor[]
	readonly resultType: 'complete'
	readonly ttlMs: number
	readonly cacheScope: 'public' | 'private'
	readonly _meta?: MCPResultMetaObject
}

/** Represents the complete dated identity of an MCP server or client. */
export type MCPIdentity = MCPMetaObject & {
	readonly name: string
	readonly version: string
	readonly title?: string
	readonly description?: string
	readonly websiteUrl?: string
	readonly icons?: readonly MCPIcon[]
}

/** Carries open result metadata with the dated reserved server identity field. */
export type MCPResultMetaObject = MCPMetaObject & {
	readonly 'io.modelcontextprotocol/serverInfo'?: MCPIdentity
}

/**
 * Carries open notification metadata with the dated reserved subscription field.
 *
 * @remarks
 * The subscription id is optional here, and that is the schema's own split rather than
 * this package hedging. A frame delivered down a `subscriptions/listen` stream carries the
 * stamp naming the listen request that agreed to it; the same notification delivered any
 * other way carries no stamp, because there is no subscription to name. A required key
 * would refuse a frame the protocol permits.
 *
 * Compare {@link MCPSubscriptionResultMetaObject}, where the same key is required: that one
 * sits on the terminating result of a stream, so a subscription always exists to name.
 */
export type MCPNotificationMetaObject = MCPMetaObject & {
	/**
	 * Holds the JSON-RPC id of the `subscriptions/listen` request whose stream delivered the frame.
	 */
	readonly 'io.modelcontextprotocol/subscriptionId'?: JSONRPCId
}

/**
 * Represents the validated per-request context projected from a modern request's reserved
 * `_meta` keys.
 *
 * @remarks
 * `version` remains a string so a syntactically valid but unsupported revision
 * reaches the dedicated unsupported-version path. `capabilities` is an open wire
 * record; `identity` is optional because client information is recommended but
 * not required.
 */
export interface MCPRequestContext {
	readonly version: string
	readonly capabilities: MCPClientCapabilities
	readonly identity?: MCPIdentity
}

/** Represents the mandatory modern `server/discover` result. */
export type MCPDiscoverResult = {
	readonly supportedVersions: readonly MCPModernVersion[]
	readonly capabilities: MCPServerCapabilities
	readonly resultType: 'complete'
	readonly ttlMs: number
	readonly cacheScope: 'public' | 'private'
	readonly instructions?: string
	readonly _meta?: MCPResultMetaObject
}

/**
 * Names the notification families a client may opt in to on a `subscriptions/listen` stream, including built-in registry changes.
 *
 * @remarks
 * Every key here is a wire spelling, carried verbatim from the dated schema's
 * `params.notifications` object. They are the one place in this file where the
 * compound-key prohibition does not apply, because these strings are not this
 * package's to choose: grouping them into `{ tools: { changed } }` would read better
 * and would speak a protocol no peer implements. The type name is the library's own
 * and takes the `MCP` prefix; the keys are the protocol's and do not change.
 */
export interface MCPSubscriptionFilter {
	/** Receives built-in `notifications/tools/list_changed` from registry add, remove, and clear events. */
	readonly toolsListChanged?: boolean
	/** Receives `notifications/prompts/list_changed` when the server produces it. */
	readonly promptsListChanged?: boolean
	/** Receives `notifications/resources/list_changed` when the server produces it. */
	readonly resourcesListChanged?: boolean
	/** Receives `notifications/resources/updated` for these resource URIs. */
	readonly resourceSubscriptions?: readonly string[]
	/**
	 * Receives `notifications/tasks` for these task identifiers.
	 *
	 * @remarks
	 * The wire placement is `params.notifications.taskIds`, beside `resourceSubscriptions`,
	 * and that placement is this package's reading rather than a settled fact: the Tasks
	 * extension declares the fragment carrying this member without composing it into the
	 * `subscriptions/listen` request, so no source states where the fragment lands. The
	 * spelling itself is the schema's and is carried verbatim under the same wire-key
	 * exemption as its siblings.
	 *
	 * The server honours the member only when a consumer configured both a task manager and
	 * a subscription producer: the manager resolves each requested identifier before the
	 * acknowledgement agrees to it, and the producer is what a transition frame arrives
	 * through. Either one missing leaves nothing to deliver, so the acknowledgement omits
	 * the member. That fact is derived from the configured options at the moment the
	 * listen request is answered; no third flag records it, so it cannot drift from them.
	 */
	readonly taskIds?: readonly string[]
}

/** Declares the consumer-produced notification families, excluding registry-owned tools changes. */
export interface MCPConsumerFilter extends MCPSubscriptionFilter {
	/** Leaves tools changes to the server's registry. */
	readonly toolsListChanged?: false
}

/** Represents the required metadata on a graceful `subscriptions/listen` result. */
export type MCPSubscriptionResultMetaObject = MCPResultMetaObject & {
	/** Holds the JSON-RPC id of the `subscriptions/listen` request whose stream is closing. */
	readonly 'io.modelcontextprotocol/subscriptionId': JSONRPCId
}

/**
 * Represents the terminating result returned when a `subscriptions/listen` stream closes
 * gracefully.
 */
export type MCPSubscriptionResult = {
	readonly resultType: 'complete'
	readonly _meta: MCPSubscriptionResultMetaObject
}

/** Represents a client subscription's owned notifications and graceful terminal result. */
export type MCPSubscriptionStream = AsyncGenerator<
	JSONRPCNotification,
	MCPSubscriptionResult,
	unknown
>

/** Configures the per-subscription cancellation and bounded buffering policy. */
export interface MCPListenOptions {
	/** Aborts the subscription and rejects its pending read with the signal reason. */
	readonly signal: AbortSignal
	/** Bounds the number of delivered frames retained while no read is parked. */
	readonly capacity?: number
}

// THE MODERN METHOD SEAM — the per-request execution options a handler receives,
// the held-open result arms, and the registrable method contract the modern
// dispatch branch runs every method through. `MCPLegacy` keeps the legacy
// revision's fixed method switch outside this server.

/**
 * Represents the per-request execution options every dispatched handler receives.
 *
 * @remarks
 * `caller` is consumer-ASSERTED and never verified. Sessions mint transport identity, not
 * caller identity, and nothing in MCP authenticates this value. This package carries it
 * opaquely without inspecting, validating, or serializing it. A consumer must narrow it with
 * its own total guard and treat absence as unauthenticated.
 */
export interface MCPDispatchOptions {
	/** Aborts when the bound transport can observe that the caller's request has ended. */
	readonly signal?: AbortSignal
	/** Carries consumer-asserted caller context, forwarded opaquely and never protocol-verified. */
	readonly caller?: unknown
}

/**
 * Represents the resolved per-request options one dispatched method receives.
 *
 * @remarks
 * The mirror of {@link MCPDispatchOptions} on the far side of dispatch: a caller may
 * have no signal to offer, but a dispatched method always has one to observe, so
 * `signal` is required here. Dispatch resolves it once, at the single ingress, and
 * supplies the same value to every handler, input, principal, and subscription
 * producer the request reaches — none of them may reinvent a cancellation source or
 * treat absence as a case.
 *
 * Distinct from {@link MCPExecutionContext}, which is scoped to one tool execution
 * and carries the call and registry alongside the signal.
 *
 * The resolved signal is the request's lifetime, not merely the caller's: it aborts when
 * the caller's own signal aborts and when the answer this request produced is finished —
 * a held-open stream that completed, that its consumer returned, or that an owner stopped.
 * A producer parked on an event that will never arrive is woken by exactly that, which is
 * why a custom stream producer observes this signal for its own cleanup instead of
 * relying on the consumer to iterate it to the end.
 *
 * `caller` is consumer-ASSERTED and never verified, and is carried by identity: this
 * package neither inspects, validates, clones, nor serializes it.
 */
export interface MCPMethodOptions {
	/** Aborts when the caller's request ends, or when the answer it produced is finished. */
	readonly signal: AbortSignal
	/** Carries consumer-asserted caller context, forwarded opaquely and never protocol-verified. */
	readonly caller?: unknown
}

/**
 * Gates a legacy `initialize` response on consumer readiness.
 *
 * @remarks
 * Only legacy initialization awaits this hook. An `MCPError` rejection preserves its
 * code, message, and context; another rejection emits `error` and answers `Server error`.
 * Observe `options.signal` to stop when the request ends.
 *
 * @param options - The resolved request lifetime and optional caller context
 * @returns Completion when initialization may answer
 */
export type MCPHandshakeHandler = (options: MCPMethodOptions) => Promise<void>

/**
 * Produces notifications for one honoured `subscriptions/listen` filter.
 *
 * @remarks
 * The producer parks on its own event source while idle. Ending its iterable closes the
 * subscription gracefully when the honoured filter omits the built-in tools family. A
 * subscription honouring that family stays open until failure or signal abort.
 * `options.signal` is the per-request cancellation signal; a producer that needs
 * cancellation observes it directly rather than polling. The server releases the source's
 * iterator with that signal's reason, so a `ReadableStream`-backed producer sees its pending
 * writes reject with the reason the request was aborted with.
 *
 * @param notifications - The requested filter intersected with the server's supported filter
 * @param options - The resolved per-request method options
 * @returns An event-driven source of server notifications
 */
export type MCPSubscriptionHandler = (
	notifications: MCPSubscriptionFilter,
	options: MCPMethodOptions,
) => AsyncIterable<JSONRPCNotification> | Promise<AsyncIterable<JSONRPCNotification>>

/** Configures the server's built-in `subscriptions/listen` method. */
export interface MCPSubscriptionOptions {
	/**
	 * Holds the consumer's supported filter. A malformed filter, and one claiming
	 * `toolsListChanged: true`, are both invalid.
	 */
	readonly notifications: MCPConsumerFilter
	/**
	 * Opens the consumer producer beside the server's built-in tools producer.
	 *
	 * @remarks
	 * The producer advances on the stream's demand. A failure terminates the stream after
	 * the notifications it already produced. Registry changes coalesce while a tools
	 * notification remains unread.
	 */
	readonly producer: MCPSubscriptionHandler
}

/**
 * Represents a held-open modern result: each `yield` is a {@link JSONRPCNotification}; the
 * `return` value is the terminating response.
 *
 * @remarks
 * A stream yields notifications and never requests — the yield type forbids an `id`,
 * so a producer cannot put a call the peer is expected to answer onto a stream that
 * has no way to carry the answer back.
 *
 * Held-open closure is a result in the modern revision, not an out-of-band event, so it
 * arrives where a result arrives — the generator's `return`. Consuming a stream and
 * consuming a unary response therefore end the same way, and a transport narrows a stream
 * from a response at one point (`Symbol.asyncIterator in answer`), at the place that already pumps
 * messages onto the wire. The `TNext` type parameter is stated explicitly because a stream
 * accepts nothing back from its consumer.
 */
export type MCPStream = AsyncGenerator<JSONRPCNotification, JSONRPCResponse, unknown>

/** Mirrors {@link MCPStream} at the string boundary — the same sequence, already serialized. */
export type MCPTextStream = AsyncGenerator<string, string, unknown>

/**
 * Represents a held-open modern result whose cancellation one owner arbitrates — the arm
 * every stream leaving `MCPServer.dispatch` takes.
 *
 * @remarks
 * The generator protocol states what a stream yields and says nothing about who ends one,
 * and a native async generator answers that badly: `return()` and `throw()` queue behind a
 * `next()` the producer has not answered yet, so a consumer walking away from a source
 * parked on an event that will never arrive waits forever for its own cancellation. A
 * controller settles the consumer's read itself, aborts the request's signal before it
 * delegates cleanup to the producer, contains every promise the producer settles late, and
 * makes every closure path idempotent.
 *
 * {@link stop} is the operation the protocol has no member for: end the exchange with no
 * terminal, from an owner that is not the consumer of the iteration — a transport whose
 * connection closed, a pump whose write failed. `return(value)` says "here is the answer";
 * `stop()` says "there will be no answer", and that is exactly the difference a cancelled
 * request and a completed one must not blur.
 *
 * **Ending a controlled exchange is the obligation of whoever is handed it, on every exit —
 * including the exits where nothing was cancelled.** One of these holds a producer, a request
 * lifetime, and (for the built-in `subscriptions/listen`) one of a finite number of live
 * server slots, and a consumer that walks away releases none of them: no signal fires
 * when nobody aborts anything. So an owner releases through {@link stop} or
 * {@link MCPStreamControllerInterface.[Symbol.asyncDispose] | asyncDispose} on the normal
 * return, on a mid-loop throw, and on a transport that closed underneath the pump alike —
 * which is what `await using`, or the `try … finally` that spells it on the supported Node
 * floor, is for.
 *
 * A conforming {@link MCPStreamControllerInterface.[Symbol.asyncDispose] | asyncDispose}
 * releases the producer, request lifetime, and live slot before it may reject. Throwing before
 * release would let a disposal fault mask the pump's original failure while leaking the exchange.
 *
 * There is deliberately no owner of last resort — no finalizer, no timer, no timeout. One
 * would convert a missing obligation into a nondeterministic one and hide the very defect
 * this sentence exists to make visible, and GC timing is not a lifecycle.
 */
export interface MCPStreamControllerInterface extends MCPStream {
	/**
	 * Reads the next notification, or the terminating response that ends the exchange.
	 *
	 * @remarks
	 * At most one read is outstanding against the producer, and a rival read is refused
	 * rather than queued: two live consumers on one held-open answer would split a sequence
	 * neither could reassemble. A read parked on the producer settles the moment the exchange
	 * closes, however long the producer takes to notice.
	 *
	 * @returns The next notification, or the terminal response as the iteration's `return`
	 */
	next(): Promise<IteratorResult<JSONRPCNotification, JSONRPCResponse>>
	/**
	 * Ends the exchange because the consumer already has its answer.
	 *
	 * @param value - The terminal the consumer is ending on
	 * @returns That terminal as the iteration's `return`
	 */
	return(
		value: JSONRPCResponse | PromiseLike<JSONRPCResponse>,
	): Promise<IteratorResult<JSONRPCNotification, JSONRPCResponse>>
	/**
	 * Ends the exchange with a failure the consumer is raising.
	 *
	 * @param error - The failure to end the exchange with
	 * @returns Never — the returned promise always rejects with the supplied failure
	 */
	throw(error: unknown): Promise<IteratorResult<JSONRPCNotification, JSONRPCResponse>>
	/**
	 * Ends the exchange permanently, with no terminal response.
	 *
	 * @remarks
	 * Idempotent, and never a way to deliver an answer: a read parked on the producer
	 * settles with the request's abort reason, a later read settles the same way, and the
	 * producer is signalled through the request's own signal rather than waited on.
	 *
	 * @returns Nothing
	 */
	stop(): void
	/**
	 * Ends the exchange when the scope that owns it exits.
	 *
	 * @remarks
	 * The scoped spelling of {@link stop}, and the member a pump discharges its ownership
	 * through in a `finally` — so the normal return, the mid-loop throw, and the abandoned
	 * exchange all release by the same statement. Idempotent and safe after a terminal: an
	 * exchange that already ended is not reopened by being disposed. If disposal rejects, the
	 * exchange has already been released; a failure may report cleanup, never prevent it.
	 *
	 * @returns Resolves after the exchange has ended
	 */
	[Symbol.asyncDispose](): Promise<void>
}

/**
 * Mirrors {@link MCPStreamControllerInterface} at the string boundary — the same exchange,
 * already serialized.
 *
 * @remarks
 * A translation boundary and nothing more: it serializes each message, and every lifecycle
 * decision — cancellation, abort, closure — ends the controlled typed stream beneath it, so
 * the string face never becomes a second cancellation engine with its own queue to fall
 * behind. `stop()` reaches the typed producer, which is why a transport holding only the
 * serialized arm can still end the exchange it is writing.
 *
 * {@link MCPTextStreamControllerInterface.return} is the one member that narrows rather than
 * passes through, and the narrowing is inherent: it is handed a string, so it has no typed
 * terminal to close the exchange on and never parses one back out of its argument. The typed
 * exchange therefore ends with no terminal while this face answers its own consumer with the
 * supplied text — so a cooperating producer runs its cancellation path here where the typed
 * {@link MCPStreamControllerInterface.return} would have run its normal return.
 *
 * **The ownership obligation is identical and it is not discharged twice.** Whoever is handed
 * this face ends it on every exit, and every closure member here reaches the typed exchange
 * beneath — so releasing the serialized arm releases the producer, the request lifetime, and
 * the live server slot behind it. A serialized pump therefore owns exactly what a typed pump
 * owns, and neither has an owner of last resort to fall back on.
 *
 * A conforming {@link MCPTextStreamControllerInterface.[Symbol.asyncDispose] | asyncDispose}
 * releases the typed producer, request lifetime, and live slot before it may reject. Throwing
 * before delegating would let a disposal fault mask the pump's original failure while leaking
 * the exchange.
 */
export interface MCPTextStreamControllerInterface extends MCPTextStream {
	/**
	 * Reads the next serialized message, or the serialized terminating response.
	 *
	 * @returns The next message as a string, or the terminal as the iteration's `return`
	 */
	next(): Promise<IteratorResult<string, string>>
	/**
	 * Ends the serialized exchange on the text supplied by its consumer.
	 *
	 * @remarks
	 * The typed exchange ends with no terminal: a string is not a {@link JSONRPCResponse}, and
	 * this face never parses one back out of its argument. The supplied text is the answer to
	 * this consumer alone.
	 *
	 * @param value - The serialized terminal the consumer is ending on
	 * @returns That terminal as the iteration's `return`
	 */
	return(value: string | PromiseLike<string>): Promise<IteratorResult<string, string>>
	/**
	 * Ends the serialized exchange with the failure supplied by its consumer.
	 *
	 * @param error - The failure to end the exchange with
	 * @returns Never — the returned promise always rejects with the supplied failure
	 */
	throw(error: unknown): Promise<IteratorResult<string, string>>
	/**
	 * Ends the exchange permanently, with no terminal response, through the typed stream.
	 *
	 * @returns Nothing
	 */
	stop(): void
	/**
	 * Ends the typed exchange when the scope that owns this face exits.
	 *
	 * @remarks
	 * Delegates downward exactly as {@link stop} does, so a pump holding only the serialized
	 * arm still releases the producer and the request lifetime from its `finally`. If disposal
	 * rejects, that release has already completed; a failure may report cleanup, never prevent it.
	 *
	 * @returns Resolves after the typed exchange has ended
	 */
	[Symbol.asyncDispose](): Promise<void>
}

/**
 * Represents one modern method, registered on the seam that dispatches it.
 *
 * @remarks
 * A registered method answers a {@link JSONRPCRequest} — with a terminating
 * {@link JSONRPCResponse}, or by holding the exchange open as an {@link MCPStream}. It is
 * invoked for nothing else: dispatch short-circuits a {@link JSONRPCNotification} before the
 * registry is read, so the notification arm never arrives here and no handler has to narrow
 * one away.
 *
 * The seam is this narrow because the future a wider one was kept for is structurally
 * unavailable. The only client-to-server notification the core protocol defines is
 * `notifications/cancelled`, and a handler acting on one must reach the other request's
 * `AbortController` — which dispatch creates per request, after the notification
 * short-circuit, and publishes to no registry and no member. Admitting a cancellation
 * handler therefore needs a live request-id-to-controller registry — dedicated cross-request
 * server state — before the parameter's width ever becomes the obstacle.
 *
 * Answering is not optional either, and that is a runtime rule as well as a type. A handler
 * resolving `undefined` for a request contradicts `dispatch`'s own overloads and leaves the
 * caller waiting until its deadline, so dispatch contains one as `-32603` plus a single
 * `error` event rather than passing the absence on.
 *
 * `options.signal` is already resolved and always present — what a handler does with it
 * is the handler's decision, never this package's. `options.caller` is consumer-asserted
 * and never verified by this package.
 *
 * @param request - The parsed modern request being dispatched
 * @param options - The resolved per-request method options (see {@link MCPMethodOptions})
 * @returns The terminating response, or a held-open {@link MCPStream}
 */
export type MCPMethodHandler = (
	request: JSONRPCRequest,
	options: MCPMethodOptions,
) => Promise<JSONRPCResponse | MCPStream>

/**
 * Represents the modern method registry an {@link MCPServerInterface} dispatches through —
 * the one seam carrying both the built-in methods and any method a consumer adds.
 *
 * @remarks
 * `server/discover`, `tools/list`, `tools/call`, and `subscriptions/listen` are registered here at construction,
 * so they travel the same path as every later method: there is no second dispatch route
 * and no precedence puzzle. `add` under an existing name replaces that method — a
 * consumer overriding a built-in is an ordinary registration, not a special case. A name
 * with no handler is not an error state to model: {@link method} answers `undefined` and
 * the dispatch branch turns that into `-32601`.
 */
export interface MCPMethodManagerInterface {
	/**
	 * Registers one modern method — replacing any handler already under that name.
	 *
	 * @param name - The JSON-RPC method name to answer (for example, `'tools/call'`)
	 * @param handler - The handler dispatched for that method
	 */
	add(name: string, handler: MCPMethodHandler): void
	/**
	 * Finds the handler registered for one method name.
	 *
	 * @param name - The JSON-RPC method name to resolve
	 * @returns The registered handler, or `undefined` when the method is unregistered
	 */
	method(name: string): MCPMethodHandler | undefined
}

/**
 * Represents the push observation surface of an {@link MCPServerInterface} — the
 * dispatch moments a fire-and-forget observer (logging, tracing) subscribes to
 * through `server.emitter.on`.
 *
 * @remarks
 * `request` fires at the top of every `dispatch` with the method, correlating id
 * (absent for a notification, which has none), and structurally selected wire era, before the
 * method runs — so an observer sees every inbound call. Listener isolation is the emitter's: a
 * listener throw is routed to the emitter's `error` handler (the `error` option),
 * never onto this map, so a buggy observer can never corrupt a dispatch. Declared as
 * a `type` alias so the type-literal satisfies `EventMap` structurally.
 */
export type MCPServerEventMap = {
	/**
	 * Reports that an invocation is being dispatched — its method, correlating id (absent for a
	 * notification), and structural wire era.
	 *
	 * @remarks
	 * Fires ahead of the `_meta` bound check, so an observer sees a call the server is about
	 * to refuse for exceeding its metadata budget exactly as it sees one that passes — an
	 * observation surface that skipped the refused calls could not be used to account for
	 * inbound traffic. Only scalars are reported: nothing read out of the request graph
	 * leaves here, so a listener can never observe a value the ownership seam has not yet
	 * bounded.
	 *
	 * Not every reported invocation arrived from a peer. A modern `tools/call` reaching the
	 * HTTP POST handler (`createMCPPostHandler`) reports the synthetic `tools/list` that
	 * handler dispatches to read the called tool's `x-mcp-header` annotations, ahead of the
	 * call itself. Each carries the reserved id `0`, and one fires per page the handler
	 * walks, up to {@link MCP_LOOKUP_PAGES}. So an observer accounting for inbound traffic
	 * subtracts a `('tools/list', 0, 'modern')` that precedes a `tools/call`, and one
	 * tracing the server's own work keeps it. The id is reserved by convention rather than
	 * enforced: a peer sending its own `tools/list` under id `0` is not told apart here.
	 */
	readonly request: readonly [method: string, id: JSONRPCId | undefined, era: MCPEra]
	/**
	 * Reports an operational fault the server contained — the caught value, exactly once per
	 * fault.
	 *
	 * @remarks
	 * Every fault this server answers with an internal-error response reports here first: a
	 * throwing execution provider, a throwing registered method handler, a throwing
	 * subscription source, a throwing continuation or principal provider, and a transport
	 * fault surfaced while a bound {@link MCPTransportInterface} was piping a reply out (a
	 * `send` throw or rejection from `bindServer`).
	 *
	 * This is the one place a caught detail is legible. The wire answer is detail-free by
	 * construction, so an operator who wants to know why a request failed subscribes here;
	 * a peer never learns it. Payload typed `unknown` because a thrown value is.
	 *
	 * A domain event, distinct from the emitter's own listener-error channel: a listener
	 * that throws while observing this event is routed to the emitter's `error` handler
	 * (the `error` option) and never back onto this map.
	 */
	readonly error: readonly [error: unknown]
}

/** Configures the untrusted-input and live-resource bounds for an MCP server. */
export interface MCPLimitOptions {
	/** Bounds the UTF-8 bytes accepted by the raw string boundary. */
	readonly message?: number
	/** Bounds the serialized UTF-8 bytes accepted in one `_meta` value. */
	readonly metadata?: number
	/**
	 * Bounds the total enumerable keys accepted in one bounded value: one `_meta` value under
	 * `metadata`, and one produced tool-call result under `content`.
	 */
	readonly keys?: number
	/** Bounds the UTF-8 bytes accepted in one protected `requestState`. */
	readonly state?: number
	/** Bounds the serialized UTF-8 bytes accepted from one complete produced tool-call result. */
	readonly content?: number
	/** Bounds the simultaneously live built-in subscription streams. */
	readonly subscriptions?: number
	/** Bounds the nesting depth accepted by bounded JSON values. */
	readonly depth?: number
}

/** Limits applied by {@link isBoundedJSON} to one JSON value. */
export interface MCPJSONLimitOptions {
	/** Bounds the serialized UTF-8 bytes. */
	readonly bytes: number
	/** Bounds the total enumerable keys; omitted when bytes alone bound breadth. */
	readonly keys?: number
	/** Bounds the array/object nesting depth. */
	readonly depth: number
}

/**
 * Options for `createMCPServer` — the server {@link MCPIdentity}, the live
 * {@link ToolManagerInterface} it exposes, optional `instructions`, and the
 * reserved `on` hooks.
 *
 * @remarks
 * `identity` identifies the server in the `initialize` handshake (`serverInfo`).
 * `handshake` is the optional readiness hook that the legacy decorator awaits before
 * answering `initialize`; it receives the request signal and optional caller context.
 * The hook must observe the signal to stop pending work. Other methods do not await it.
 * `tools` is the live registry the server dispatches `tools/list` / `tools/call`
 * over — its `definitions()` advertise the tools and its `execute()` runs a call
 * (the manager already isolates a tool throw into a `success: false` result, so
 * the server adds none). `resources` is the optional consumer-owned registry the
 * modern resource methods project without taking ownership of storage. `prompts`
 * supplies the equivalent prompt registry for `prompts/list` and `prompts/get`.
 * `completion` supplies independent host-owned lookup and candidate generation for
 * `completion/complete`; the server never parses or expands a resource-template URI.
 * `instructions` is the optional human guidance exposed
 * by `server/discover`. `cache` configures the modern cache stamps: `ttl` is the
 * freshness lifetime in milliseconds and `scope` defaults to `'private'`. `on`
 * is the reserved `on` key: initial listeners for the server's
 * {@link MCPServerEventMap}, wired at construction. `input` enables modern
 * `tools/call` multi-round trips: the consumer decides when input is needed and
 * supplies principal/continuation/TTL policy, while MCP assigns the request key and
 * owns the protected wire round trip. `task` enables the stable Tasks extension: the
 * consumer supplies the durable store and the deferral decision, while MCP owns the
 * capability gate and the `resultType: 'task'` answer. `limit` configures the server's
 * untrusted-input and live-subscription bounds; every omitted leaf uses
 * {@link DEFAULT_MCP_LIMITS}.
 */
export interface MCPServerOptions {
	readonly on?: EmitterHooks<MCPServerEventMap>
	/** Holds the emitter's listener-error handler — a listener throw routes here, not to a domain event. */
	readonly error?: EmitterErrorHandler
	readonly identity: MCPIdentity
	/** Holds the optional readiness hook awaited only by legacy initialization. */
	readonly handshake?: MCPHandshakeHandler
	/** Holds the live tool registry the server exposes over `tools/list` / `tools/call`. */
	readonly tools: ToolManagerInterface
	/**
	 * Holds the optional consumer-owned resource registry exposed over the modern resource methods.
	 */
	readonly resources?: MCPResourceManagerInterface
	/** Holds the optional consumer-owned prompt registry exposed over the modern prompt methods. */
	readonly prompts?: MCPPromptManagerInterface
	/** Holds the optional host-owned prompt and resource-template completion provider. */
	readonly completion?: MCPCompletionInterface
	/**
	 * Holds the optional explicit execution policy over the canonical live tool registry.
	 *
	 * @remarks
	 * The default path forwards the request signal and optional caller through
	 * {@link ToolManagerInterface.execute}. An {@link MCPExecutionHandler} receives them on
	 * its {@link MCPExecutionContext}; a delegating handler forwards `signal` and `caller`
	 * to the manager itself. Tool handlers observe the signal to stop their work.
	 *
	 * A handler returning a complete {@link MCPCallResult} is taken at its word: the server
	 * bounds it and re-proves its shape, then sends what the handler composed. Nothing stamps
	 * the `_meta` server identity `buildModernResult` puts on a normalized result, so a handler
	 * whose peer reads that key composes it through `buildModernResult` itself.
	 */
	readonly execution?: MCPExecutionHandler
	/** Holds the optional human guidance exposed by `server/discover`. */
	readonly instructions?: string
	/** Holds the modern cache stamps; omitted values use the protocol-safe defaults. */
	readonly cache?: {
		readonly ttl?: number
		readonly scope?: 'public' | 'private'
	}
	/**
	 * Holds the optional multi-round-trip input mechanism; all continuation and expiry policy is
	 * consumer-supplied.
	 */
	readonly input?: MCPInputOptions
	/**
	 * Holds the optional consumer producer for modern subscriptions. The server supplies the
	 * tools family from its registry independently. The producer advances on stream demand;
	 * a failure terminates the stream after its queued notifications. Registry changes
	 * coalesce while a tools notification remains unread. A consumer filter claiming
	 * `toolsListChanged: true` throws `MCPError` with `JSONRPC_INVALID_PARAMS` at construction.
	 */
	readonly subscription?: MCPSubscriptionOptions
	/**
	 * Holds the optional Tasks extension; the durable store and the deferral decision are
	 * consumer-supplied.
	 *
	 * @remarks
	 * Omitting it leaves every existing path untouched — nothing is advertised, no call is
	 * deferred, and `tasks/*` stays unregistered. The extension is the stable, immutable
	 * snapshot dated 2026-07-28, so the shape this option admits is fixed.
	 */
	readonly task?: MCPTaskOptions
	/** Holds the untrusted-input and live-resource bounds; omitted leaves use bounded defaults. */
	readonly limit?: MCPLimitOptions
}

/** Represents the construction options for the removable legacy protocol decorator. */
export interface MCPLegacyOptions {
	/** Holds the sole dispatcher and execution engine. */
	readonly dispatcher: MCPDispatcherInterface
	/** Holds the identity returned by the legacy `initialize` handshake. */
	readonly identity: MCPIdentity
	/** Holds the optional readiness hook awaited before the initialization result. */
	readonly handshake?: MCPHandshakeHandler
}

/**
 * Represents the minimal transport-facing MCP dispatch surface.
 *
 * @remarks
 * A transport-facing dispatcher needs the resolved message limit and the `dispatch` and
 * `handle` doors. It also shares the server emitter because a binder that owns a message pump has
 * no response channel for a contained transport fault and must report that fault as an event.
 */
export interface MCPDispatcherInterface {
	/** Holds the shared server observation surface, including contained transport faults. */
	readonly emitter: EmitterInterface<MCPServerEventMap>
	/** Holds the resolved bounds the dispatcher enforces. */
	readonly limit: Required<MCPLimitOptions>
	/**
	 * Dispatches a parsed JSON-RPC request.
	 *
	 * @param request - The parsed request
	 * @param options - Optional execution context
	 * @returns The response or a controlled held-open response
	 */
	dispatch(
		request: JSONRPCRequest,
		options?: MCPDispatchOptions,
	): Promise<JSONRPCResponse | MCPStreamControllerInterface>
	/**
	 * Dispatches a parsed JSON-RPC notification.
	 *
	 * @param notification - The parsed notification
	 * @param options - Optional execution context
	 * @returns `undefined`, because notifications receive no response
	 */
	dispatch(notification: JSONRPCNotification, options?: MCPDispatchOptions): Promise<undefined>
	/**
	 * Dispatches an invocation whose arm is not statically known.
	 *
	 * @param invocation - The parsed invocation
	 * @param options - Optional execution context
	 * @returns A response, controlled held-open response, or `undefined`
	 */
	dispatch(
		invocation: JSONRPCInvocation,
		options?: MCPDispatchOptions,
	): Promise<JSONRPCResponse | MCPStreamControllerInterface | undefined>
	/**
	 * Handles a raw JSON-RPC string.
	 *
	 * @param message - The raw message
	 * @param options - Optional execution context
	 * @returns A serialized response, controlled serialized stream, or `undefined`
	 */
	handle(
		message: string,
		options?: MCPDispatchOptions,
	): Promise<string | MCPTextStreamControllerInterface | undefined>
}

/**
 * Dispatches JSON-RPC 2.0 modern requests over a live
 * {@link ToolManagerInterface}, with no transport coupling (a transport layer
 * pumps strings through `handle`).
 *
 * @remarks
 * - **`dispatch` and `handle`.** `dispatch(invocation)` is the typed core: it takes an
 *   already-parsed {@link JSONRPCInvocation}, runs the method, and resolves a
 *   {@link JSONRPCResponse} — or an {@link MCPStream} for a held-open modern method — for
 *   a {@link JSONRPCRequest}, and `undefined` for a {@link JSONRPCNotification}. Its
 *   overloads say exactly that, so a caller dispatching a request never handles an
 *   `undefined` answer and a caller dispatching a notification never handles a response.
 *   `handle(message)` is the string boundary: it `JSON.parse`s the raw message, narrows it
 *   to an invocation, dispatches, and serializes the answer back to a string (or an
 *   {@link MCPTextStream}, the same sequence already serialized) — turning a parse failure
 *   into a `-32700` response and a non-invocation into a `-32600` response, and returning
 *   `undefined` for a notification. Both error envelopes carry `id: null`, except that a
 *   malformed request's `-32600` carries the id it could read.
 * - **One method seam.** Every modern method — the built-in `server/discover` /
 *   `tools/list` / `tools/call` / `subscriptions/listen` and configured resource methods
 *   included — is registered on `methods` and dispatched
 *   from it, so a method added later travels the identical path and an unregistered one
 *   still answers `-32601`.
 * - **Provider-agnostic.** Imports only core siblings; it speaks JSON-RPC + the
 *   tool registry, with no HTTP, no model, and no backend coupling.
 * - **Observable.** The owned `emitter` ({@link MCPServerEventMap}) fires
 *   `request` per dispatch; the emitter isolates a listener throw and routes it to its
 *   `error` handler (the `error` option), never the dispatch.
 */
export interface MCPServerInterface extends MCPDispatcherInterface {
	readonly identity: MCPIdentity
	/** Holds the readiness hook consumed by the legacy decorator. */
	readonly handshake: MCPHandshakeHandler | undefined
	/** Holds the modern method registry this server dispatches through (built-ins included). */
	readonly methods: MCPMethodManagerInterface
	/**
	 * Holds the bounds this server actually enforces — every leaf resolved, none optional.
	 *
	 * @remarks
	 * Derived from {@link MCPServerOptions.limit} at construction and stored nowhere else, so
	 * it cannot drift from the value the boundary checks read. It is published because the
	 * code in front of the server needs the same number: a binder that decodes an inbound
	 * message before handing it on must refuse at the byte the server would have refused at,
	 * and the alternative — a second configured copy of one bound, on the binder's own options
	 * — is a second number that will disagree the first time either is changed.
	 */
	readonly limit: Required<MCPLimitOptions>
	/**
	 * Dispatches an already-parsed request — runs its method and resolves its answer.
	 *
	 * @remarks
	 * A held-open modern method answers with a controlled stream instead of a response:
	 * narrow a stream from a response with `Symbol.asyncIterator in answer`. Whatever the method
	 * produced, what leaves here is an {@link MCPStreamControllerInterface} — dispatch is
	 * the one wrapping seam — so a caller may end the exchange promptly without waiting on
	 * the producer. `options` is optional, so a caller that cannot abort never
	 * supplies one; dispatch resolves the signal every method observes.
	 *
	 * @param request - The parsed JSON-RPC request to dispatch
	 * @param options - Per-request execution options (see {@link MCPDispatchOptions})
	 * @returns The response, or a held-open {@link MCPStreamControllerInterface}
	 */
	dispatch(
		request: JSONRPCRequest,
		options?: MCPDispatchOptions,
	): Promise<JSONRPCResponse | MCPStreamControllerInterface>
	/**
	 * Dispatches an already-parsed notification — runs its method and answers nothing.
	 *
	 * @param notification - The parsed JSON-RPC notification to dispatch
	 * @param options - Per-request execution options (see {@link MCPDispatchOptions})
	 * @returns `undefined` — a notification never receives a reply
	 */
	dispatch(notification: JSONRPCNotification, options?: MCPDispatchOptions): Promise<undefined>
	/**
	 * Dispatches an already-parsed invocation whose arm is not statically known.
	 *
	 * @remarks
	 * The union arm a transport uses when it has narrowed a message no further than
	 * {@link JSONRPCInvocation}. A value that is not structurally an invocation at
	 * runtime — which only a caller defeating these types can produce — answers a
	 * `-32600` error response with no `id`.
	 *
	 * @param invocation - The parsed JSON-RPC invocation to dispatch
	 * @param options - Per-request execution options (see {@link MCPDispatchOptions})
	 * @returns The response, a held-open {@link MCPStreamControllerInterface}, or `undefined` for a notification
	 */
	dispatch(
		invocation: JSONRPCInvocation,
		options?: MCPDispatchOptions,
	): Promise<JSONRPCResponse | MCPStreamControllerInterface | undefined>
	/**
	 * Handles a raw message string — parses it, dispatches it, and serializes the answer.
	 *
	 * @remarks
	 * A `JSON.parse` failure resolves a serialized `-32700` (Parse error) response;
	 * a parsed value that is not a valid invocation resolves a serialized `-32600`
	 * (Invalid Request) response — each with `id: null` for an id it could not read, while a
	 * malformed request carrying a readable id is answered under that id;
	 * a notification resolves `undefined` (no response). A
	 * held-open method resolves an {@link MCPTextStreamControllerInterface} — the controlled
	 * typed stream's mirror, already serialized — so a transport writes each message with no
	 * second parse and can still end the exchange it is writing.
	 *
	 * The vague-verb prohibition (`process`, `handle`) governs standalone helpers,
	 * which carry no entity to supply their object. Here the entity does: `server.handle`
	 * reads as "the server handles this message", and it is the string-boundary twin of
	 * {@link dispatch} — one verb per entry point, the same act at the typed and string levels.
	 *
	 * @param message - The raw JSON-RPC message string
	 * @param options - Per-request execution options (see {@link MCPDispatchOptions})
	 * @returns The serialized response string, an {@link MCPTextStreamControllerInterface}, or `undefined` for a notification
	 */
	handle(
		message: string,
		options?: MCPDispatchOptions,
	): Promise<string | MCPTextStreamControllerInterface | undefined>
}

// MCP TRANSPORT PORT — the environment-agnostic duplex message channel an
// environment face hands the pure engine (`bindServer` / `bindClient` in
// `./helpers.js`). Framing (WS frames, SSE events, stdio lines, `postMessage`
// payloads) is entirely the transport's concern; parsing and validation of the
// JSON-RPC string it carries remain entirely the core's.

/**
 * Represents a duplex message channel an environment face provides to the pure engine — the
 * one port `bindServer` and `bindClient` (`./helpers.js`) pipe an
 * {@link MCPServerInterface} / {@link MCPClientInterface} over.
 *
 * @remarks
 * Messages are already-serialized JSON-RPC strings; the transport owns framing
 * (a WS text frame, an SSE `data:` event, a newline-terminated stdio line, a
 * `postMessage` payload) and never parses the string itself. `listen` and
 * `closed` each register the single handler for their event — a second call
 * replaces the first (matching the emitter-free, minimal-surface carrier idiom
 * `bindServer` / `bindClient` themselves rely on), not an additive subscription
 * list.
 *
 * `closed` reads as an adjective where the naming law asks for a verb, and it is
 * kept: it is a registrar for the port's terminal event, paired with `listen` for
 * the other one, and no verb states that without lying. `close()` is already taken
 * by the imperative on the following line, `end`/`stop` would read as a second way to
 * close, and `onClose` is the `on`-prefixed shape the rules reject outright. The
 * shape that would need no such name is an emitter, which this port deliberately
 * refuses — a carrier this thin is implemented by hand at every host, and one
 * replaceable handler per event is the whole point of it.
 */
export interface MCPTransportInterface {
	/** Delivers one outbound JSON-RPC message (already serialized). */
	readonly send: (message: string) => void | Promise<void>
	/** Registers the single inbound-message handler — a second call replaces the first. */
	readonly listen: (handler: (message: string) => void) => void
	/** Registers the single closed handler — a second call replaces the first. */
	readonly closed: (handler: () => void) => void
	/** Closes the underlying channel. */
	readonly close: () => void | Promise<void>
}

// MCP client (the egress side) — the mirror of the server, split the same way: a
// transport-agnostic {@link MCPClientInterface} that drives a remote MCP server
// (`initialize` / `tools/list` / `tools/call`) over an injected {@link
// MCPMessageTransportInterface}, exposing each remote tool as a local {@link
// ToolInterface} an agent can run. The transport speaks only the JSON-RPC wire (a
// concrete one — the HTTP transport — lives one layer out in `src/server/mcp`,
// mirroring the server's core-vs-HTTP split); the client owns the request↔response
// correlation, the per-request deadline, and the tool mapping, with no transport
// coupling.

/**
 * Lists the observable events of a {@link MCPMessageTransportInterface} — the moments the
 * {@link MCPClientInterface} (and any tracer) subscribes to through `transport.emitter.on`.
 *
 * @remarks
 * - `message` — a JSON-RPC message arrived from the remote server (a response the
 *   client correlates to a pending request by `id`, or a server-initiated
 *   notification). The transport decodes the wire bytes (a JSON body or an SSE
 *   `data:` event) and emits the parsed {@link JSONRPCMessage}.
 * - `close` — the transport's connection ended (a stream closed, `close()` ran).
 * - `error` — a transport-level fault (a malformed message, a network error); the
 *   payload is typed `unknown`. This is a domain event, distinct from the emitter's
 *   own listener-error channel: a listener throw is routed to the emitter's `error` handler
 *   (the `error` option), never onto this map. Declared as a `type` alias so the
 *   type-literal satisfies `EventMap` structurally.
 */
export type MCPMessageTransportEventMap = {
	/** Reports that a JSON-RPC message arrived from the remote server (a response, or a notification). */
	readonly message: readonly [message: JSONRPCMessage]
	/** Reports that the transport's connection ended. */
	readonly close: readonly []
	/** Reports a transport-level fault — the caught error (typed `unknown`). */
	readonly error: readonly [error: unknown]
}

/**
 * Pumps JSON-RPC messages to a peer and surfaces received messages on its `emitter`'s
 * `message` event, with no knowledge of the protocol role on either side — a
 * transport-agnostic MCP message carrier.
 *
 * @remarks
 * A client hands the transport one {@link JSONRPCMessage} through `send`, and the
 * transport delivers each decoded reply through the `message` event. Server bridges
 * use the same carrier for bidirectional WebSocket and stdio channels. The minimal surface is a
 * `start` (open the connection / arm any reader), `send` (write one message),
 * and `close` (tear down). `session` exposes a server-assigned session id after a
 * stateful transport has one (`undefined` for the stateless v1) — reserved for the
 * later sessions tier. Concrete transports live in the browser and server environments;
 * the in-process loopback transport in the tests implements the same contract.
 */
export interface MCPMessageTransportInterface {
	readonly emitter: EmitterInterface<MCPMessageTransportEventMap>
	/** Holds a server-assigned session id after a stateful transport has one; `undefined` otherwise. */
	readonly session: string | undefined
	/**
	 * Reports whether this carrier accepts a client-initiated notification — one written with
	 * no `id`, which no response will ever answer.
	 *
	 * @remarks
	 * The transport states it because only the transport knows it, and getting it wrong is
	 * invisible: `send` accepts any {@link JSONRPCMessage}, so a carrier with no
	 * client→server notification channel will happily write one and drop it silently.
	 *
	 * `true` for a genuinely bidirectional channel — a WebSocket, a stdio pipe pair, an
	 * in-process duplex port — where a frame the client writes at any moment reaches the
	 * peer. `false` for a request/response carrier such as Streamable HTTP: the dated
	 * revision defines no client-to-server notification over it, and the cancellation
	 * signal there is closing the response stream rather than a frame. A `false` carrier
	 * is not a degraded one — it has its own signal — so the client withholds the frame
	 * rather than writing one nothing will read.
	 */
	readonly duplex: boolean
	/**
	 * Opens the transport — establishes the connection and arms any reply reader.
	 *
	 * @remarks
	 * A `start` that rejects must first release whatever it had already acquired. The
	 * {@link MCPClientInterface} claims a connection only after `start` resolves, so a rejection
	 * leaves it holding an error and no claim: a socket, session, or reader the transport opened
	 * before failing is reachable by nothing the client can call, and no client-side mechanism can
	 * be added that would reach it.
	 *
	 * @returns Resolves after the transport is ready to `send`
	 */
	start(): Promise<void>
	/**
	 * Sends one JSON-RPC message to the remote server.
	 *
	 * @remarks
	 * Each decoded reply is surfaced on the `emitter`'s `message` event — `send`
	 * itself resolves after the message has been written (and, for a request/response
	 * transport, its synchronous reply emitted), not when a logical response arrives;
	 * the {@link MCPClientInterface} awaits the response through its `id` correlation.
	 *
	 * A `send` that fails must fail by rejecting, never by throwing synchronously. The
	 * {@link MCPClientInterface} registers the write inside the same promise executor that
	 * records the request's pending entry, so a synchronous throw leaves no promise for that
	 * registration to attach to: the entry set one statement earlier is never settled, and a
	 * later abort writes `notifications/cancelled` naming a request the write never delivered.
	 * An `async send` satisfies this by construction, which is why every transport this package
	 * ships declares one; a non-`async` implementation returns a rejected promise instead of
	 * throwing. The client cannot enforce this from its side — the throw and the write are
	 * indistinguishable to it — so it is stated here, on the contract that owns it.
	 *
	 * A transport whose channel confirms the write rejects on its failure. A transport whose
	 * exchange reports through the emitter resolves. A transport whose channel cannot confirm a
	 * write answers a closed channel from its own state, and each states which in its own
	 * remarks.
	 *
	 * @param message - The message to write to the wire
	 * @returns Resolves after the message has been sent, and rejects — never throws — when the
	 * write fails
	 */
	send(message: JSONRPCMessage): Promise<void>
	/**
	 * Closes the transport — ends the connection and releases resources.
	 *
	 * @remarks
	 * A `close` must settle, and its settlements mean different things to its caller: resolving
	 * says the connection ended, rejecting says it did not. The
	 * {@link MCPClientInterface}'s only other bound is a deadline, which reports that the shutdown
	 * did not answer and never that it did not happen — so a `close` that resolves or rejects hours
	 * late still decides the outcome, and one that never settles leaves the connection owed for the
	 * client's life. `close` is never called twice concurrently for one connection: a caller that
	 * gave up waiting joins the `close` still running rather than issuing another. It is called
	 * again after an earlier `close` rejected, because a rejected close ended nothing.
	 *
	 * `close` is idempotent: a call on a transport an earlier `close` already ended resolves
	 * without emitting `close` again and without releasing anything a second time. Idempotence
	 * bounds one closed lifetime rather than the object — a transport that reopens on `start`
	 * arms itself there, and its next `close` ends that connection and emits once for it.
	 *
	 * @returns Resolves after the transport is closed
	 */
	close(): Promise<void>
}

/**
 * Describes the options every WebSocket client transport shares — the remote MCP server's
 * WebSocket endpoint.
 *
 * @remarks
 * `url` — the absolute `ws://` / `wss://` (or `http://` / `https://`) URL of the remote server's
 * WebSocket endpoint. Required. Each environment extends this shape with the handshake control
 * its host exposes: `BrowserWebSocketClientTransportOptions` (`@orkestrel/mcp/browser`) adds
 * `protocols`, and `NodeWebSocketClientTransportOptions` (`@orkestrel/mcp/server`) adds `headers`.
 */
export interface WebSocketClientTransportOptions {
	readonly url: string
}

/**
 * Options for `createHTTPClientTransport` — the remote MCP server's URL and any extra
 * request headers.
 *
 * @remarks
 * - `url` — the absolute URL of the remote server's Streamable-HTTP endpoint (the
 *   `POST` target every JSON-RPC message is written to, for example,
 *   `http://localhost:3000/mcp`). Required.
 * - `headers` — extra request headers merged onto every `POST` (for example, an
 *   `Authorization` bearer for a guarded server). The transport always sets
 *   `content-type: application/json` and an `Accept` of both `application/json` and
 *   `text/event-stream` (so the server may answer with either framing); a key supplied
 *   here is merged on top.
 * - `fetch` — the `fetch` implementation to issue each `POST` with; defaults to
 *   `globalThis.fetch` bound to `globalThis`. Injectable for a test double or a non-global
 *   `fetch`.
 * - `timeout` — an optional per-request timeout in milliseconds; when set, each
 *   `fetch` call composes that deadline with the transport's own close through
 *   `AbortSignal.any([close, AbortSignal.timeout(timeout)])`, so whichever fires first
 *   ends the request. Omit for no transport-level deadline; the close signal is passed
 *   either way.
 */
export interface HTTPClientTransportOptions {
	readonly url: string
	readonly headers?: Readonly<Record<string, string>>
	readonly fetch?: typeof fetch
	readonly timeout?: number
}

/**
 * Options for the explicit legacy client transport adapter.
 *
 * @remarks
 * - `identity` — the client identity sent through the legacy `clientInfo` field. Defaults to the
 *   package client identity.
 * - `capabilities` — the legacy handshake capability record. Defaults to an empty record.
 * - `version` — an optional exact legacy handshake revision. Absence offers the newest supported
 *   legacy revision and accepts the supported revision the peer selects.
 * - `timeout` — the legacy handshake, handshake-write, and forwarded-request deadline in
 *   milliseconds. Default:
 *   {@link import('./constants.js').DEFAULT_MCP_REQUEST_TIMEOUT}.
 *
 * The adapter reserves JSON-RPC wire id `0` for its handshake while `start()` is waiting for
 * the peer. Do not send unrelated id-`0` traffic through the wrapped transport in that window.
 */
export interface MCPLegacyClientTransportOptions {
	/** Holds the client identity sent during the legacy handshake. */
	readonly identity?: MCPIdentity
	/** Holds the client capabilities sent during the legacy handshake. */
	readonly capabilities?: MCPClientCapabilities
	/** Names the exact legacy revision to request and require. */
	readonly version?: MCPLegacyVersion
	/** Sets the legacy handshake and forwarded-request deadline in milliseconds. */
	readonly timeout?: number
}

/**
 * Represents the push observation surface of an {@link MCPClientInterface} — the moments a
 * fire-and-forget observer (logging, tracing) subscribes to through `client.emitter.on`.
 *
 * @remarks
 * - `connect` — modern revision negotiation completed through `server/discover`, and the client
 *   is connected. A legacy transport adapter presents this same modern boundary after completing
 *   its own handshake.
 * - `disconnect` — the connection this client had announced ended (every pending request
 *   rejected, and the connection it owned on the transport closed — or that close faulted or
 *   timed out, which rejects the `disconnect` caller rather than withholding this event).
 * - `notification` — a server-initiated JSON-RPC notification arrived — forwarded for the
 *   consumer to react to (for example, a `notifications/tools/list_changed`). A
 *   `notifications/progress` frame claimed by an in-flight request's progress handler is
 *   delivered there instead, and a response correlating to nothing pending is discarded
 *   rather than forwarded here, because it answers a request that has already settled.
 * - `error` — a client-level fault surfaced for observation (typed `unknown`). This is
 *   a domain event, distinct from the emitter's own listener-error channel: a listener throw
 *   is routed to the emitter's `error` handler (the `error` option), never onto this map.
 *   Declared as a `type` alias so the literal satisfies `EventMap`.
 */
export type MCPClientEventMap = {
	/** Reports that era negotiation completed — the client is connected. */
	readonly connect: readonly []
	/** Reports that the client disconnected — pending requests rejected, the connection it owned closed or its close failed. */
	readonly disconnect: readonly []
	/** Reports that a server-initiated notification arrived (not a response to a pending request). */
	readonly notification: readonly [message: JSONRPCMessage]
	/** Reports a client-level fault surfaced for observation (typed `unknown`). */
	readonly error: readonly [error: unknown]
}

/**
 * Options for `createMCPClient` — the {@link MCPMessageTransportInterface} to drive, the
 * optional client {@link MCPIdentity}, the per-request `timeout`, and the reserved
 * `on` hooks.
 *
 * @remarks
 * - `transport` — the carrier the client drives a remote MCP server over (required;
 *   a concrete one from `src/server/mcp`, or an in-process loopback). The bare client negotiates
 *   the modern revision through `server/discover`; wrap the carrier with
 *   {@link import('./factories.js').createMCPLegacyClientTransport} for a legacy peer.
 * - `identity` — identifies the client in modern request metadata; defaults to
 *   {@link import('./constants.js').DEFAULT_MCP_CLIENT_NAME} /
 *   {@link import('./constants.js').DEFAULT_MCP_CLIENT_VERSION}.
 * - `capabilities` — the open client-capability record carried by every modern
 *   request; defaults to an empty record.
 * - `version` — an optional modern protocol pin; absence lets `server/discover` negotiate.
 * - `timeout` — the per-request deadline in milliseconds: a `server/discover` / `tools/list` /
 *   `tools/call` that the server does not answer within it rejects (the pending
 *   request is settled by an `AbortSignal.timeout(timeout)` deadline — never a raw
 *   `setTimeout`). The same deadline bounds the client's wait on the transport's `close`, so a
 *   shutdown the transport accepts and never answers rejects its caller instead of wedging the
 *   client — which makes a short `timeout` a short shutdown grace as well as a short request
 *   deadline. Defaults to {@link import('./constants.js').DEFAULT_MCP_REQUEST_TIMEOUT}.
 * - `on` — the reserved `on` key: initial listeners for the client's
 *   {@link MCPClientEventMap}, wired at construction.
 */
export interface MCPClientOptions {
	readonly on?: EmitterHooks<MCPClientEventMap>
	/** Holds the emitter's listener-error handler — a listener throw routes here, not to a domain event. */
	readonly error?: EmitterErrorHandler
	readonly transport: MCPMessageTransportInterface
	readonly identity?: MCPIdentity
	/** Holds the open client-capability record carried by modern requests. */
	readonly capabilities?: MCPClientCapabilities
	/**
	 * Pins an optional exact modern protocol revision; absence permits modern negotiation. A defined
	 * pin must match the peer's discovery advertisement. An unsupported runtime value throws an
	 * {@link MCPError} synchronously during construction.
	 */
	readonly version?: MCPModernVersion
	/** Sets the per-request deadline in milliseconds (default {@link import('./constants.js').DEFAULT_MCP_REQUEST_TIMEOUT}). */
	readonly timeout?: number
}

/**
 * Configures per-call policy and continuation data for one remote `tools/call`.
 *
 * @remarks
 * Each option lives for exactly one request:
 *
 * - `signal` cancels that request and nothing else. It never closes the connection, never
 *   reaches a durable task the call may have become, and never asks the peer to undo work
 *   already done — cancellation is advisory in MCP, so the peer may finish anyway and the
 *   caller stops waiting. A signal that is already aborted refuses the call before
 *   anything is written, so no request the peer would have to be told about is ever issued.
 * - `progress` receives each `notifications/progress` frame the peer publishes for this
 *   request. Supplying it is what stamps the request's progress token, so a peer only
 *   reports where a caller is listening.
 * - `input` carries one input-required retry. `responses` is required; `state` is optional
 *   because a peer may issue a round with no `requestState` to return, and the client sends
 *   the `requestState` parameter exactly when a state is supplied. The retry must repeat the
 *   original `name` and byte-identical `arguments`; the client maps the leaves to the
 *   top-level `requestState` and `inputResponses` parameters.
 *
 * No option survives the call: the continuation data is placed only on that request, and when
 * the request settles — answered, refused, timed out, aborted, or drained by a `disconnect` —
 * the signal listener is removed and the progress handler is dropped in the same step.
 */
export interface MCPCallOptions {
	/** Cancels this one in-flight request; an already-aborted signal refuses it unsent. */
	readonly signal?: AbortSignal
	/** Receives this request's progress frames; supplying it stamps the progress token. */
	readonly progress?: MCPProgressHandler
	/** Carries the responses, and any protected state, for one input-required retry. */
	readonly input?: {
		readonly state?: string
		readonly responses: Readonly<Record<string, unknown>>
	}
}

/**
 * Represents what one remote `tools/call` answered — the arms the dated protocol permits.
 *
 * @remarks
 * Projects the MCP `2026-07-28` wire protocol `CallToolResult` / `resultType` outcome arms
 * (`'complete'`, `'task'`, and `'input_required'` through {@link MCPTaskResult} and
 * {@link MCPInputResult}), keeping `resultType` and those wire discriminants verbatim.
 * The peer chooses the arm, so the caller narrows on `resultType`:
 *
 * - `'complete'` — the call finished. `value` is the tool's own value: the peer's
 *   object `structuredContent` when it sent one (the tool's value in its original structure),
 *   and otherwise the concatenated `text` blocks parsed as JSON, falling back to the raw
 *   text. A tool failure never reaches this arm — `isError: true` throws, so an agent's
 *   {@link ToolManagerInterface} isolates a remote failure exactly as it does a local one.
 * - {@link MCPTaskResult} — the server deferred the call into a durable task. The request
 *   is over and the work is not; the outcome arrives later through the task's own methods.
 * - {@link MCPInputResult} — the call needs another round trip before it can finish.
 *
 * An unknown `resultType` is refused rather than surfaced: this union is what the client
 * can carry, and an arm it cannot name is one it cannot hand a caller safely.
 */
export type MCPCallOutcome =
	| {
			readonly resultType: 'complete'
			/** Holds the remote tool's value — its `structuredContent`, or its parsed text. */
			readonly value: unknown
	  }
	| MCPTaskResult
	| MCPInputResult

/**
 * Issues one correlated JSON-RPC request and awaits the peer's result.
 *
 * @remarks
 * The door an {@link MCPTaskClientInterface} reaches the wire through, and the whole of what
 * it is given: a method name, that method's parameters, and the deadline the request carries
 * (`undefined` waits on the peer indefinitely). An {@link MCPClientInterface} supplies its own
 * correlated-request path here, so a task read travels the exact channel `call` and `tools`
 * travel — one id space, one pending table, one drain on `disconnect`.
 *
 * It resolves the peer's `result` unvalidated, because validating it is the caller's job and
 * every caller wants a different shape. It rejects with an
 * {@link import('./errors.js').MCPError} for an error response, and with an ordinary `Error`
 * for a deadline, an abort, or a transport write that failed.
 *
 * @param method - The JSON-RPC method to issue
 * @param params - That method's parameters, or `undefined` to send none
 * @param deadline - Milliseconds to wait for the answer, or `undefined` for no bound
 * @returns The peer's `result` payload, unvalidated
 */
export type MCPRequestFunction = (
	method: string,
	params: Readonly<Record<string, unknown>> | undefined,
	deadline: number | undefined,
) => Promise<unknown>

/**
 * Represents the construction options for an {@link MCPTaskClientInterface}.
 *
 * @remarks
 * `request` is the correlated-request door (see {@link MCPRequestFunction}); an
 * {@link MCPClientInterface} hands over its own. `timeout` is the deadline every task request
 * carries, and omitting it leaves them unbounded — the same policy the issuing client applies
 * to its own calls, stated here because this client does not read the other one's options.
 */
export interface MCPTaskClientOptions {
	/** Holds the correlated-request door every task request is issued through. */
	readonly request: MCPRequestFunction
	/** Sets the deadline each task request carries; omitted waits on the peer indefinitely. */
	readonly timeout?: number
}

/**
 * Reads, answers, and stops a durable task the peer created — the client half of the stable
 * Tasks extension.
 *
 * @remarks
 * The mirror of {@link MCPTaskManagerInterface} minus `start`, because creating a task is
 * never the client's decision: the extension gives a client no flag and no parameter to ask
 * for one, and a task exists only because the server deferred a `tools/call` it received. The
 * methods that remain are the `tasks/*` methods on the wire.
 *
 * There is deliberately no plural accessor, for the same reason the server-side port has none:
 * the extension defines no `tasks/list`, and an accessor that could enumerate tasks would
 * invite one. The absence is how this contract states that.
 *
 * **This package ships no polling loop, and that is a design position rather than an
 * omission.** A task snapshot carries `pollIntervalMs` — a manager's hint about how often to
 * ask again — and this package carries that datum untouched and supplies the one-shot read
 * beside it. It supplies no timer, no scheduler, no terminal-await helper, and no cache,
 * because it has no durable place to keep a task, no way to know when the application still
 * cares, and no lifetime to hang a timer on that outlives the request. Schedule the reads
 * yourself, or wait for the peer to push. A task notification the server stamped for a
 * subscription is claimed by the `listen` stream that asked for it and does not re-emit
 * through the `MCPClientEventMap` `notification` event, so a subscribed consumer reads its
 * transitions from the stream it opened; an unstamped notification arrives on that event at
 * no added mechanism.
 *
 * Every method authorizes on the peer's side, so a task belonging to another principal is
 * indistinguishable from one that never existed and one whose TTL purged it — each is
 * the same `-32602`, deliberately.
 */
export interface MCPTaskClientInterface {
	/**
	 * Reads one durable task's current snapshot.
	 *
	 * @remarks
	 * rejects rather than answering `undefined` for a task it cannot read. The peer's refusal
	 * is byte-identical across a task that never existed, one whose TTL purged it, and one this
	 * caller is not entitled to see — that indistinguishability is the extension's whole
	 * anti-enumeration property — so manufacturing a lookup-miss here would mean matching on
	 * the peer's message text and publishing a difference the peer refused to publish.
	 *
	 * The peer's payload is carried verbatim after it proves well-formed. A modern result's own
	 * `resultType: 'complete'` and `_meta` stamps therefore ride along on the snapshot, because
	 * rebuilding the object to drop them would also drop the unrecognized members this
	 * package deliberately preserves.
	 *
	 * @param id - The `taskId` to read
	 * @returns That task's detail, narrowed by its `status`
	 * @throws MCPError when the peer refuses the read or answers something that is not a task
	 *
	 * @example
	 * ```ts
	 * const detail = await client.tasks.task(taskId)
	 * if (detail.status === 'completed') use(detail.result)
	 * ```
	 */
	task(id: string): Promise<MCPTaskDetail>
	/**
	 * Answers the input requests an `input_required` task is waiting on.
	 *
	 * @remarks
	 * The responses are keyed by the request keys the task itself published, and they travel
	 * verbatim: a key the task does not recognize, or has already answered, is the manager's to
	 * ignore rather than this client's to refuse. A partial set of answers is legal.
	 *
	 * @param id - The `taskId` the responses belong to
	 * @param responses - The answers, keyed by the task's own request keys
	 * @returns Nothing — the peer acknowledges, and the task's next snapshot reports the effect
	 * @throws MCPError when the peer refuses the update
	 *
	 * @example
	 * ```ts
	 * await client.tasks.update(taskId, { approval: { action: 'accept' } })
	 * ```
	 */
	update(id: string, responses: Readonly<Record<string, unknown>>): Promise<void>
	/**
	 * Asks one durable task to stop.
	 *
	 * @remarks
	 * advisory, exactly like the server-side port it mirrors: the acknowledgement reports that
	 * the request was accepted, never that the task stopped, and a task whose work cannot be
	 * interrupted may legally reach `completed` afterwards. Read the task again to learn what
	 * happened.
	 *
	 * This is a different mechanism from `call`'s `options.signal`, which withdraws one caller
	 * from one in-flight request and never reaches a task. A call that already answered
	 * `resultType: 'task'` is a request that is over; only this method reaches the work it left
	 * behind.
	 *
	 * @param id - The `taskId` to stop
	 * @returns Nothing — the peer acknowledges the ask
	 * @throws MCPError when the peer refuses the cancellation
	 *
	 * @example
	 * ```ts
	 * await client.tasks.abort(taskId)
	 * ```
	 */
	abort(id: string): Promise<void>
}

/**
 * Connects to a remote MCP server over any injected {@link MCPMessageTransportInterface},
 * negotiates the modern wire revision, and exposes the server's tools as local
 * {@link ToolInterface}s an agent can run.
 *
 * @remarks
 * - **The mirror of {@link MCPServerInterface}.** Where the server dispatches requests
 *   over a tool registry, the client issues them over a transport: `connect` negotiates through
 *   `server/discover`. A legacy peer requires an explicit
 *   {@link MCPLegacyClientTransportOptions legacy transport adapter}; the bare client refuses a
 *   peer that does not speak the modern era and names that adapter.
 *   The negotiated revision is exposed through `version`; `tools()` lists
 *   the remote tools and wraps each as a local {@link ToolInterface} whose `execute`
 *   calls back through `call`; `call(name, args)` runs a remote `tools/call` and reports
 *   the arm the peer answered with — a value, a durable task, or a request for more input
 *   (a remote tool failure — `isError: true` — throws locally, so the agent's
 *   {@link ToolManagerInterface} isolates it into a `success: false` result exactly like a
 *   local throw). A wrapped tool has no way to hand an agent a deferred answer, so a
 *   non-`'complete'` arm throws there instead.
 * - **Per-request cancellation.** `call`'s `options.signal` cancels one in-flight request:
 *   it rejects locally on every carrier, and additionally writes `notifications/cancelled`
 *   where the transport declares itself {@link MCPMessageTransportInterface.duplex}. It
 *   never cancels the connection, and never a durable task — a call that already answered
 *   `resultType: 'task'` is a request that is over. Cancellation is advisory, so a
 *   response arriving after the abort is discarded rather than raised.
 * - **Durable tasks, no schedule.** `tasks` ({@link MCPTaskClientInterface}) reads, answers,
 *   and stops a task the peer deferred a call into. It carries the peer's `pollIntervalMs`
 *   datum and supplies the one-shot read; it starts no timer and keeps no cache, so a client
 *   left alone after a `resultType: 'task'` answer writes nothing until its consumer asks.
 * - **Request↔response correlation.** Every request is tagged with a monotonic numeric
 *   `id`; the client subscribes to the transport's `message` event and resolves /
 *   rejects the matching pending request by that `id`. A server-initiated message is
 *   surfaced on `notification` — except a `notifications/progress` frame naming a request
 *   whose caller supplied a progress handler, which goes to that handler instead. A
 *   response whose id matches nothing pending is discarded: the request it answers has
 *   already settled, by its deadline, by an abort, or by a disconnect, and the protocol
 *   says to ignore it rather than surface it as something a caller might act on.
 * - **Per-request deadline.** A request carrying a deadline races an
 *   `AbortSignal.timeout(timeout)`: a server that never replies rejects that pending
 *   request after the deadline fires. The initial discovery probe and every public request use a
 *   deadline. An omitted `timeout` selects {@link DEFAULT_MCP_REQUEST_TIMEOUT}; an explicit
 *   timeout applies that deadline to the probe. The client's
 *   wait on the transport's `close` carries that same deadline, because it is the one wait neither
 *   the pending-request drain nor a request deadline can reach; the deadline ends the wait,
 *   not the close, so a retry joins that close rather than issuing a second one.
 * - **Transport-agnostic.** Imports only core siblings — JSON-RPC + the tool vocabulary
 *   + the timeout primitive — with no HTTP and no model; the concrete transport is
 *   injected. Wire fields are narrowed with the contract guards (no `as`).
 * - **Observable.** The owned `emitter` fires `connect` / `disconnect` /
 *   `notification` / `error`; the emitter isolates a listener throw and routes it to its
 *   `error` handler (the `error` option), never the client.
 */
export interface MCPClientInterface {
	readonly emitter: EmitterInterface<MCPClientEventMap>
	/** Reports whether modern revision negotiation has completed and the client is connected. */
	readonly connected: boolean
	/** Holds the negotiated protocol revision, or `undefined` while disconnected. */
	readonly version: MCPModernVersion | undefined
	/** Holds the injected transport the client drives the remote server over. */
	readonly transport: MCPMessageTransportInterface
	/**
	 * Holds the stable Tasks extension's client half — reading, answering, and stopping a durable
	 * task.
	 *
	 * @remarks
	 * Always present, because the `tasks/*` methods are ordinary requests a client may
	 * issue at any time; whether they succeed is the peer's decision, and a server that did not
	 * configure the extension answers each of them `-32601`. Nothing here is advertised, cached, or
	 * polled — see {@link MCPTaskClientInterface} for why the schedule stays the consumer's.
	 */
	readonly tasks: MCPTaskClientInterface
	/**
	 * Connects to the remote server — opens a connection on the transport and negotiates the
	 * modern wire revision.
	 *
	 * @remarks
	 * Idempotent — a second `connect` while already connected is a no-op, and one issued
	 * while the current attempt is in flight joins that attempt and returns its outcome
	 * instead of opening a second connection. One issued while a {@link disconnect} is closing
	 * waits for that close first; one issued while an attempt that a {@link disconnect}
	 * superseded is still unwinding outwaits it, because that attempt may still owe the close
	 * of a connection it opened, and then opens the next connection or joins whichever caller
	 * reached it first. One issued while a close is still owed — an earlier `close` having failed,
	 * or having outrun its deadline without ever confirming that the connection ended — closes that
	 * connection first, joining a close still running rather than issuing a second one, and rejects
	 * with the fault if that close fails or goes unanswered again; so the transport is never opened
	 * beside a connection no path has closed. The client probes `server/discover`; an explicit legacy
	 * transport adapter owns any `initialize` handshake and presents a modern discovery result.
	 * On success {@link version} contains a supported revision and the `connect` event
	 * fires. Whichever side owns the open connection closes it when the attempt rejects — the
	 * attempt itself, or the {@link disconnect} that superseded it — and a `close` that fails, or
	 * that the client stops waiting for, returns that connection to the client's ownership, so a
	 * later `connect` or {@link disconnect} can still reach it. Only the transport settles that
	 * ownership: a retained `close` that resolves later discharges it, and one that rejects later
	 * leaves it owed and closable again.
	 *
	 * @returns Resolves after this attempt's handshake completes — the attempt's outcome, not
	 * the client's state when the caller resumes, which a racing {@link disconnect} can
	 * already have cleared
	 */
	connect(): Promise<void>
	/**
	 * Discovers a modern server's supported revisions and capabilities.
	 *
	 * @remarks
	 * The request carries the modern per-request metadata stamp. Unknown revisions in
	 * the peer's advertisement are ignored because {@link MCPDiscoverResult} exposes
	 * only revisions this client can negotiate. It carries the configured request deadline;
	 * omitting `timeout` selects {@link DEFAULT_MCP_REQUEST_TIMEOUT}.
	 *
	 * @returns The validated modern discovery result
	 */
	discover(): Promise<MCPDiscoverResult>
	/**
	 * Disconnects from the remote server — rejects every pending request and closes the
	 * connection this client opened on its transport.
	 *
	 * @remarks
	 * Idempotent — one issued while another is closing joins it and returns that outcome, and
	 * one issued with nothing connected, no attempt in flight, and no connection left open by a
	 * failed close does nothing. A `disconnect`
	 * awaited during an in-flight {@link connect} supersedes that attempt instead of waiting
	 * for it: the superseded `connect` rejects rather than resolving. The pending-request drain
	 * rejects its discovery request, and the request deadline bounds its wait on close.
	 * An attempt still suspended inside the transport's `start` settles only when that
	 * `start` does, because nothing here bounds the opening step. It closes the connection the
	 * client owns when it runs, and closes nothing for an attempt still inside the transport's
	 * `start` — that attempt owns nothing yet and closes what it opens itself. The transport's
	 * `close` carries the per-request deadline on the wait, so a shutdown the transport accepts and
	 * never answers rejects instead of holding this caller and every later {@link connect} — while
	 * that close itself keeps running, because the deadline only ends this client's waiting. A `close`
	 * that faults or goes unanswered rejects this call and leaves the connection owned, so the next
	 * `disconnect` — or the next {@link connect}, which refuses to open while a close is owed —
	 * settles it again: joining the close still running when there is one, issuing a fresh `close`
	 * when the last one rejected, rather than stranding a connection no path can reach or shutting
	 * one connection down twice. {@link connected} is
	 * cleared before the teardown suspends, so it is never true after `disconnect` resolves,
	 * and {@link version} becomes `undefined` with it. The `disconnect` event fires only where
	 * this client had announced `connect`, so an attempt torn down before that announcement
	 * ends silently, and a failed `close` does not withhold it.
	 *
	 * @returns Resolves after the teardown has finished and any connection it owned is closed;
	 * rejects with the fault when that close failed or never returned
	 */
	disconnect(): Promise<void>
	/**
	 * Lists the remote server's tools, each wrapped as a local {@link ToolInterface}
	 * whose `execute` runs the remote `tools/call` through {@link call}.
	 *
	 * @remarks
	 * Runs `tools/list` and maps each descriptor: `name` (narrowed to a string),
	 * `title`, `description`, `inputSchema` → `parameters`, and the mapped annotation hints.
	 * The wrapped handler forwards its context signal into {@link call}. The result is a
	 * snapshot; fetch it again to refresh an agent's {@link ToolManagerInterface}.
	 * A summary authored on the remote tool replaces its advertised description, so the
	 * separate summary and full description cannot be recovered from this wire view.
	 * A wrapped tool enforces the remote `inputSchema` locally through the lenient
	 * `schemaToShape` conversion on its first `execute`, so a schema the conversion cannot read
	 * widens rather than refuses, and the remote server stays the authority on what remains.
	 *
	 * The listing is complete or refused. It follows `nextCursor` for up to
	 * {@link MCP_LIST_PAGES} pages, reads a `null` or empty cursor as the end, and throws an
	 * `MCPError` for a page it cannot read, for a cursor it has already followed, and for a listing
	 * that still carries a cursor on the last page it reads.
	 *
	 * @returns The remote tools as local {@link ToolInterface}s, in server order
	 */
	tools(): Promise<readonly ToolInterface[]>
	/**
	 * Listens for the remote server's matching subscription notifications.
	 *
	 * @param notifications - The requested filter, or `undefined` for an empty filter
	 * @param options - Required cancellation and optional queue-capacity policy
	 * @returns The acknowledgement and matching notifications, with the graceful result on closure
	 */
	listen(
		notifications: MCPSubscriptionFilter | undefined,
		options: MCPListenOptions,
	): MCPSubscriptionStream
	/**
	 * Calls a remote tool by name — runs `tools/call` and reports which permitted arm
	 * the peer answered with.
	 *
	 * @remarks
	 * The answer is an {@link MCPCallOutcome} because the peer, not the caller, decides
	 * whether the call finished: a modern server may defer it into a durable task or ask
	 * for another round trip, and both are legal answers to an ordinary call. Narrow on
	 * `resultType`; the `'complete'` arm carries the tool's `value` — the peer's object
	 * `structuredContent` when it sent one, otherwise its concatenated `text` parsed as
	 * JSON (falling back to the raw string). A remote tool failure (`isError: true`)
	 * throws an `MCPToolError` (an `Error`) carrying the error text instead, so an agent's
	 * {@link ToolManagerInterface} isolates it into a `success: false` result exactly as
	 * it would a local tool throw. A `resultType` this client cannot name is refused, and so is
	 * a complete answer that cannot be read: see {@link import('./helpers.js').buildCallOutcome}.
	 * After `tools` has read this connection's listing, a tool declaring an `outputSchema` must
	 * answer a `structuredContent` the lenient `schemaToShape` conversion of that schema accepts,
	 * or the call throws an `MCPError` whose `context.faults` holds the audit. A call made before
	 * any listing knows no schema and checks none.
	 *
	 * `options.signal` cancels this request only — the caller stops waiting, the pending
	 * request rejects, and the peer is told on a carrier that can carry a client
	 * notification (see {@link MCPMessageTransportInterface.duplex}). MCP cancellation is
	 * advisory: the peer may answer anyway, and that late answer is discarded rather than
	 * raised. `options.progress` receives this request's progress frames.
	 *
	 * @param name - The remote tool's name
	 * @param args - The arguments record forwarded as the call's `arguments`
	 * @param options - Optional per-call cancellation and progress policy
	 * @returns The arm the peer answered with — a value, a task, or an input request
	 */
	call(
		name: string,
		args: Readonly<Record<string, unknown>>,
		options?: MCPCallOptions,
	): Promise<MCPCallOutcome>
}

/** Owns one installed transport binding until it is detached. */
export interface MCPBindingInterface {
	/** Detaches the binding without closing its transport. */
	stop(): void
}

/**
 * Owns the request cancellation and the accepted protocol version of one HTTP client transport
 * lifetime.
 *
 * @remarks
 * One lifetime spans the `start` to `close` of a single connected period of the HTTP client
 * transport. `signal` aborts every request the lifetime issued when `abort` runs, and `version`
 * holds the {@link MCPVersion} the peer accepted during that period, so a replacement lifetime
 * never inherits its predecessor's version or its pending cancellation. The class takes no
 * constructor input: a fresh lifetime holds a live signal and no version.
 */
export interface HTTPLifetimeInterface {
	/** Holds the signal that aborts every request issued during this lifetime. */
	readonly signal: AbortSignal
	/** Holds the protocol version the peer accepted, or `undefined` until one is accepted. */
	readonly version: MCPVersion | undefined
	/**
	 * Records the protocol version the peer accepted during this lifetime.
	 *
	 * @remarks
	 * A later call replaces the earlier value; the caller decides whether a value is supported
	 * before it records one.
	 *
	 * @param version - The protocol version the peer's initialization answer carried
	 */
	accept(version: MCPVersion): void
	/**
	 * Aborts {@link signal}, ending every request this lifetime issued.
	 *
	 * @remarks
	 * Idempotent: a repeated call aborts nothing further. The accepted `version` stays readable
	 * afterwards.
	 */
	abort(): void
}

/**
 * Runs the negotiation one {@link MCPConnectionInterface} owns.
 *
 * @remarks
 * The handler receives the connection it negotiates for and records the outcome on it through
 * `accept`. A rejection settles the negotiation as failed, and so does a synchronous throw.
 *
 * @param connection - The connection the negotiation belongs to
 * @returns Completion when the negotiation has finished
 */
export type MCPNegotiationHandler = (connection: MCPConnectionInterface) => Promise<void>

/**
 * Configures one {@link MCPConnectionInterface}.
 *
 * @remarks
 * - `negotiator` — the handler the connection starts one microtask after its constructor
 *   returns. Required.
 *
 * The constructor admits the options bag through `resolveOptionFields` (`requiredOption`).
 *
 * @throws {ContractError} From the constructor, when the options bag is refused
 */
export interface MCPConnectionOptions {
	readonly negotiator: MCPNegotiationHandler
}

/**
 * Owns one modern negotiation, the transport close still owed for it, and the output schemas
 * its most recent tool listing declared.
 *
 * @remarks
 * A connection is built over the transport the client opened. The negotiation starts one
 * microtask after the constructor returns, and {@link negotiation} settles with it. The remaining members track the
 * life of what that negotiation produced: `version` once accepted, `superseded` once a newer
 * connection replaced it, and `owed` while the client has claimed the transport and not yet
 * closed it. `adopt` and `output` own the tool-output contracts, compiled on first use so a long
 * listing costs nothing for a tool that is never called.
 */
export interface MCPConnectionInterface {
	/** Settles when the negotiation this connection started has finished, or rejects with its failure. */
	readonly negotiation: Promise<void>
	/** Holds the accepted protocol revision, or `undefined` before acceptance and after supersession. */
	readonly version: MCPModernVersion | undefined
	/** Reports whether a revision is accepted. */
	readonly connected: boolean
	/** Reports whether the negotiation has finished, whether it succeeded or failed. */
	readonly settled: boolean
	/** Reports whether a newer connection replaced this one. */
	readonly superseded: boolean
	/** Reports whether the client claimed the transport this connection opened and has not closed it. */
	readonly owed: boolean
	/**
	 * Marks the transport as claimed by the client, so a close is owed until it completes.
	 *
	 * @remarks
	 * The client claims only after the transport's `start` resolved, because a transport whose
	 * `start` rejected has released whatever it acquired.
	 */
	claim(): void
	/**
	 * Records the protocol revision the negotiation settled on.
	 *
	 * @param version - The accepted modern revision
	 */
	accept(version: MCPModernVersion): void
	/**
	 * Marks this connection as replaced and clears its accepted revision.
	 *
	 * @remarks
	 * The close still owed is unchanged: a superseded connection that holds a claim stays owed.
	 */
	supersede(): void
	/**
	 * Supersedes this connection and records that no close is owed for it.
	 *
	 * @remarks
	 * The caller uses this when something else has already ended the transport, so a later
	 * `close` is not expected to reach it.
	 */
	release(): void
	/**
	 * Replaces the remembered output schemas with the ones one complete tool listing declared.
	 *
	 * @remarks
	 * A tool the new listing declares no output schema for is afterwards checked against nothing.
	 * Compilation is deferred to {@link output}.
	 *
	 * @param tools - The complete tool listing the server last answered
	 */
	adopt(tools: readonly MCPListedTool[]): void
	/**
	 * Finds the contract that checks one tool's structured answer.
	 *
	 * @remarks
	 * The contract is compiled from the schema the latest listing declared on the first call for
	 * that tool and reused for the same schema afterwards.
	 *
	 * @param name - The tool's name
	 * @returns The compiled output contract, or `undefined` when the tool declared no output schema
	 * @throws {@link MCPError} when the declared schema cannot be compiled, because its answer then
	 * cannot be checked
	 */
	output(name: string): ContractInterface<unknown> | undefined
	/**
	 * Closes the transport this connection opened.
	 *
	 * @remarks
	 * Concurrent calls join the close already running instead of starting a second one. A close
	 * that resolves records that no close is owed; one that rejects leaves it owed.
	 *
	 * @returns Resolves after the transport has closed
	 * @throws The transport's own close failure
	 */
	close(): Promise<void>
}

/**
 * Records the method of one outstanding legacy request.
 *
 * @remarks
 * {@link MCPLegacySessionInterface.correlate} makes a fresh record per call, and
 * {@link MCPLegacySessionInterface.correlation} returns that same instance until the session
 * forgets it. The record's object identity is part of the contract: a caller tells a re-correlated
 * id from the original one by comparing records.
 */
export interface MCPLegacyCorrelation {
	/** Holds the method the correlated request invoked. */
	readonly method: string
}

/**
 * Owns one legacy handshake and the correlations of its outstanding requests.
 *
 * @remarks
 * The legacy client adapter holds one session between its `start` and `close`. The session
 * resolves its handshake response exactly once — to the first response claimed or to the first
 * expiry — and afterwards holds what the accepted handshake answered: the peer's `identity`,
 * `capabilities`, and `instructions`. Each forwarded request is correlated by id to its method,
 * so the adapter can recognize the matching answer and refuse one it never asked for. The class
 * takes no constructor input.
 */
export interface MCPLegacySessionInterface {
	/** Settles with the handshake response the session claimed, or rejects with its expiry. */
	readonly response: Promise<JSONRPCResponse>
	/** Holds the peer identity the accepted handshake reported, or `undefined` before acceptance. */
	readonly identity: MCPIdentity | undefined
	/** Holds the peer capabilities the accepted handshake reported, or `undefined` before acceptance. */
	readonly capabilities: MCPServerCapabilities | undefined
	/** Holds the peer instructions the accepted handshake reported, or `undefined` when none. */
	readonly instructions: string | undefined
	/**
	 * Resolves {@link response} with one response, once.
	 *
	 * @param response - The response that answers the handshake
	 * @returns `true` when this call resolved the handshake, and `false` when an earlier claim or
	 * expiry already settled it
	 */
	claim(response: JSONRPCResponse): boolean
	/**
	 * Rejects {@link response} with one failure, once.
	 *
	 * @remarks
	 * A session that is already claimed or expired ignores the call.
	 *
	 * @param error - The failure that ends the handshake
	 */
	expire(error: unknown): void
	/**
	 * Records what the accepted handshake reported.
	 *
	 * @param identity - The peer's identity
	 * @param capabilities - The peer's capabilities
	 * @param instructions - The peer's instructions, or `undefined` when it sent none
	 */
	accept(
		identity: MCPIdentity,
		capabilities: MCPServerCapabilities,
		instructions: string | undefined,
	): void
	/**
	 * Remembers the method of one outstanding request.
	 *
	 * @param id - The JSON-RPC id the request was sent with
	 * @param method - The method that request invoked
	 */
	correlate(id: JSONRPCId, method: string): void
	/**
	 * Finds the correlation recorded for one request id.
	 *
	 * @remarks
	 * The same object instance comes back until {@link forget} drops it, so a caller can compare
	 * records by identity. A later `correlate` for the same id produces a distinct record.
	 *
	 * @param id - The JSON-RPC id of a response that arrived
	 * @returns The correlation naming that request's method, or `undefined` when none is recorded
	 */
	correlation(id: JSONRPCId): MCPLegacyCorrelation | undefined
	/**
	 * Drops the correlation recorded for one request id.
	 *
	 * @remarks
	 * An id with no correlation is a no-op.
	 *
	 * @param id - The JSON-RPC id whose correlation ends
	 */
	forget(id: JSONRPCId): void
}

/**
 * Configures one {@link MCPSubscriptionSourceInterface}.
 *
 * @remarks
 * - `notifications` — the honoured filter the subscription serves: the requested filter
 *   intersected with the server's supported one. Required.
 * - `request` — the resolved per-request options, typed {@link MCPMethodOptions}; its `signal`
 *   ends the subscription and its `caller` reaches the consumer's producer. Required. The key
 *   names the request whose lifetime the options carry, because `method` means a JSON-RPC method
 *   name in this package.
 * - `limit` — the resolved limits that bound each producer frame's size and depth. Required.
 *
 * The constructor admits the options bag through `resolveOptionFields` (`requiredOption`).
 *
 * @throws {ContractError} From the constructor, when the options bag is refused
 */
export interface MCPSubscriptionSourceOptions {
	readonly notifications: MCPSubscriptionFilter
	readonly request: MCPMethodOptions
	readonly limit: Required<MCPLimitOptions>
}

/**
 * Owns one subscription producer, its registry listeners, and its unread registry frame.
 *
 * @remarks
 * The source is built over the server's options and one honoured subscription. It opens the
 * consumer's producer and the tools-registry listeners when its {@link stream} starts, and
 * releases every one of them when the request's signal aborts. Registry changes coalesce while one
 * `notifications/tools/list_changed` frame remains unread. Producer frames are owned and matched
 * against the honoured filter before they reach the stream. The stream carries `undefined` for a
 * discarded frame so that demand continues through frames the filter rejects.
 *
 * @example
 * ```ts
 * import { DEFAULT_MCP_LIMITS, MCPSubscriptionSource } from '@orkestrel/mcp'
 * import { createToolManager } from '@orkestrel/tool'
 *
 * const server = {
 *   identity: { name: 'example', version: '1.0.0' },
 *   tools: createToolManager(),
 * }
 * const source = new MCPSubscriptionSource(server, {
 *   notifications: { toolsListChanged: true },
 *   request: { signal: new AbortController().signal },
 *   limit: DEFAULT_MCP_LIMITS,
 * })
 * for await (const notification of source.stream) {
 *   if (notification === undefined) continue
 *   source.consume(notification)
 * }
 * source.raise()
 * ```
 */
export interface MCPSubscriptionSourceInterface {
	/** Exposes the demand-driven producer and registry queue, carrying `undefined` for a discarded frame. */
	readonly stream: ReadableStream<JSONRPCNotification | undefined>
	/**
	 * Releases the registry coalescing mark when the consumed frame was this source's own.
	 *
	 * @remarks
	 * A producer frame leaves the mark untouched, so a consumer frame dequeued ahead of the
	 * registry frame cannot let a second registry frame in behind the one still unread.
	 *
	 * @param notification - The notification the consumer took from {@link stream}
	 */
	consume(notification: JSONRPCNotification): void
	/**
	 * Raises the producer failure the stream recorded, after its queued frames drained.
	 *
	 * @throws The error the producer failed with, when it failed while the request was live
	 */
	raise(): void
}

/** Describes a pending operation in the bounded canonical JSON traversal. */
export type MCPJSONFrame =
	| { readonly operation: 'value'; readonly value: unknown; readonly depth: number }
	| { readonly operation: 'string'; readonly value: string; readonly output?: string[] }
	| { readonly operation: 'text'; readonly text: string }
	| { readonly operation: 'close'; readonly value: object; readonly text: string }
	| {
			readonly operation: 'record'
			readonly value: object
			readonly names: readonly string[]
			readonly encoded: string[]
			readonly index: number
			readonly depth: number
	  }

/** Records a traversal step's cumulative budget and its optional emitted JSON token. */
export interface MCPJSONStep {
	readonly bytes: number
	readonly keys: number
	readonly text?: string
}

/** Pairs a serialized property name with its once-read own data value. */
export interface MCPJSONProperty {
	readonly text: string
	readonly value: unknown
}
