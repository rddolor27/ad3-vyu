import { useSyncExternalStore } from 'react'

import { warn } from '../lib/log'
import { stopTerminal, type TerminalStarted } from '../lib/terminal'

export type SideSlot = 'studio' | 'report' | 'codegen' | 'ui'

export interface SideTerminal {
	slot: SideSlot
	terminal: TerminalStarted
	startProgram: () => Promise<TerminalStarted>
}

const EMPTY: readonly SideTerminal[] = []
const surfaces = new Map<string, readonly SideTerminal[]>()
const listeners = new Set<() => void>()

const subscribe = (listener: () => void): (() => void) => {
	listeners.add(listener)
	return (): void => {
		listeners.delete(listener)
	}
}

const setSideTerminals = (
	surface: string,
	next: readonly SideTerminal[],
): void => {
	surfaces.set(surface, next)
	for (const listener of listeners) listener()
}

const stopSideTerminal = (terminal: TerminalStarted): void => {
	stopTerminal(terminal.id).catch((e: unknown) => {
		void warn(`terminal ${terminal.id}: stop failed: ${String(e)}`)
	})
}

// Kept outside the components: these programs outlive a panel that unmounts.
export const useSideTerminals = (surface: string): readonly SideTerminal[] =>
	useSyncExternalStore(subscribe, () => surfaces.get(surface) ?? EMPTY)

export const closeSideTerminal = (surface: string, slot: SideSlot): void => {
	const current = surfaces.get(surface) ?? EMPTY
	const old = current.find((side) => side.slot === slot)
	if (!old) return
	setSideTerminals(
		surface,
		current.filter((side) => side.slot !== slot),
	)
	stopSideTerminal(old.terminal)
}

// A slot holds one program: the one already there stops first.
export const openSideTerminal = async (
	surface: string,
	slot: SideSlot,
	startProgram: () => Promise<TerminalStarted>,
): Promise<void> => {
	closeSideTerminal(surface, slot)
	const terminal = await startProgram()
	const current = surfaces.get(surface) ?? EMPTY
	const replaced = current.find((side) => side.slot === slot)
	setSideTerminals(surface, [
		...current.filter((side) => side.slot !== slot),
		{ slot, terminal, startProgram },
	])
	if (replaced) stopSideTerminal(replaced.terminal)
}
