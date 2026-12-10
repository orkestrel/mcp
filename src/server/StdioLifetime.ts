import type { Interface } from 'node:readline'
import type { MCPMessageTransportEventMap } from '@src/core'
import type { EmitterInterface } from '@orkestrel/emitter'
import type { ProcessExit } from '@orkestrel/process'
import type {
	StdioClientTransportOptions,
	StdioLifetimeInterface,
	StdioLifetimeOptions,
} from './types.js'
import { createInterface } from 'node:readline'
import {
	arrayOf,
	isFunction,
	isNumber,
	isObject,
	isPromiseLike,
	isRecord,
	isString,
	optionalOption,
	recordOf,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { Supervisor } from '@orkestrel/process/server'
import { PROCESS_GRACE } from '@orkestrel/process'
import { DEFAULT_MCP_DELIVERY, MCP_STDIO_GRACE } from './constants.js'
import { dispatchLines } from './helpers.js'

/**
 * Owns one stdio child, its reader, and the ordering of its terminal report.
 *
 * @remarks
 * `start` spawns the child and `close` ends it. A lifetime that closes before it starts never
 * spawns one: with a predecessor it waits for that predecessor to end and sends no second
 * `close` event, and without one it reports the terminal `close` at once. Lifetimes never
 * overlap, because a successor waits on its predecessor's `ended` before it starts.
 *
 * @example
 * ```ts
 * import { createEmitter } from '@orkestrel/emitter'
 * import type { MCPMessageTransportEventMap } from '@orkestrel/mcp'
 * import { StdioLifetime } from '@orkestrel/mcp/server'
 *
 * const emitter = createEmitter<MCPMessageTransportEventMap>()
 * const lifetime = new StdioLifetime(emitter, {
 *   transport: { command: process.execPath, args: ['./server.js'] },
 * })
 * lifetime.start()
 * await lifetime.started
 * await lifetime.close()
 * await lifetime.ended
 * ```
 */
export class StdioLifetime implements StdioLifetimeInterface {
	readonly #emitter: EmitterInterface<MCPMessageTransportEventMap>
	readonly #options: StdioClientTransportOptions
	readonly #ended = Promise.withResolvers<void>()
	readonly #started = Promise.withResolvers<void>()
	#predecessor: StdioLifetimeInterface | undefined
	#child: Supervisor | undefined
	#reader: Interface | undefined
	#closing: Promise<void> | undefined
	#reported = false

	/**
	 * Creates one lifetime over the transport's emitter and one options bag.
	 *
	 * @param emitter - The transport emitter that receives `message`, `error`, and `close`
	 * @param options - The transport options to spawn from, and the optional lifetime it replaces
	 * @throws {ContractError} When `options` is not a plain record, lacks `transport`, carries a
	 *   `transport` that is not a record naming a `command` (with `args` an array of strings, `env`
	 *   a record of strings, `delivery` a number, and no other key), carries a `predecessor` that is
	 *   not a lifetime, or names a key this bag does not declare
	 */
	constructor(
		emitter: EmitterInterface<MCPMessageTransportEventMap>,
		options: StdioLifetimeOptions,
	) {
		const resolved = resolveOptionFields(
			options,
			{
				transport: requiredOption(
					recordOf(
						{
							command: isString,
							args: arrayOf(isString),
							env: (value): value is Readonly<Record<string, string>> =>
								isRecord(value) && Object.values(value).every(isString),
							delivery: isNumber,
						},
						['args', 'env', 'delivery'],
					),
					{
						limit:
							'a record naming a command, with optional string args, string env values, and a numeric delivery',
					},
				),
				predecessor: optionalOption(
					(value): value is StdioLifetimeInterface =>
						isObject(value) &&
						'ended' in value &&
						isPromiseLike(value.ended) &&
						'close' in value &&
						isFunction(value.close),
					{ limit: 'a stdio lifetime' },
				),
			},
			{ door: 'StdioLifetime' },
		)
		this.#emitter = emitter
		this.#options = resolved.transport
		this.#predecessor = resolved.predecessor
	}

	get evidence(): string | undefined {
		return this.#child?.evidence ?? this.#predecessor?.evidence
	}

	get child(): Supervisor | undefined {
		return this.#closing === undefined ? this.#child : undefined
	}

	get closed(): boolean {
		return this.#closing !== undefined
	}

	get reported(): boolean {
		return this.#reported
	}

	get ended(): Promise<void> {
		return this.#ended.promise
	}

	get started(): Promise<void> {
		return this.#started.promise
	}

	start(): void {
		if (this.#closing !== undefined) return
		const child = new Supervisor(
			{
				command: {
					file: this.#options.command,
					arguments: [...(this.#options.args ?? [])],
					...(this.#options.env === undefined ? {} : { environment: this.#options.env }),
				},
				workspace: process.cwd(),
				grace: PROCESS_GRACE,
				delivery: this.#options.delivery ?? DEFAULT_MCP_DELIVERY,
				writable: true,
			},
			{
				chunk: () => undefined,
				fault: (cause) => this.#emitter.emit('error', cause),
				close: () => this.#reader?.close(),
				terminal: () => undefined,
				teardown: () => this.#reader?.close(),
			},
		)
		const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })
		this.#child = child
		this.#reader = reader
		reader.on('line', (line: string) => {
			if (this.#closing !== undefined) return
			dispatchLines(this.#emitter, [line])
		})
		void child.exit.then((exit) => this.#onExit(exit))
		this.#started.resolve()
		this.#predecessor = undefined
	}

	close(): Promise<void> {
		if (this.#child === undefined) {
			if (this.#closing !== undefined) return this.#closing
			if (this.#predecessor !== undefined) {
				this.#closing = this.#predecessor.ended.then(() => {
					this.#reported = true
					this.#started.resolve()
					this.#ended.resolve()
				})
				return this.#closing
			}
			this.#closing = this.#ended.promise
			this.#emitter.emit('close')
			this.#reported = true
			this.#started.resolve()
			this.#ended.resolve()
			return this.#closing
		}
		return (this.#closing ??= this.#teardown())
	}

	async #teardown(): Promise<void> {
		const child = this.#child
		if (child === undefined) return
		const expired = Promise.withResolvers<void>()
		const timer = setTimeout(expired.resolve, MCP_STDIO_GRACE)
		try {
			void child.end()
			await Promise.race([child.ended, expired.promise])
		} finally {
			clearTimeout(timer)
		}
		await child.destroy()
		this.#report(await child.exit)
		this.#emitter.emit('close')
		this.#reported = true
		this.#ended.resolve()
	}

	#onExit(exit: ProcessExit): void {
		if (this.#closing !== undefined) return
		this.#closing = this.#ended.promise
		this.#report(exit)
		this.#reported = true
		this.#ended.resolve()
		this.#emitter.emit('close')
	}

	#report(exit: ProcessExit): void {
		if (exit.drained) return
		this.#emitter.emit(
			'error',
			new Error(
				'stdio transport evidence may be incomplete: the child streams stayed open past the supervisor drain bound',
			),
		)
	}
}
