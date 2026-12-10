import { describe, expect, it } from 'vitest'
import { HTTPLifetime } from '../../../src/core/HTTPLifetime.js'

describe('HTTPLifetime', () => {
	it('aborts its requests without carrying the version into a new lifetime', () => {
		const lifetime = new HTTPLifetime()
		const signal = lifetime.signal
		lifetime.accept('2025-11-25')
		expect(lifetime.version).toBe('2025-11-25')
		expect(signal.aborted).toBe(false)

		lifetime.abort()
		expect(signal.aborted).toBe(true)
		const replacement = new HTTPLifetime()
		expect(replacement.version).toBeUndefined()
		expect(replacement.signal.aborted).toBe(false)
		expect(replacement.signal).not.toBe(signal)
	})

	it('replaces the accepted version and keeps it readable after abort', () => {
		const lifetime = new HTTPLifetime()
		expect(lifetime.version).toBeUndefined()
		lifetime.accept('2025-11-25')
		lifetime.accept('2026-07-28')
		expect(lifetime.version).toBe('2026-07-28')
		lifetime.abort()
		lifetime.abort()
		expect(lifetime.version).toBe('2026-07-28')
	})
})
