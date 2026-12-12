import './RunList.css'

import { type JSX, useEffect, useRef, useState } from 'react'

import { elapsedText, type Tone } from '../lib/device-state'
import { revealFile } from '../lib/ipc'
import { warn } from '../lib/log'
import {
	type CaseResult,
	type Outcome,
	type RunStatus,
	runTerminal,
	showTestReport,
	stopTestRun,
	type TestRun,
} from '../lib/testrun'
import { useNote } from '../state/note'
import {
	closeSideTerminal,
	openSideTerminal,
	type SideSlot,
	type SideTerminal,
	useSideTerminals,
} from '../state/side-terminals'
import { isActive } from '../state/test-runs'
import { Icon } from './Icon'
import { TerminalView } from './TerminalView'

const RUN_TONE: Record<RunStatus, Tone> = {
	queued: 'wait',
	running: 'wait',
	passed: 'ok',
	failed: 'bad',
	stopped: 'idle',
	error: 'bad',
}

const TICK_MS = 1000
const FAILURES_SHOWN = 10
const LONG_LINE = 120

type OutputTab = 'run' | SideSlot

const plural = (n: number, word: string): string =>
	`${n} ${word}${n === 1 ? '' : 's'}`

const fileName = (path: string): string => path.split(/[\\/]/).pop() ?? path

const hasReport = (run: TestRun): boolean =>
	run.kind === 'playwright' &&
	(run.status === 'passed' || run.status === 'failed')

// The newest running run, else the next queued one, else the newest.
const defaultRun = (runs: readonly TestRun[]): TestRun | null => {
	const newestFirst = [...runs].reverse()
	return (
		newestFirst.find((run) => run.status === 'running') ??
		runs.find(isActive) ??
		newestFirst[0] ??
		null
	)
}

const waitingText = (run: TestRun | null): string => {
	if (!run) return 'Run output appears here.'
	switch (run.status) {
		case 'queued':
			return 'Waiting to start…'
		case 'stopped':
			return 'Stopped before it started.'
		default:
			return "This run didn't start."
	}
}

interface RunListProps {
	runs: readonly TestRun[]
	surface: string
	describe: (run: TestRun) => string
	onRunAgain: (run: TestRun) => void
}

export const RunList = ({
	runs,
	surface,
	describe,
	onRunAgain,
}: RunListProps): JSX.Element => {
	const { note, showNote } = useNote()
	const sides = useSideTerminals(surface)
	const [chosen, setChosen] = useState<string | null>(null)
	const [tab, setTab] = useState<OutputTab>('run')

	const rowsRef = useRef<HTMLDivElement>(null)
	const latestId = runs[runs.length - 1]?.id ?? null
	const [seenLatest, setSeenLatest] = useState(latestId)
	if (latestId !== seenLatest) {
		setSeenLatest(latestId)
		setChosen(null)
		setTab('run')
	}

	useEffect(() => {
		rowsRef.current?.scrollTo({ top: 0 })
	}, [latestId])

	const sideIds = sides.map((side) => side.terminal.id).join(' ')
	const [seenSides, setSeenSides] = useState(sideIds)
	if (sideIds !== seenSides) {
		const before = seenSides.split(' ')
		const added = sides.find((side) => !before.includes(side.terminal.id))
		setSeenSides(sideIds)
		if (added) setTab(added.slot)
	}

	const selected = runs.find((run) => run.id === chosen) ?? defaultRun(runs)
	const shown: OutputTab =
		tab !== 'run' && sides.some((side) => side.slot === tab) ? tab : 'run'
	const term = selected ? runTerminal(selected) : null

	const fail = (what: string, e: unknown): void => {
		void warn(`test runs: ${what} failed: ${String(e)}`)
		showNote(String(e), { error: true })
	}

	const reveal = (path: string): void => {
		revealFile(path).catch((e: unknown) => fail('reveal', e))
	}

	const stop = (run: TestRun): void => {
		stopTestRun(run.id).catch((e: unknown) => fail('stop', e))
	}

	const report = (run: TestRun): void => {
		openSideTerminal(surface, 'report', () => showTestReport(run.id)).catch(
			(e: unknown) => fail('report', e),
		)
	}

	const restartSide = (side: SideTerminal): void => {
		openSideTerminal(surface, side.slot, side.start).catch((e: unknown) =>
			fail(side.terminal.title, e),
		)
	}

	const choose = (run: TestRun): void => {
		setChosen(run.id)
		setTab('run')
	}

	return (
		<div className='run-list'>
			<div className='run-rows' ref={rowsRef}>
				{note && (
					<p
						className={note.error ? 'run-note err' : 'run-note'}
						role='status'
					>
						{note.text}
					</p>
				)}
				{runs.length === 0 ? (
					<p className='run-empty muted'>No runs yet.</p>
				) : (
					<ul>
						{[...runs].reverse().map((run) => (
							<RunRow
								key={run.id}
								run={run}
								title={describe(run)}
								selected={run.id === selected?.id}
								othersActive={
									runs.filter(
										(other) =>
											other.batch === run.batch &&
											other.id !== run.id &&
											isActive(other),
									).length
								}
								onSelect={() => choose(run)}
								onStop={() => stop(run)}
								onReport={() => report(run)}
								onReveal={reveal}
							/>
						))}
					</ul>
				)}
			</div>
			<div className='run-output'>
				<div className='run-output-tabs' role='tablist'>
					<button
						className='run-output-tab'
						role='tab'
						aria-selected={shown === 'run'}
						title={selected ? describe(selected) : undefined}
						onClick={() => setTab('run')}
					>
						<Icon name='terminal' />
						Output
					</button>
					{sides.map((side) => (
						<span key={side.slot} className='run-output-side'>
							<button
								className='run-output-tab'
								role='tab'
								aria-selected={shown === side.slot}
								onClick={() => setTab(side.slot)}
							>
								<Icon name='terminal' />
								{side.terminal.title}
							</button>
							<button
								className='run-output-close'
								aria-label={`Close ${side.terminal.title}`}
								title={`Stop ${side.terminal.title}`}
								onClick={() =>
									closeSideTerminal(surface, side.slot)
								}
							>
								<Icon name='close' size={14} />
							</button>
						</span>
					))}
				</div>
				<div className='run-output-body'>
					{selected && term && (
						<TerminalView
							key={term.id}
							session={term}
							hidden={shown !== 'run'}
							onRestart={() => onRunAgain(selected)}
						/>
					)}
					{!term && shown === 'run' && (
						<p className='run-waiting muted'>
							{waitingText(selected)}
						</p>
					)}
					{sides.map((side) => (
						<TerminalView
							key={side.terminal.id}
							session={side.terminal}
							hidden={shown !== side.slot}
							onRestart={() => restartSide(side)}
						/>
					))}
				</div>
			</div>
		</div>
	)
}

interface RunRowProps {
	run: TestRun
	title: string
	selected: boolean
	othersActive: number
	onSelect: () => void
	onStop: () => void
	onReport: () => void
	onReveal: (path: string) => void
}

const RunRow = ({
	run,
	title,
	selected,
	othersActive,
	onSelect,
	onStop,
	onReport,
	onReveal,
}: RunRowProps): JSX.Element => {
	const failures = run.results.filter((c) => c.outcome === 'failed')
	return (
		<li className={selected ? 'run-row selected' : 'run-row'}>
			<button
				className='run-main'
				aria-current={selected}
				onClick={onSelect}
			>
				<span className='state-label'>
					<span className={`dot ${RUN_TONE[run.status]}`} />
					{run.status}
				</span>
				<span className='run-title' title={title}>
					{title}
				</span>
				<RunTime
					startedAtMs={run.startedAtMs}
					endedAtMs={run.endedAtMs}
				/>
			</button>
			<Counts results={run.results} />
			{run.error && <p className='run-error err'>{run.error}</p>}
			{run.warnings.length > 0 && (
				<details className='run-more'>
					<summary className='warn'>
						{plural(run.warnings.length, 'warning')}
					</summary>
					<ul>
						{run.warnings.map((warning, i) => (
							<li key={i}>{warning}</li>
						))}
					</ul>
				</details>
			)}
			{failures.length > 0 && (
				<ul className='run-failures'>
					{failures.slice(0, FAILURES_SHOWN).map((result, i) => (
						<FailedCase key={i} result={result} />
					))}
					{failures.length > FAILURES_SHOWN && (
						<li className='muted'>
							and {failures.length - FAILURES_SHOWN} more
						</li>
					)}
				</ul>
			)}
			{run.screenshots.length > 0 && (
				<details className='run-more'>
					<summary>
						{plural(run.screenshots.length, 'screenshot')}
					</summary>
					<ul>
						{run.screenshots.map((path) => (
							<li key={path}>
								<button
									className='run-file'
									title={path}
									onClick={() => onReveal(path)}
								>
									{fileName(path)}
								</button>
							</li>
						))}
					</ul>
				</details>
			)}
			<div className='run-actions'>
				{isActive(run) && (
					<button
						title={
							othersActive > 0
								? `Stop this run and the ${plural(othersActive, 'other run')} started with it`
								: 'Stop this run'
						}
						onClick={onStop}
					>
						<Icon name='stop' />
						Stop
					</button>
				)}
				{hasReport(run) && (
					<button
						title='Serve the HTML report and open it in the browser'
						onClick={onReport}
					>
						<Icon name='open' />
						Report
					</button>
				)}
				<button
					title='Show the run files: the JUnit report, logs and screenshots'
					onClick={() => onReveal(run.artifacts)}
				>
					<Icon name='folderOpen' />
					Files
				</button>
			</div>
		</li>
	)
}

interface CountsProps {
	results: readonly CaseResult[]
}

const Counts = ({ results }: CountsProps): JSX.Element | null => {
	const count = (outcome: Outcome): number =>
		results.filter((c) => c.outcome === outcome).length
	const passed = count('passed')
	const failed = count('failed')
	const skipped = count('skipped')
	if (passed + failed + skipped === 0) return null
	return (
		<p className='run-counts'>
			{passed > 0 && <span>{passed} passed</span>}
			{failed > 0 && <span className='err'>{failed} failed</span>}
			{skipped > 0 && <span>{skipped} skipped</span>}
		</p>
	)
}

interface FailedCaseProps {
	result: CaseResult
}

const FailedCase = ({ result }: FailedCaseProps): JSX.Element => {
	const message = result.message?.trim() ?? ''
	const [first = '', ...rest] = message.split('\n')
	const long = rest.length > 0 || first.length > LONG_LINE
	const name = (
		<span className='run-case-name' title={result.suite}>
			{result.name}
		</span>
	)
	return (
		<li className='run-case'>
			{long ? (
				<details>
					<summary>
						{name}
						<span className='run-case-line'>{first}</span>
					</summary>
					<pre>{message}</pre>
				</details>
			) : (
				<>
					{name}
					{first && <span className='run-case-line'>{first}</span>}
				</>
			)}
		</li>
	)
}

interface RunTimeProps {
	startedAtMs: number | null
	endedAtMs: number | null
}

const RunTime = ({
	startedAtMs,
	endedAtMs,
}: RunTimeProps): JSX.Element | null => {
	const [now, setNow] = useState(0)
	const ticking = startedAtMs !== null && endedAtMs === null

	useEffect(() => {
		if (!ticking) return
		const tick = (): void => setNow(Date.now())
		const first = window.setTimeout(tick, 0)
		const timer = window.setInterval(tick, TICK_MS)
		return (): void => {
			window.clearTimeout(first)
			window.clearInterval(timer)
		}
	}, [ticking])

	if (startedAtMs === null) return null
	const end = endedAtMs ?? Math.max(now, startedAtMs)
	return (
		<span
			className='run-time'
			title={`Started at ${new Date(startedAtMs).toLocaleTimeString()}`}
		>
			{elapsedText(end - startedAtMs)}
		</span>
	)
}
