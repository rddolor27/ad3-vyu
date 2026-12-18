import { useSyncExternalStore } from 'react'

import { warn } from '../lib/log'
import {
	listTestRuns,
	onTestRunsChanged,
	type RunSpec,
	startTestRun,
	type TestRun,
} from '../lib/testrun'

let runs: readonly TestRun[] = []
let started = false
const listeners = new Set<() => void>()
// Held in memory only: a spec can carry test data such as passwords.
const specs = new Map<string, RunSpec>()

const set = (next: readonly TestRun[]): void => {
	runs = next
	for (const id of specs.keys()) {
		if (!next.some((testRun) => testRun.id === id)) specs.delete(id)
	}
	for (const listener of listeners) listener()
}

// Subscribe first, then fetch: a snapshot never overwrites a newer event.
const subscribeAndLoadTestRuns = async (): Promise<void> => {
	let gotEvent = false
	await onTestRunsChanged((next) => {
		gotEvent = true
		set(next)
	})
	const snapshot = await listTestRuns()
	if (!gotEvent) set(snapshot)
}

const subscribe = (listener: () => void): (() => void) => {
	if (!started) {
		started = true
		subscribeAndLoadTestRuns().catch((e: unknown) => {
			void warn(`test runs unavailable: ${String(e)}`)
		})
	}
	listeners.add(listener)
	return (): void => {
		listeners.delete(listener)
	}
}

export const isActive = (testRun: TestRun): boolean =>
	testRun.status === 'queued' || testRun.status === 'running'

export const startRuns = async (spec: RunSpec): Promise<TestRun[]> => {
	const queued = await startTestRun(spec)
	for (const testRun of queued) specs.set(testRun.id, spec)
	return queued
}

export const specOf = (testRun: TestRun): RunSpec | null =>
	specs.get(testRun.id) ?? null

export const useTestRuns = (): readonly TestRun[] =>
	useSyncExternalStore(subscribe, () => runs)

export const useMaestroDriving = (serial: string): boolean =>
	useSyncExternalStore(subscribe, () =>
		runs.some(
			(testRun) =>
				testRun.kind === 'maestro' &&
				testRun.status === 'running' &&
				testRun.serials.includes(serial),
		),
	)
