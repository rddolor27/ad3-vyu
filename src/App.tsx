import { type JSX, lazy, Suspense, useEffect, useState } from 'react'

import { BrandMark } from './components/BrandMark'
import { DeviceGrid } from './components/DeviceGrid'
import { DevicePane } from './components/DevicePane'
import { DeviceTabs } from './components/DeviceTabs'
import { EmulatorManager } from './components/EmulatorManager'
import { Icon } from './components/Icon'
import { StatusBar } from './components/StatusBar'
import { type AdbStatus, setDeviceName, setVisibleDevice } from './lib/ipc'
import { error } from './lib/log'
import { FOCUS_LOG_FILTER_EVENT } from './lib/logcat'
import { hasCommandModifier } from './lib/platform'
import { useDevices } from './state/devices'
import { useLoopbackCheck } from './state/transport'

const WebTests = lazy(() =>
	import('./components/WebTests').then((m) => ({ default: m.WebTests })),
)

export const App = (): JSX.Element => {
	const { devices, adb } = useDevices()
	const loopback = useLoopbackCheck()
	const [selected, setSelected] = useState<string | null>(null)
	const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set())
	const [grid, setGrid] = useState(false)
	const [web, setWeb] = useState(false)
	const [gridTools, setGridTools] = useState<HTMLElement | null>(null)
	const [emulatorsOpen, setEmulatorsOpen] = useState(false)
	const current =
		devices.find((d) => d.serial === selected) ?? devices[0] ?? null
	const currentSerial = current?.serial ?? null
	const onlineDevices = devices.filter((d) => d.state === 'device' && !d.gone)
	const showGrid = grid && !web && onlineDevices.length > 0
	const visibleSerial = showGrid || web ? null : currentSerial

	// The hub replaces a session for the same screen, so the grid and a
	// device pane must never mirror it at once.
	const selectGrid = (): void => {
		setWeb(false)
		setGrid(true)
	}

	const selectWeb = (): void => {
		setGrid(false)
		setWeb(true)
	}

	const select = (serial: string): void => {
		setVisited((prev) => {
			const keep = [serial, currentSerial].filter(
				(s): s is string => s !== null && !prev.has(s),
			)
			return keep.length === 0 ? prev : new Set([...prev, ...keep])
		})
		setGrid(false)
		setWeb(false)
		setSelected(serial)
	}

	useEffect(() => {
		void setVisibleDevice(visibleSerial)
		const onFocus = (): void => void setVisibleDevice(visibleSerial)
		window.addEventListener('focus', onFocus)
		return (): void => window.removeEventListener('focus', onFocus)
	}, [visibleSerial])

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent): void => {
			// ⌘Tab is the macOS app switcher: cycling stays on Ctrl+Tab.
			const hasModifier =
				e.key === 'Tab'
					? e.ctrlKey && !e.metaKey
					: hasCommandModifier(e)
			if (!hasModifier || e.altKey) return
			if (e.target instanceof HTMLInputElement) return
			const handled = (): void => {
				e.preventDefault()
				e.stopPropagation()
			}
			if (e.shiftKey && e.code === 'KeyL') {
				handled()
				window.dispatchEvent(new Event(FOCUS_LOG_FILTER_EVENT))
				return
			}
			if (devices.length === 0) return
			if (e.key === 'Tab') {
				handled()
				const index = devices.findIndex(
					(d) => d.serial === currentSerial,
				)
				const direction = e.shiftKey ? -1 : 1
				const next =
					devices[
						(index + direction + devices.length) % devices.length
					]
				if (next) select(next.serial)
				return
			}
			const digit = /^Digit([1-9])$/.exec(e.code)
			if (!digit || e.shiftKey) return
			handled()
			const target = devices[Number(digit[1]) - 1]
			if (target) select(target.serial)
		}
		window.addEventListener('keydown', onKeyDown, { capture: true })
		return (): void =>
			window.removeEventListener('keydown', onKeyDown, { capture: true })
	})

	const rename = (serial: string, name: string): void => {
		setDeviceName(serial, name).catch((e: unknown) => {
			void error(`renaming ${serial} failed: ${String(e)}`)
		})
	}

	// Opened panes stay mounted and a hidden screen keeps its last frame, so returning never shows a black canvas.
	const mounted =
		showGrid || web
			? []
			: devices.filter(
					(d) => d.serial === currentSerial || visited.has(d.serial),
				)

	return (
		<div className='app'>
			<header className='topbar'>
				<DeviceTabs
					devices={devices}
					selected={currentSerial}
					onSelect={select}
					onRename={rename}
					onSelectGrid={onlineDevices.length > 0 ? selectGrid : null}
					gridSelected={showGrid}
					onSelectWeb={selectWeb}
					webSelected={web}
				/>
				<span className='topbar-tools' ref={setGridTools} />
				<EmulatorManager
					open={emulatorsOpen}
					onOpenChange={setEmulatorsOpen}
					onOpen={select}
				/>
			</header>
			<main className='content'>
				{!current && !web && (
					<NoDevices
						adb={adb}
						onOpenEmulators={() => setEmulatorsOpen(true)}
					/>
				)}
				{web && (
					<Suspense fallback={null}>
						<WebTests />
					</Suspense>
				)}
				{showGrid && (
					<DeviceGrid
						devices={onlineDevices}
						onOpen={select}
						toolsSlot={gridTools}
					/>
				)}
				{mounted.map((device) => (
					<div
						key={device.serial}
						className='pane-slot'
						hidden={device.serial !== currentSerial}
					>
						<DevicePane device={device} />
					</div>
				))}
			</main>
			<StatusBar
				adb={adb}
				onlineCount={
					devices.filter((d) => d.state === 'device' && !d.gone)
						.length
				}
				loopback={loopback}
			/>
		</div>
	)
}

interface NoDevicesProps {
	adb: AdbStatus
	onOpenEmulators: () => void
}

const NoDevices = ({ adb, onOpenEmulators }: NoDevicesProps): JSX.Element => (
	<section className='empty'>
		<BrandMark frame live={!adb.connected} />
		{adb.connected ? (
			<>
				<h1>No devices</h1>
				<p className='muted'>
					Connect a device over USB with USB debugging turned on, or
					start one under Emulators.
				</p>
				<div className='empty-actions'>
					<button
						type='button'
						className='primary filled'
						aria-haspopup='dialog'
						onClick={onOpenEmulators}
					>
						<Icon name='phone' />
						Open Emulators
					</button>
				</div>
			</>
		) : (
			<>
				<h1>Waiting for the adb server</h1>
				<p className='muted'>{adb.error ?? 'Connecting…'}</p>
			</>
		)}
	</section>
)
