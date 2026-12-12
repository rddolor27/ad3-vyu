import { useSyncExternalStore } from 'react'

import type { RunKind } from '../lib/testrun'

const FOLDERS_KEY = 'ad3.testFolders'

type Folders = Partial<Record<RunKind, string>>

const isFolders = (value: unknown): value is Folders =>
	typeof value === 'object' &&
	value !== null &&
	!Array.isArray(value) &&
	Object.values(value).every((path) => typeof path === 'string')

const read = (): Folders => {
	try {
		const parsed: unknown = JSON.parse(
			window.localStorage.getItem(FOLDERS_KEY) ?? '{}',
		)
		return isFolders(parsed) ? parsed : {}
	} catch {
		return {}
	}
}

const save = (next: Folders): void => {
	try {
		window.localStorage.setItem(FOLDERS_KEY, JSON.stringify(next))
	} catch {
		// Storage can be unavailable.
	}
}

let folders: Folders = read()
const listeners = new Set<() => void>()

const subscribe = (listener: () => void): (() => void) => {
	listeners.add(listener)
	return (): void => {
		listeners.delete(listener)
	}
}

export const useTestFolder = (kind: RunKind): string | null =>
	useSyncExternalStore(subscribe, () => folders[kind] ?? null)

export const setTestFolder = (kind: RunKind, path: string | null): void => {
	const next: Folders = { ...folders }
	if (path === null) delete next[kind]
	else next[kind] = path
	folders = next
	save(next)
	for (const listener of listeners) listener()
}
