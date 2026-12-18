import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

import type { TerminalStarted } from './terminal'

export type RunKind = 'maestro' | 'playwright'

export type RunStatus =
	| 'queued'
	| 'running'
	| 'passed'
	| 'failed'
	| 'stopped'
	| 'error'

export type Outcome = 'passed' | 'failed' | 'skipped'

export type CodegenBrowser = 'chromium' | 'firefox' | 'webkit'

export const CODEGEN_BROWSERS: readonly CodegenBrowser[] = [
	'chromium',
	'firefox',
	'webkit',
]

export interface CaseResult {
	suite: string
	name: string
	outcome: Outcome
	durationMs: number
	message: string | null
}

export interface TestRun {
	id: string
	batch: string
	kind: RunKind
	serials: string[]
	folder: string
	target: string
	status: RunStatus
	terminalId: string | null
	startedAtMs: number | null
	endedAtMs: number | null
	exitCode: number | null
	results: CaseResult[]
	artifacts: string
	screenshots: string[]
	warnings: string[]
	error: string | null
}

export interface TestFolder {
	path: string
	name: string
	kind: RunKind
	flows: string[]
	projects: string[]
	files: string[]
}

export interface TestTools {
	maestro: string | null
	node: string | null
	uv: string | null
	javaHome: string | null
}

export interface EnvVar {
	key: string
	value: string
}

export interface BrowserTarget {
	kind: 'project'
	name: string
}

export type RunSpec =
	| {
			kind: 'maestro'
			serials: string[]
			folder: string
			flows: string[]
			env: EnvVar[]
	  }
	| {
			kind: 'playwright'
			folder: string
			targets: BrowserTarget[]
			files: string[]
			grep: string | null
			headed: boolean
	  }

export const parseEnv = (text: string): EnvVar[] | string => {
	const vars: EnvVar[] = []
	for (const [i, raw] of text.split('\n').entries()) {
		const line = raw.trim()
		if (line === '' || line.startsWith('#')) continue
		const eq = line.indexOf('=')
		if (eq <= 0) return `Test data line ${i + 1}: use KEY=value`
		vars.push({
			key: line.slice(0, eq).trim(),
			value: line.slice(eq + 1).trim(),
		})
	}
	return vars
}

export const getTestTools = (): Promise<TestTools> =>
	invoke<TestTools>('get_test_tools')

export const inspectTestFolder = (
	path: string,
	kind: RunKind,
): Promise<TestFolder> =>
	invoke<TestFolder>('inspect_test_folder', { path, kind })

export const startTestRun = (spec: RunSpec): Promise<TestRun[]> =>
	invoke<TestRun[]>('start_test_run', { spec })

export const stopTestRun = (id: string): Promise<void> =>
	invoke<void>('stop_test_run', { id })

export const listTestRuns = (): Promise<TestRun[]> =>
	invoke<TestRun[]>('list_test_runs')

export const setInputOverride = (
	serial: string,
	allow: boolean,
): Promise<boolean> => invoke<boolean>('set_input_override', { serial, allow })

export const startMaestroStudio = (serial: string): Promise<TerminalStarted> =>
	invoke<TerminalStarted>('start_maestro_studio', { serial })

export const showTestReport = (id: string): Promise<TerminalStarted> =>
	invoke<TerminalStarted>('show_test_report', { id })

export const startCodegen = (
	folder: string,
	browser: CodegenBrowser,
	url: string,
): Promise<TerminalStarted> =>
	invoke<TerminalStarted>('start_codegen', { folder, browser, url })

export const startUiMode = (folder: string): Promise<TerminalStarted> =>
	invoke<TerminalStarted>('start_ui_mode', { folder })

export const onTestRunsChanged = (
	handler: (runs: TestRun[]) => void,
): Promise<UnlistenFn> =>
	listen<TestRun[]>('test-runs-changed', (event) => handler(event.payload))

export const runTerminal = (testRun: TestRun): TerminalStarted | null =>
	testRun.terminalId === null
		? null
		: {
				id: testRun.terminalId,
				serial: testRun.serials[0] ?? null,
				title: testRun.target,
				kind: 'run',
				project: null,
				command: null,
				cwd: testRun.folder,
				shell: null,
			}
