import './RunAllDevices.css'

import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { type JSX, useEffect, useRef, useState } from 'react'

import type { DeviceView } from '../lib/ipc'
import { warn } from '../lib/log'
import {
	inspectTestFolder,
	parseEnv,
	stopTestRun,
	type TestFolder,
	type TestRun,
} from '../lib/testrun'
import { setTestFolder, useTestFolder } from '../state/test-folders'
import { isActive, startRuns, useTestRuns } from '../state/test-runs'
import { Icon } from './Icon'

interface Loaded {
	path: string
	folder: TestFolder | null
	error: string | null
}

// Kept while the app runs, never saved: test data can hold passwords.
let draftEnv = ''

const plural = (n: number, word: string): string =>
	`${n} ${word}${n === 1 ? '' : 's'}`

const toggled = (
	set: ReadonlySet<string>,
	item: string,
): ReadonlySet<string> => {
	const next = new Set(set)
	if (next.has(item)) next.delete(item)
	else next.add(item)
	return next
}

interface RunAllDevicesProps {
	devices: readonly DeviceView[]
}

export const RunAllDevices = ({ devices }: RunAllDevicesProps): JSX.Element => {
	const [open, setOpen] = useState(false)
	const rootRef = useRef<HTMLDivElement>(null)
	const running = useTestRuns().filter(
		(testRun) =>
			testRun.kind === 'maestro' &&
			isActive(testRun) &&
			testRun.serials.some((serial) =>
				devices.some((device) => device.serial === serial),
			),
	)

	useEffect(() => {
		if (!open) return
		const onPointerDown = (e: PointerEvent): void => {
			const root = rootRef.current
			if (root && e.target instanceof Node && !root.contains(e.target)) {
				setOpen(false)
			}
		}
		const onKeyDown = (e: KeyboardEvent): void => {
			if (e.key === 'Escape') setOpen(false)
		}
		window.addEventListener('pointerdown', onPointerDown)
		window.addEventListener('keydown', onKeyDown)
		return (): void => {
			window.removeEventListener('pointerdown', onPointerDown)
			window.removeEventListener('keydown', onKeyDown)
		}
	}, [open])

	return (
		<div className='hidden-menu' ref={rootRef}>
			<button
				onClick={() => setOpen((shown) => !shown)}
				aria-expanded={open}
				title='Run Maestro flows on the devices in the grid'
			>
				{running.length > 0 ? (
					<span className='dot wait' />
				) : (
					<Icon name='play' />
				)}
				Run flows
				<Icon name='chevronDown' />
			</button>
			{open && <RunAllPopover devices={devices} running={running} />}
		</div>
	)
}

interface RunAllPopoverProps {
	devices: readonly DeviceView[]
	running: readonly TestRun[]
}

const RunAllPopover = ({
	devices,
	running,
}: RunAllPopoverProps): JSX.Element => {
	const folderPath = useTestFolder('maestro')
	const [loaded, setLoaded] = useState<Loaded | null>(null)
	const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set())
	const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set())
	const [envText, setEnvText] = useState(draftEnv)
	const [problem, setProblem] = useState<string | null>(null)
	const [starting, setStarting] = useState(false)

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
	}, [folderPath])

	const current = loaded?.path === folderPath ? loaded : null
	const folder = current?.folder ?? null
	const flows = folder?.flows ?? []
	const pickedFlows = flows.filter((flow) => picked.has(flow))
	const busy = new Set(running.flatMap((testRun) => testRun.serials))
	const targets = devices.filter((device) => !skipped.has(device.serial))
	const blocked =
		folder === null
			? 'Choose a flows folder first'
			: flows.length === 0
				? 'This folder has no flows'
				: targets.length === 0
					? 'Check at least one device'
					: targets.some((device) => busy.has(device.serial))
						? 'A checked device already has a run going'
						: null

	const fail = (what: string, e: unknown): void => {
		void warn(`grid flows: ${what} failed: ${String(e)}`)
		setProblem(String(e))
	}

	const chooseFolder = (): void => {
		openDialog({
			directory: true,
			multiple: false,
			title: 'Choose a folder of Maestro flows',
		})
			.then((path) => {
				if (typeof path === 'string') setTestFolder('maestro', path)
			})
			.catch((e: unknown) => fail('folder picker', e))
	}

	const runSelectedFlows = (): void => {
		if (!folder) return
		const env = parseEnv(envText)
		if (typeof env === 'string') {
			setProblem(env)
			return
		}
		setProblem(null)
		setStarting(true)
		startRuns({
			kind: 'maestro',
			serials: targets.map((device) => device.serial),
			folder: folder.path,
			flows: pickedFlows,
			env,
		})
			.catch((e: unknown) => fail('run', e))
			.finally(() => setStarting(false))
	}

	const stopActiveRun = (id: string): void => {
		stopTestRun(id).catch((e: unknown) => fail('stop', e))
	}

	return (
		<div className='emulator-popover run-all-popover' role='dialog'>
			{running.length > 0 && (
				<ul className='run-all-active'>
					{running.map((active) => (
						<li key={active.id}>
							<span className='state-label'>
								<span className='dot wait' />
								{active.status}
							</span>
							<span className='run-all-target'>
								{active.target} ·{' '}
								{plural(active.serials.length, 'device')}
							</span>
							<button onClick={() => stopActiveRun(active.id)}>
								<Icon name='stop' />
								Stop
							</button>
						</li>
					))}
				</ul>
			)}
			<div className='run-all-folder'>
				<Icon name='folder' />
				<span className='run-all-folder-name' title={folderPath ?? ''}>
					{folder?.name ?? folderPath ?? 'No flows folder'}
				</span>
				<button onClick={chooseFolder}>
					{folderPath === null ? 'Choose…' : 'Change…'}
				</button>
			</div>
			{current?.error && <p className='err'>{current.error}</p>}
			{folder && flows.length > 0 && (
				<fieldset className='run-all-section'>
					<legend>Flows</legend>
					{flows.map((flow) => (
						<label key={flow}>
							<input
								type='checkbox'
								checked={picked.has(flow)}
								onChange={() =>
									setPicked(toggled(picked, flow))
								}
							/>
							<span>{flow}</span>
						</label>
					))}
					<p className='run-all-hint'>
						{pickedFlows.length > 0
							? 'Runs the checked flows.'
							: 'None checked runs them all.'}
					</p>
				</fieldset>
			)}
			<fieldset className='run-all-section'>
				<legend>Devices</legend>
				{devices.map((device) => (
					<label key={device.serial} title={device.serial}>
						<input
							type='checkbox'
							checked={!skipped.has(device.serial)}
							onChange={() =>
								setSkipped(toggled(skipped, device.serial))
							}
						/>
						<span>{device.name}</span>
						{busy.has(device.serial) && (
							<span className='run-all-busy'>running</span>
						)}
					</label>
				))}
			</fieldset>
			<label className='run-all-env'>
				<span>Test data</span>
				<textarea
					value={envText}
					spellCheck={false}
					placeholder={'USERNAME=cashier\nPIN=1234'}
					onChange={(e) => {
						draftEnv = e.target.value
						setEnvText(e.target.value)
					}}
				/>
			</label>
			{problem && <p className='err run-all-problem'>{problem}</p>}
			<div className='run-all-footer'>
				<span className='run-all-hint'>
					Each device runs every flow. Output is in its Tests panel.
				</span>
				<button
					className='primary filled'
					disabled={blocked !== null || starting}
					title={blocked ?? undefined}
					onClick={runSelectedFlows}
				>
					<Icon name='play' />
					Run on {plural(targets.length, 'device')}
				</button>
			</div>
		</div>
	)
}
