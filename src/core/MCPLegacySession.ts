import type { JSONRPCId, JSONRPCResponse } from '@orkestrel/jsonrpc'
import type {
	MCPIdentity,
	MCPLegacyCorrelation,
	MCPLegacySessionInterface,
	MCPServerCapabilities,
} from './types.js'

/**
 * Owns one legacy handshake and its outstanding request correlations.
 *
 * @remarks
 * The handshake response resolves once, to the first claim or the first expiry. Each
 * `correlate` call records a fresh {@link MCPLegacyCorrelation}, and `correlation` returns that
 * same record until `forget` drops it, so a caller can tell a re-correlated id from the original
 * by object identity.
 *
 * @example
 * ```ts
 * import { MCPLegacySession } from '@orkestrel/mcp'
 *
 * const session = new MCPLegacySession()
 * session.correlate(1, 'tools/list')
 * console.log(session.correlation(1)?.method) // 'tools/list'
 * session.claim({ jsonrpc: '2.0', id: 0, result: {} })
 * session.forget(1)
 * ```
 */
export class MCPLegacySession implements MCPLegacySessionInterface {
	readonly #handshake = Promise.withResolvers<JSONRPCResponse>()
	readonly #correlations = new Map<JSONRPCId, MCPLegacyCorrelation>()
	#claimed = false
	#identity: MCPIdentity | undefined
	#capabilities: MCPServerCapabilities | undefined
	#instructions: string | undefined

	get response(): Promise<JSONRPCResponse> {
		return this.#handshake.promise
	}

	get identity(): MCPIdentity | undefined {
		return this.#identity
	}

	get capabilities(): MCPServerCapabilities | undefined {
		return this.#capabilities
	}

	get instructions(): string | undefined {
		return this.#instructions
	}

	claim(response: JSONRPCResponse): boolean {
		if (this.#claimed) return false
		this.#claimed = true
		this.#handshake.resolve(response)
		return true
	}

	expire(error: unknown): void {
		if (this.#claimed) return
		this.#claimed = true
		this.#handshake.reject(error)
	}

	accept(
		identity: MCPIdentity,
		capabilities: MCPServerCapabilities,
		instructions: string | undefined,
	): void {
		this.#identity = identity
		this.#capabilities = capabilities
		this.#instructions = instructions
	}

	correlate(id: JSONRPCId, method: string): void {
		this.#correlations.set(id, { method })
	}

	correlation(id: JSONRPCId): MCPLegacyCorrelation | undefined {
		return this.#correlations.get(id)
	}

	forget(id: JSONRPCId): void {
		this.#correlations.delete(id)
	}
}
