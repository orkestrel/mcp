import type { JSONRPCNotification } from '@orkestrel/jsonrpc'
import { isJSONRPCNotification } from '@orkestrel/jsonrpc'
import type {
	MCPLimitOptions,
	MCPMethodOptions,
	MCPServerOptions,
	MCPSubscriptionFilter,
	MCPSubscriptionOptions,
	MCPSubscriptionSourceInterface,
	MCPSubscriptionSourceOptions,
} from './types.js'
import { isRecord, requiredOption, resolveOptionFields } from '@orkestrel/contract'
import { DEFAULT_MCP_LIMITS } from './constants.js'
import { matchesSubscriptionNotification } from './helpers.js'
import { parseJSONRPCMessage } from './parsers.js'
import { isMCPSubscriptionFilter } from './validators.js'

/**
 * Owns one subscription producer, its registry listeners, and its unread registry frame.
 *
 * @remarks
 * The source opens the consumer's producer and the tools-registry listeners when its `stream`
 * starts, and releases every one of them when the request's signal aborts. Registry changes
 * coalesce while one `notifications/tools/list_changed` frame remains unread, and producer
 * frames are owned and matched against the honoured filter before they reach the stream.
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
 *   notifications: {},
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
export class MCPSubscriptionSource implements MCPSubscriptionSourceInterface {
	readonly #server: MCPServerOptions
	readonly #limits: Required<MCPLimitOptions>
	readonly #stream: ReadableStream<JSONRPCNotification | undefined>
	#frame: JSONRPCNotification | undefined
	#failure: { readonly error: unknown } | undefined
	#iterator: AsyncIterator<JSONRPCNotification> | undefined

	/**
	 * Creates one source over the server's options and one honoured subscription.
	 *
	 * @param server - The server options whose tool registry and subscription producer it serves
	 * @param options - The honoured filter, the request's lifetime, and the frame limits
	 * @throws {ContractError} When `options` is not a plain record, lacks `notifications`,
	 *   `request`, or `limit`, carries one that fails its shape, or names a key this bag does not
	 *   declare
	 */
	constructor(server: MCPServerOptions, options: MCPSubscriptionSourceOptions) {
		const { notifications, request, limit } = resolveOptionFields(
			options,
			{
				notifications: requiredOption(isMCPSubscriptionFilter, {
					limit: 'a subscription filter',
				}),
				request: requiredOption(
					(value): value is MCPMethodOptions =>
						isRecord(value) && value['signal'] instanceof AbortSignal,
					{ limit: 'a record carrying an AbortSignal as its signal' },
				),
				limit: requiredOption(
					(value): value is Required<MCPLimitOptions> =>
						isRecord(value) &&
						Object.keys(DEFAULT_MCP_LIMITS).every((key) => typeof value[key] === 'number'),
					{ limit: 'a record of every numeric limit' },
				),
			},
			{ door: 'MCPSubscriptionSource' },
		)
		this.#server = server
		this.#limits = limit
		this.#stream = new ReadableStream<JSONRPCNotification | undefined>({
			start: this.#startSubscription.bind(this, notifications, request, server.subscription),
			pull: this.#pullSubscription.bind(this, notifications, request),
		})
	}

	get stream(): ReadableStream<JSONRPCNotification | undefined> {
		return this.#stream
	}

	consume(notification: JSONRPCNotification): void {
		if (notification === this.#frame) this.#frame = undefined
	}

	raise(): void {
		if (this.#failure !== undefined) throw this.#failure.error
	}

	async #startSubscription(
		notifications: MCPSubscriptionFilter,
		options: MCPMethodOptions,
		configured: MCPSubscriptionOptions | undefined,
		controller: ReadableStreamDefaultController<JSONRPCNotification | undefined>,
	): Promise<void> {
		const emitter = this.#server.tools.emitter
		const changed = this.#change.bind(this, controller, options.signal)
		if (options.signal.aborted) {
			controller.error(options.signal.reason)
			return
		}
		// Skip listener registration on destroyed registries without relying on emitter tolerance.
		if (notifications.toolsListChanged === true && !emitter.destroyed) {
			emitter.on('add', changed)
			emitter.on('remove', changed)
			emitter.on('clear', changed)
		}
		options.signal.addEventListener(
			'abort',
			() => {
				emitter.off('add', changed)
				emitter.off('remove', changed)
				emitter.off('clear', changed)
				const iterator = this.#iterator
				this.#iterator = undefined
				if (iterator !== undefined) this.#releaseProducer(iterator, options.signal.reason)
				controller.error(options.signal.reason)
			},
			{ once: true },
		)
		try {
			if (configured === undefined) return
			const source = await configured.producer(notifications, options)
			const iterator = source[Symbol.asyncIterator]()
			if (options.signal.aborted) this.#releaseProducer(iterator, options.signal.reason)
			else this.#iterator = iterator
		} catch (error) {
			this.#failSubscription(options.signal, controller, error)
		}
	}

	#change(
		controller: ReadableStreamDefaultController<JSONRPCNotification | undefined>,
		signal: AbortSignal,
	): void {
		// #change is registered only when the honoured filter carries the tools family, and the
		// graceful close runs only when that filter omits it, so this guard's failure check is the
		// whole closed-stream test: a stream with these listeners closes on a failure or its signal
		// and on nothing else.
		if (signal.aborted || this.#failure !== undefined || this.#frame !== undefined) return
		const notification: JSONRPCNotification = {
			jsonrpc: '2.0',
			method: 'notifications/tools/list_changed',
		}
		this.#frame = notification
		controller.enqueue(notification)
	}

	async #pullSubscription(
		notifications: MCPSubscriptionFilter,
		options: MCPMethodOptions,
		controller: ReadableStreamDefaultController<JSONRPCNotification | undefined>,
	): Promise<void> {
		try {
			if (options.signal.aborted) return
			const next = await this.#iterator?.next()
			if (options.signal.aborted) return
			if (next === undefined || next.done === true) {
				this.#iterator = undefined
				if (notifications.toolsListChanged !== true) controller.close()
				return
			}
			// Own before matching: a foreign getter cannot change the frame between reads.
			const owned = parseJSONRPCMessage(next.value, {
				bytes: this.#limits.message,
				depth: this.#limits.depth,
			})
			// A discarded item still settles this pull. The outer reader skips it and
			// requests the next item, preserving demand through unmatched producer frames.
			controller.enqueue(
				owned !== undefined &&
					isJSONRPCNotification(owned) &&
					owned.method !== 'notifications/tools/list_changed' &&
					matchesSubscriptionNotification(owned, notifications)
					? owned
					: undefined,
			)
		} catch (error) {
			this.#failSubscription(options.signal, controller, error)
		}
	}

	#failSubscription(
		signal: AbortSignal,
		controller: ReadableStreamDefaultController<JSONRPCNotification | undefined>,
		error: unknown,
	): void {
		if (signal.aborted) return
		this.#failure = { error }
		controller.close()
	}

	// The reason is the release's argument because a `ReadableStream`-backed producer reads it
	// as the cancel reason: without it the owner's pending writes reject with `undefined` and
	// name nothing. A generator-backed producer ignores the argument, so it costs that case
	// nothing.
	#releaseProducer(iterator: AsyncIterator<JSONRPCNotification>, reason: unknown): void {
		void iterator.return?.(reason)?.catch(() => undefined)
	}
}
