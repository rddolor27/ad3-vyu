import { useSyncExternalStore } from 'react'

import { warn } from '../lib/log'
import { listTestRuns, onTestRunsChanged, type TestRun } from '../lib/testrun'

let runs: readonly TestRun[] = []
let started = false
const listeners = new Set<() => void>()

const set = (next: readonly TestRun[]): void => {
	runs = next
	for (const listener of listeners) listener()
}

// Subscribe first, then fetch: a snapshot never overwrites a newer event.
const start = async (): Promise<void> => {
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
		start().catch((e: unknown) => {
			void warn(`test runs unavailable: ${String(e)}`)
		})
	}
	listeners.add(listener)
	return (): void => {
		listeners.delete(listener)
	}
}

export const isActive = (run: TestRun): boolean =>
	run.status === 'queued' || run.status === 'running'

export const useTestRuns = (): readonly TestRun[] =>
	useSyncExternalStore(subscribe, () => runs)

export const useMaestroDriving = (serial: string): boolean =>
	useSyncExternalStore(subscribe, () =>
		runs.some(
			(run) =>
				run.kind === 'maestro' &&
				run.status === 'running' &&
				run.serials.includes(serial),
		),
	)
