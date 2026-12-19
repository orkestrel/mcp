import type { JSONRPCId } from '@orkestrel/jsonrpc'
import type { MCPBindingInterface, MCPDispatcherInterface, MCPTransportInterface } from './types.js'
import { isString } from '@orkestrel/contract'
import { decodeBoundedMessage, readCancelledId, sendStream } from './helpers.js'

/** Owns the request lifetimes installed on a server's duplex carrier. */
export class MCPServerBinding implements MCPBindingInterface {
	readonly #server: MCPDispatcherInterface
	readonly #transport: MCPTransportInterface
	readonly #live = new Map<JSONRPCId, Set<AbortController>>()
	readonly #requests = new Set<AbortController>()
	#active = true

	constructor(server: MCPDispatcherInterface, transport: MCPTransportInterface) {
		this.#server = server
		this.#transport = transport
		transport.listen(this.#receive.bind(this))
		transport.closed(this.#close.bind(this))
	}

	/** Aborts live requests and replaces the carrier callbacks without closing it. */
	stop(): void {
		this.#close()
		this.#transport.listen(() => {})
		this.#transport.closed(() => {})
	}

	#close(): void {
		this.#active = false
		for (const pending of this.#requests) pending.abort()
		this.#requests.clear()
		this.#live.clear()
	}

	async #receive(message: string): Promise<void> {
		if (!this.#active) return
		const decoded = decodeBoundedMessage(message, {
			bytes: this.#server.limit.message,
			depth: this.#server.limit.depth,
		})
		const cancelled = decoded === undefined ? undefined : readCancelledId(decoded)
		if (cancelled !== undefined) {
			for (const pending of this.#live.get(cancelled) ?? []) pending.abort()
			return
		}
		const id = decoded === undefined || !('method' in decoded) ? undefined : decoded.id
		const request = new AbortController()
		this.#requests.add(request)
		if (id !== undefined) {
			const group = this.#live.get(id) ?? new Set<AbortController>()
			group.add(request)
			this.#live.set(id, group)
		}
		try {
			const answer = await this.#server.handle(message, { signal: request.signal })
			if (answer === undefined) return
			if (isString(answer)) {
				if (this.#active && !request.signal.aborted) await this.#transport.send(answer)
			} else if (!this.#active || request.signal.aborted) await answer[Symbol.asyncDispose]()
			else await sendStream(answer, this.#transport, request.signal)
		} catch (error) {
			if (this.#active && !request.signal.aborted) {
				try {
					this.#server.emitter.emit('error', error)
				} catch {
					// The caller's error observer has no further reporting channel.
				}
			}
		} finally {
			this.#requests.delete(request)
			if (id !== undefined) {
				const group = this.#live.get(id)
				if (group !== undefined) {
					group.delete(request)
					if (group.size === 0) this.#live.delete(id)
				}
			}
		}
	}
}
