import {
	appendMatrixConflict,
	dropMatrixRow,
	executeScenarios,
	filterMatrixRows,
	renderTLAFindings,
	replaceMatrixOutcome,
	replaceMatrixRow,
	replaceMatrixWhy,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import { listTLASpecs, readTLASpec, scanTLA, scanTLACitations } from '@orkestrel/test/server'
import * as tla from 'tla'
import { describe, expect, it } from 'vitest'
import {
	CLIENT_LIFECYCLE_EVENTS,
	CLIENT_LIFECYCLE_STATES,
	CLIENT_LIFECYCLE_SUBJECTS,
	createClientLifecycleProbe,
	createClientLifecycleScenarios,
} from './setup.js'
import {
	createServerRoutingCases,
	createSessionLifecycleProbe,
	createSessionLifecycleScenarios,
	evaluateServerRoutingCase,
	MATRIX_SPOKEN_RULES,
	PACKAGE_ROOT,
	readMCPMatrix,
	SERVER_ROUTING_METADATA,
	SERVER_ROUTING_ORIGINS,
	SERVER_ROUTING_PROTOCOLS,
	SERVER_ROUTING_SHAPES,
	SERVER_ROUTING_SUBJECTS,
	SERVER_ROUTING_TARGETS,
	SESSION_LIFECYCLE_EVENTS,
	SESSION_LIFECYCLE_STATES,
	SESSION_LIFECYCLE_SUBJECTS,
	TLA_CASES,
	TLA_DIRECTORY,
} from './setupServer.js'

const ROUTING_CASES = createServerRoutingCases()

describe('decision matrices', () => {
	describe('client lifecycle', () => {
		it('passes structural, transition, catalog, idle, and spoken scans cleanly', () => {
			const matrix = readMCPMatrix('client-lifecycle')

			expect(matrix.findings).toEqual([])
			expect(scanMatrix(matrix)).toEqual([])
			expect(scanMatrixSpoken(matrix, MATRIX_SPOKEN_RULES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'from', CLIENT_LIFECYCLE_STATES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'event', CLIENT_LIFECYCLE_EVENTS)).toEqual([])
			expect(scanMatrixIdle(matrix, CLIENT_LIFECYCLE_SUBJECTS, 'ruled')).toEqual([])
			expect(
				scanMatrixTransitions(matrix, {
					states: CLIENT_LIFECYCLE_STATES,
					events: CLIENT_LIFECYCLE_EVENTS,
					initial: ['disconnected'],
				}),
			).toEqual([])
		})

		it('detects planted negative faults using matrix mutators', () => {
			const matrix = readMCPMatrix('client-lifecycle')
			const dropped = dropMatrixRow(matrix, 'client-lifecycle-1')
			const conflicted = appendMatrixConflict(matrix, 'client-lifecycle-8', 'to', 'disconnected')
			const unlisted = replaceMatrixOutcome(matrix, 'client-lifecycle-1', 'to', 'bogus_phase')
			const widened = replaceMatrixRow(matrix, 'client-lifecycle-1', (row) => ({
				...row,
				checks: [],
			}))
			const jargon = replaceMatrixWhy(
				matrix,
				'client-lifecycle-1',
				'Starts MCPConnection negotiation immediately.',
			)

			expect(
				scanMatrixTransitions(dropped, {
					states: CLIENT_LIFECYCLE_STATES,
					events: CLIENT_LIFECYCLE_EVENTS,
					initial: ['disconnected'],
				}).length,
			).toBeGreaterThan(0)
			expect(
				scanMatrixTransitions(conflicted, {
					states: CLIENT_LIFECYCLE_STATES,
					events: CLIENT_LIFECYCLE_EVENTS,
					initial: ['disconnected'],
				}).length,
			).toBeGreaterThan(0)
			expect(
				scanMatrixTransitions(widened, {
					states: CLIENT_LIFECYCLE_STATES,
					events: CLIENT_LIFECYCLE_EVENTS,
					initial: ['disconnected'],
				}).length,
			).toBeGreaterThan(0)
			expect(
				scanMatrixTransitions(unlisted, {
					states: CLIENT_LIFECYCLE_STATES,
					events: CLIENT_LIFECYCLE_EVENTS,
					initial: ['disconnected'],
				}).length,
			).toBeGreaterThan(0)
			expect(
				scanMatrixUnlisted(
					filterMatrixRows(
						matrix,
						(row) =>
							!row.checks.some((check) => check.field === 'event' && check.value === 'connect'),
					),
					'event',
					CLIENT_LIFECYCLE_EVENTS,
				).length,
			).toBeGreaterThan(0)
			expect(scanMatrixSpoken(jargon, MATRIX_SPOKEN_RULES).length).toBeGreaterThan(0)
		})

		it('drives real MCP client transitions across every lifecycle scenario', async () => {
			const matrix = readMCPMatrix('client-lifecycle')
			const scenarios = createClientLifecycleScenarios(matrix)

			await executeScenarios(scenarios, () => createClientLifecycleProbe())
			expect(scenarios.length).toBe(14)
		})
	})

	describe('session lifecycle', () => {
		it('passes structural, transition, catalog, idle, and spoken scans cleanly', () => {
			const matrix = readMCPMatrix('session-lifecycle')

			expect(matrix.findings).toEqual([])
			expect(scanMatrix(matrix)).toEqual([])
			expect(scanMatrixSpoken(matrix, MATRIX_SPOKEN_RULES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'from', SESSION_LIFECYCLE_STATES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'event', SESSION_LIFECYCLE_EVENTS)).toEqual([])
			expect(scanMatrixIdle(matrix, SESSION_LIFECYCLE_SUBJECTS)).toEqual([])
			expect(
				scanMatrixTransitions(matrix, {
					states: SESSION_LIFECYCLE_STATES,
					events: SESSION_LIFECYCLE_EVENTS,
					initial: ['absent'],
					terminal: ['deleted'],
				}),
			).toEqual([])
		})

		it('detects terminal exits, gaps, and conflicts via planted mutators', () => {
			const matrix = readMCPMatrix('session-lifecycle')
			const resurrected = replaceMatrixOutcome(matrix, 'session-lifecycle-22', 'to', 'active')
			const dropped = dropMatrixRow(matrix, 'session-lifecycle-10')
			const activeRows = filterMatrixRows(matrix, (row) =>
				row.checks.some((check) => check.field === 'from' && check.value === 'active'),
			)

			expect(activeRows.rows.length).toBe(6)
			expect(
				scanMatrixTransitions(resurrected, {
					states: SESSION_LIFECYCLE_STATES,
					events: SESSION_LIFECYCLE_EVENTS,
					initial: ['absent'],
					terminal: ['deleted'],
				}).length,
			).toBeGreaterThan(0)
			expect(
				scanMatrixTransitions(dropped, {
					states: SESSION_LIFECYCLE_STATES,
					events: SESSION_LIFECYCLE_EVENTS,
					initial: ['absent'],
					terminal: ['deleted'],
				}).length,
			).toBeGreaterThan(0)
		})

		it('drives real HTTP session store transitions across every lifecycle cell', async () => {
			const matrix = readMCPMatrix('session-lifecycle')
			const scenarios = createSessionLifecycleScenarios(matrix)

			await executeScenarios(scenarios, () => createSessionLifecycleProbe())
			expect(scenarios.length).toBe(32)
		})
	})

	describe('server routing', () => {
		it('passes structural, catalog, idle, case, and spoken scans cleanly', () => {
			const matrix = readMCPMatrix('server-routing')

			expect(matrix.findings).toEqual([])
			expect(scanMatrix(matrix)).toEqual([])
			expect(scanMatrixSpoken(matrix, MATRIX_SPOKEN_RULES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'origin', SERVER_ROUTING_ORIGINS)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'shape', SERVER_ROUTING_SHAPES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'metadata', SERVER_ROUTING_METADATA)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'protocol', SERVER_ROUTING_PROTOCOLS)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'target', SERVER_ROUTING_TARGETS)).toEqual([])
			expect(scanMatrixIdle(matrix, SERVER_ROUTING_SUBJECTS, 'ruled')).toEqual([])
			expect(scanMatrixCases(matrix, ROUTING_CASES, 'ruled')).toEqual([])
		})

		it('detects wrong routing outcome and dropped rule via planted mutators', () => {
			const matrix = readMCPMatrix('server-routing')
			const wrongCode = replaceMatrixOutcome(matrix, 'server-routing-10', 'code', -32602)
			const missingRule = dropMatrixRow(matrix, 'server-routing-1')

			expect(scanMatrixCases(wrongCode, ROUTING_CASES, 'ruled').length).toBeGreaterThan(0)
			expect(scanMatrixCases(missingRule, ROUTING_CASES, 'ruled').length).toBeGreaterThan(0)
		})

		it.for(ROUTING_CASES)(
			'matches HTTP handler dispatch outcome for case $label',
			async (entry) => {
				const observed = await evaluateServerRoutingCase(entry.subject)
				expect(observed).toEqual(entry.observed)
			},
		)
	})
})

describe('TLA-ts concurrency models', () => {
	it('lists every tracked TLA-ts specification 1:1 with TLA_CASES', () => {
		const names = TLA_CASES.map((entry) => entry.name)
		expect(listTLASpecs(TLA_DIRECTORY)).toStrictEqual(
			names.toSorted((left, right) => left.localeCompare(right, 'en')),
		)
	})

	it.for(TLA_CASES)(
		'verifies $name TLA-ts model and negative controls',
		{ timeout: 60_000 },
		async (entry) => {
			const source = readTLASpec(TLA_DIRECTORY, entry.name)
			expect(renderTLAFindings(scanTLACitations(PACKAGE_ROOT, entry, source))).toBe('')
			const result = await scanTLA(tla, entry, source)
			expect(renderTLAFindings(result.findings)).toBe('')
			expect(result.distinct).toBeGreaterThan(0)
		},
	)
})
