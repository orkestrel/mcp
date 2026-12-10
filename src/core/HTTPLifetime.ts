import type { HTTPLifetimeInterface, MCPVersion } from './types.js'

/**
 * Owns HTTP request cancellation and the protocol version accepted during one lifetime.
 *
 * @remarks
 * One lifetime spans a single connected period of the HTTP client transport. A replacement
 * lifetime holds a fresh signal and no version, so it never inherits its predecessor's
 * cancellation or revision.
 *
 * @example
 * ```ts
 * import { HTTPLifetime } from '@orkestrel/mcp'
 *
 * const lifetime = new HTTPLifetime()
 * lifetime.accept('2025-11-25')
 * console.log(lifetime.version) // '2025-11-25'
 * lifetime.abort()
 * console.log(lifetime.signal.aborted) // true
 * ```
 */
export class HTTPLifetime implements HTTPLifetimeInterface {
	readonly #controller = new AbortController()
	#version: MCPVersion | undefined

	get signal(): AbortSignal {
		return this.#controller.signal
	}

	get version(): MCPVersion | undefined {
		return this.#version
	}

	accept(version: MCPVersion): void {
		this.#version = version
	}

	abort(): void {
		this.#controller.abort()
	}
}
