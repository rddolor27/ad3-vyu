import './WebTests.css'

import { open } from '@tauri-apps/plugin-dialog'
import { type JSX, useEffect, useState } from 'react'

import { warn } from '../lib/log'
import {
	type BrowserTarget,
	CODEGEN_BROWSERS,
	type CodegenBrowser,
	inspectTestFolder,
	type RunSpec,
	startCodegen,
	startUiMode,
	stopTestRun,
	type TestFolder,
	type TestRun,
} from '../lib/testrun'
import { openSideTerminal } from '../state/side-terminals'
import { setTestFolder, useTestFolder } from '../state/test-folders'
import { isActive, specOf, startRuns, useTestRuns } from '../state/test-runs'
import { Icon } from './Icon'
import { RunList } from './RunList'

const SURFACE = 'web'
const DEFAULT_URL = 'http://localhost:3000'

interface Loaded {
	path: string
	request: number
	folder: TestFolder | null
	error: string | null
}

interface Draft {
	targets: ReadonlySet<string> | null
	files: ReadonlySet<string>
	grep: string
	headed: boolean
	url: string
	browser: CodegenBrowser
}

// Kept while the app runs: the view unmounts when another tab opens, and
// listing a project's tests takes a few seconds.
let lastLoaded: Loaded | null = null
let lastDraft: Draft = {
	targets: null,
	files: new Set(),
	grep: '',
	headed: false,
	url: DEFAULT_URL,
	browser: 'chromium',
}

const keepDraft = (next: Draft): void => {
	lastDraft = next
}

const folderName = (path: string): string =>
	path.split(/[\\/]/).filter(Boolean).pop() ?? path

const toggled = (
	set: ReadonlySet<string>,
	item: string,
): ReadonlySet<string> => {
	const next = new Set(set)
	if (next.has(item)) next.delete(item)
	else next.add(item)
	return next
}

const describe = (testRun: TestRun): string =>
	`${folderName(testRun.folder)} · ${testRun.target}`

const isCodegenBrowser = (value: string): value is CodegenBrowser =>
	CODEGEN_BROWSERS.some((browser) => browser === value)

export const WebTests = (): JSX.Element => {
	const folderPath = useTestFolder('playwright')
	const [loaded, setLoaded] = useState<Loaded | null>(() => lastLoaded)
	const [request, setRequest] = useState(() => lastLoaded?.request ?? 0)
	const [draft, setDraftState] = useState<Draft>(() => lastDraft)
	const [starting, setStarting] = useState(false)
	const [problem, setProblem] = useState<string | null>(null)
	const runs = useTestRuns().filter(
		(testRun) => testRun.kind === 'playwright',
	)
	const active = runs.find(isActive) ?? null

	useEffect(() => {
		if (folderPath === null) return
		if (lastLoaded?.path === folderPath && lastLoaded.request === request) {
			return
		}
		let live = true
		const done = (next: Loaded): void => {
			lastLoaded = next
			if (live) setLoaded(next)
		}
		inspectTestFolder(folderPath, 'playwright').then(
			(folder) =>
				done({ path: folderPath, request, folder, error: null }),
			(e: unknown) =>
				done({
					path: folderPath,
					request,
					folder: null,
					error: String(e),
				}),
		)
		return (): void => {
			live = false
		}
	}, [folderPath, request])

	const current = loaded?.path === folderPath ? loaded : null
	const reading =
		folderPath !== null && (current === null || current.request !== request)
	const folder = current?.folder ?? null
	const projects = folder?.projects ?? []
	const targets =
		draft.targets === null
			? projects.slice(0, 1)
			: projects.filter((project) => draft.targets?.has(project))
	const files = (folder?.files ?? []).filter((file) => draft.files.has(file))

	const setDraft = (change: Partial<Draft>): void => {
		const next = { ...draft, ...change }
		keepDraft(next)
		setDraftState(next)
	}

	const fail = (what: string, e: unknown): void => {
		void warn(`web tests: ${what} failed: ${String(e)}`)
		setProblem(String(e))
	}

	const chooseFolder = (): void => {
		open({
			directory: true,
			multiple: false,
			title: 'Choose a Playwright project',
		})
			.then((path) => {
				if (typeof path === 'string') setTestFolder('playwright', path)
			})
			.catch((e: unknown) => fail('folder picker', e))
	}

	const startBrowserRun = (spec: RunSpec): void => {
		setProblem(null)
		setStarting(true)
		startRuns(spec)
			.catch((e: unknown) => fail('run', e))
			.finally(() => setStarting(false))
	}

	const runPlaywrightTests = (): void => {
		if (!folder) return
		const grep = draft.grep.trim()
		startBrowserRun({
			kind: 'playwright',
			folder: folder.path,
			targets: targets.map((name) => ({ kind: 'project', name })),
			files,
			grep: grep === '' ? null : grep,
			headed: draft.headed,
		})
	}

	const runAgain = (previous: TestRun): void => {
		const spec = specOf(previous)
		const target: BrowserTarget = { kind: 'project', name: previous.target }
		startBrowserRun(
			spec?.kind === 'playwright'
				? { ...spec, targets: [target] }
				: {
						kind: 'playwright',
						folder: previous.folder,
						targets: [target],
						files: [],
						grep: null,
						headed: false,
					},
		)
	}

	const record = (): void => {
		if (!folder) return
		setProblem(null)
		const { browser, url } = draft
		openSideTerminal(SURFACE, 'codegen', () =>
			startCodegen(folder.path, browser, url.trim()),
		).catch((e: unknown) => fail('record', e))
	}

	const uiMode = (): void => {
		if (!folder) return
		setProblem(null)
		openSideTerminal(SURFACE, 'ui', () => startUiMode(folder.path)).catch(
			(e: unknown) => fail('UI mode', e),
		)
	}

	const blocked =
		folder === null
			? 'Choose a Playwright project first'
			: targets.length === 0
				? 'Check at least one browser'
				: null

	return (
		<section className='pane pane-wide web-tests'>
			<header className='pane-header'>
				<h1>Web tests</h1>
				{folderPath === null ? (
					<button className='web-button' onClick={chooseFolder}>
						<Icon name='folderOpen' />
						Choose project…
					</button>
				) : (
					<span className='web-folder'>
						<Icon name='folder' />
						<span className='web-folder-name' title={folderPath}>
							{folder?.name ?? folderName(folderPath)}
						</span>
						<button
							className='web-button icon-button'
							disabled={reading}
							onClick={() => setRequest((n) => n + 1)}
							title='List the projects and spec files again'
							aria-label='List the projects and spec files again'
						>
							<Icon name='refresh' />
						</button>
						<button className='web-button' onClick={chooseFolder}>
							Change…
						</button>
					</span>
				)}
				<span className='spacer' />
				<button
					className='web-button'
					disabled={folder === null}
					title='Pick, watch and debug tests in Playwright UI mode'
					onClick={uiMode}
				>
					<Icon name='open' />
					Open UI mode
				</button>
			</header>
			{problem && <p className='web-problem err'>{problem}</p>}
			<div className='web-body'>
				<div className='web-side'>
					{folderPath === null ? (
						<p className='muted'>
							Choose a Playwright project: a folder with a
							playwright.config file and @playwright/test
							installed.
						</p>
					) : current?.error ? (
						<p className='err'>{current.error}</p>
					) : folder === null ? (
						<p className='muted'>Listing the tests…</p>
					) : (
						<>
							<fieldset className='web-group'>
								<legend>Browsers</legend>
								{projects.map((project) => (
									<label key={project}>
										<input
											type='checkbox'
											checked={targets.includes(project)}
											onChange={() =>
												setDraft({
													targets: toggled(
														new Set(targets),
														project,
													),
												})
											}
										/>
										<span>{project}</span>
									</label>
								))}
								<p className='web-hint'>
									Chrome and Edge show here once
									playwright.config has projects with channel
									'chrome' or 'msedge'.
								</p>
							</fieldset>
							<fieldset className='web-group'>
								<legend>
									Spec files
									{files.length > 0 && (
										<button
											className='web-clear'
											onClick={() =>
												setDraft({ files: new Set() })
											}
										>
											Clear
										</button>
									)}
								</legend>
								{folder.files.map((file) => (
									<label key={file} title={file}>
										<input
											type='checkbox'
											checked={draft.files.has(file)}
											onChange={() =>
												setDraft({
													files: toggled(
														draft.files,
														file,
													),
												})
											}
										/>
										<span>{file}</span>
									</label>
								))}
								<p className='web-hint'>
									{files.length > 0
										? 'Runs the checked files.'
										: 'None checked runs them all.'}
								</p>
							</fieldset>
							<label className='web-field'>
								<span>Filter tests</span>
								<input
									type='text'
									value={draft.grep}
									spellCheck={false}
									placeholder='Title or regex, e.g. login'
									onChange={(e) =>
										setDraft({ grep: e.target.value })
									}
								/>
							</label>
							<label className='web-check'>
								<input
									type='checkbox'
									checked={draft.headed}
									onChange={(e) =>
										setDraft({ headed: e.target.checked })
									}
								/>
								Show the browser windows
							</label>
							{reading && (
								<p className='web-hint'>
									Listing the tests again…
								</p>
							)}
						</>
					)}
					<div className='web-run'>
						{active ? (
							<button
								className='web-button'
								onClick={() =>
									stopTestRun(active.id).catch((e: unknown) =>
										fail('stop', e),
									)
								}
							>
								<Icon name='stop' />
								Stop
							</button>
						) : (
							<button
								className='web-button primary filled'
								disabled={blocked !== null || starting}
								title={blocked ?? undefined}
								onClick={runPlaywrightTests}
							>
								<Icon name='play' />
								{targets.length === 1
									? 'Run on 1 browser'
									: `Run on ${targets.length} browsers`}
							</button>
						)}
					</div>
					<fieldset className='web-group web-record'>
						<legend>Record a test</legend>
						<input
							type='text'
							aria-label='Address to record on'
							value={draft.url}
							spellCheck={false}
							onChange={(e) => setDraft({ url: e.target.value })}
						/>
						<div className='web-record-row'>
							<select
								aria-label='Browser to record in'
								value={draft.browser}
								onChange={(e) => {
									if (isCodegenBrowser(e.target.value)) {
										setDraft({ browser: e.target.value })
									}
								}}
							>
								{CODEGEN_BROWSERS.map((browser) => (
									<option key={browser} value={browser}>
										{browser}
									</option>
								))}
							</select>
							<button
								className='web-button'
								disabled={folder === null}
								title='Open the address in Playwright codegen and write a test from your clicks'
								onClick={record}
							>
								<Icon name='record' />
								Record
							</button>
						</div>
					</fieldset>
				</div>
				<RunList
					runs={runs}
					surface={SURFACE}
					describe={describe}
					onRunAgain={runAgain}
				/>
			</div>
		</section>
	)
}
