import './TestsPanel.css'

import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { open } from '@tauri-apps/plugin-dialog'
import { type JSX, useEffect, useState } from 'react'

import { warn } from '../lib/log'
import {
	type EnvVar,
	getTestTools,
	inspectTestFolder,
	type RunSpec,
	startMaestroStudio,
	stopTestRun,
	type TestFolder,
	type TestRun,
	type TestTools,
} from '../lib/testrun'
import {
	closeSideTerminal,
	openSideTerminal,
	useSideTerminals,
} from '../state/side-terminals'
import { setTestFolder, useTestFolder } from '../state/test-folders'
import { isActive, specOf, startRuns, useTestRuns } from '../state/test-runs'
import { Icon } from './Icon'
import { RunList } from './RunList'

const INSTALL_COMMAND = 'curl -fsSL "https://get.maestro.mobile.dev" | bash'

interface Loaded {
	path: string
	folder: TestFolder | null
	error: string | null
}

interface Draft {
	picked: ReadonlySet<string>
	envText: string
}

const NO_DRAFT: Draft = { picked: new Set(), envText: '' }
// Kept while the app runs, never saved: test data can hold passwords.
const drafts = new Map<string, Draft>()

const parseEnv = (text: string): EnvVar[] | string => {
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

const describe = (run: TestRun): string =>
	run.serials.length > 1
		? `${run.target} · ${run.serials.length} devices`
		: run.target

interface TestsPanelProps {
	serial: string
	deviceName: string
}

export const TestsPanel = ({
	serial,
	deviceName,
}: TestsPanelProps): JSX.Element => {
	const surface = `maestro:${serial}`
	const folderPath = useTestFolder('maestro')
	const [loaded, setLoaded] = useState<Loaded | null>(null)
	const [reloads, setReloads] = useState(0)
	const [tools, setTools] = useState<TestTools | null>(null)
	const [checks, setChecks] = useState(0)
	const [draft, setDraftState] = useState<Draft>(
		() => drafts.get(serial) ?? NO_DRAFT,
	)
	const [starting, setStarting] = useState(false)
	const [problem, setProblem] = useState<string | null>(null)
	const runs = useTestRuns().filter(
		(run) => run.kind === 'maestro' && run.serials.includes(serial),
	)
	const active = runs.find(isActive) ?? null
	const studio =
		useSideTerminals(surface).find((side) => side.slot === 'studio') ?? null

	useEffect(() => {
		let live = true
		getTestTools().then(
			(next) => {
				if (live) setTools(next)
			},
			(e: unknown) => {
				void warn(`tests: tool check failed: ${String(e)}`)
			},
		)
		return (): void => {
			live = false
		}
	}, [checks])

	useEffect(() => {
		if (folderPath === null) return
		let live = true
		inspectTestFolder(folderPath, 'maestro').then(
			(folder) => {
				if (live) setLoaded({ path: folderPath, folder, error: null })
			},
			(e: unknown) => {
				if (live) {
					setLoaded({
						path: folderPath,
						folder: null,
						error: String(e),
					})
				}
			},
		)
		return (): void => {
			live = false
		}
	}, [folderPath, reloads])

	const current = loaded?.path === folderPath ? loaded : null
	const folder = current?.folder ?? null
	const flows = folder?.flows ?? []
	const picked = flows.filter((flow) => draft.picked.has(flow))

	const setDraft = (next: Draft): void => {
		drafts.set(serial, next)
		setDraftState(next)
	}

	const togglePicked = (flow: string): void => {
		const next = new Set(draft.picked)
		if (next.has(flow)) next.delete(flow)
		else next.add(flow)
		setDraft({ ...draft, picked: next })
	}

	const fail = (what: string, e: unknown): void => {
		void warn(`tests on ${serial}: ${what} failed: ${String(e)}`)
		setProblem(String(e))
	}

	const chooseFolder = (): void => {
		open({
			directory: true,
			multiple: false,
			title: 'Choose a folder of Maestro flows',
		})
			.then((path) => {
				if (typeof path === 'string') setTestFolder('maestro', path)
			})
			.catch((e: unknown) => fail('folder picker', e))
	}

	const start = (spec: RunSpec): void => {
		setProblem(null)
		setStarting(true)
		startRuns(spec)
			.catch((e: unknown) => fail('run', e))
			.finally(() => setStarting(false))
	}

	const run = (): void => {
		if (!folder) return
		const env = parseEnv(draft.envText)
		if (typeof env === 'string') {
			setProblem(env)
			return
		}
		start({
			kind: 'maestro',
			serials: [serial],
			folder: folder.path,
			flows: picked,
			env,
		})
	}

	const runAgain = (previous: TestRun): void => {
		const spec = specOf(previous)
		if (spec) start(spec)
		else run()
	}

	const toggleStudio = (): void => {
		if (studio) {
			closeSideTerminal(surface, 'studio')
			return
		}
		setProblem(null)
		openSideTerminal(surface, 'studio', () =>
			startMaestroStudio(serial),
		).catch((e: unknown) => fail('Maestro Studio', e))
	}

	const copyInstall = (): void => {
		writeText(INSTALL_COMMAND).catch((e: unknown) => fail('copy', e))
	}

	if (tools?.maestro === null) {
		return (
			<div className='tests-panel'>
				<div className='tests-missing'>
					<p className='tests-missing-title'>
						<Icon name='play' />
						Maestro isn't installed
					</p>
					<p>
						Install it from Git Bash, then check again. Maestro runs
						flows on {deviceName} and needs Java 17 or newer.
					</p>
					<div className='tests-command'>
						<code>{INSTALL_COMMAND}</code>
						<button onClick={copyInstall} title='Copy the command'>
							<Icon name='copy' />
							Copy
						</button>
					</div>
					<p className='muted'>
						ad3.vyu looks for maestro.bat on PATH and in
						.maestro\bin in your user folder.
					</p>
					<button onClick={() => setChecks((n) => n + 1)}>
						<Icon name='refresh' />
						Check again
					</button>
					{problem && <p className='err'>{problem}</p>}
				</div>
			</div>
		)
	}

	const blocked =
		folder === null
			? 'Choose a flows folder first'
			: flows.length === 0
				? 'This folder has no flows'
				: active
					? 'A run is already going on this device'
					: studio
						? 'Close Maestro Studio first: both drive the device'
						: null

	return (
		<div className='tests-panel'>
			<div className='tests-bar'>
				{folderPath === null ? (
					<button onClick={chooseFolder}>
						<Icon name='folderOpen' />
						Choose flows folder…
					</button>
				) : (
					<span className='tests-folder'>
						<Icon name='folder' />
						<span className='tests-folder-name' title={folderPath}>
							{folder?.name ?? folderPath}
						</span>
						<button
							className='icon-button'
							onClick={() => setReloads((n) => n + 1)}
							title='Read the folder again'
							aria-label='Read the folder again'
						>
							<Icon name='refresh' />
						</button>
						<button onClick={chooseFolder}>Change…</button>
					</span>
				)}
				<span className='spacer' />
				{active ? (
					<button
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
						className='primary filled'
						disabled={blocked !== null || starting}
						title={blocked ?? `Run on ${deviceName}`}
						onClick={run}
					>
						<Icon name='play' />
						{picked.length > 0
							? `Run ${picked.length === 1 ? '1 flow' : `${picked.length} flows`}`
							: 'Run all'}
					</button>
				)}
				<button
					disabled={!studio && active !== null}
					title={
						studio
							? 'Stop Maestro Studio'
							: 'Build flows by clicking through the app in Maestro Studio'
					}
					onClick={toggleStudio}
				>
					<Icon name={studio ? 'close' : 'open'} />
					{studio ? 'Close Studio' : 'Maestro Studio'}
				</button>
			</div>
			{problem && <p className='tests-problem err'>{problem}</p>}
			<div className='tests-body'>
				<div className='tests-side'>
					{folderPath === null ? (
						<p className='muted'>
							Pick a folder of Maestro flows: YAML files with an
							appId line. A .maestro folder inside it is used when
							there is one.
						</p>
					) : current?.error ? (
						<p className='err'>{current.error}</p>
					) : folder === null ? (
						<p className='muted'>Reading the folder…</p>
					) : (
						<fieldset className='tests-flows'>
							<legend>
								Flows
								{picked.length > 0 && (
									<button
										className='tests-clear'
										onClick={() =>
											setDraft({
												...draft,
												picked: new Set(),
											})
										}
									>
										Clear
									</button>
								)}
							</legend>
							{flows.map((flow) => (
								<label key={flow}>
									<input
										type='checkbox'
										checked={draft.picked.has(flow)}
										onChange={() => togglePicked(flow)}
									/>
									<span>{flow}</span>
								</label>
							))}
							<p className='tests-hint'>
								{picked.length > 0
									? 'Runs the checked flows.'
									: 'None checked runs them all.'}
							</p>
						</fieldset>
					)}
					{tools?.maestro && tools.javaHome === null && (
						<p className='tests-hint warn'>
							No JAVA_HOME or Android Studio JBR found: Maestro
							uses the java on PATH, which must be 17 or newer.
						</p>
					)}
					<label className='tests-env'>
						<span>Test data</span>
						<textarea
							value={draft.envText}
							spellCheck={false}
							placeholder={'USERNAME=cashier\nPIN=1234'}
							onChange={(e) =>
								setDraft({ ...draft, envText: e.target.value })
							}
						/>
						<span className='tests-hint'>
							One KEY=value per line, used in flows as ${'{KEY}'}.
							Kept until ad3.vyu closes, never saved.
						</span>
					</label>
				</div>
				<RunList
					runs={runs}
					surface={surface}
					describe={describe}
					onRunAgain={runAgain}
				/>
			</div>
		</div>
	)
}
