import type { UnlistenFn } from '@tauri-apps/api/event'
import { useCallback, useEffect, useRef, useState } from 'react'

import {
	cancelSystemImageInstall,
	getSystemImageInstall,
	type InstallProgress,
	installSystemImage,
	onSystemImageProgress,
	type RemoteImage,
} from '../lib/ipc'
import { info, warn } from '../lib/log'
import { imageShortLabel, isInstallFinished } from '../lib/system-images'

const FAILED_TEXT = 'The install failed.'

export interface InstallFailure {
	id: string
	error: string
}

export interface SystemImageInstall {
	active: InstallProgress | null
	failure: InstallFailure | null
	startImageInstall: (image: RemoteImage, acceptLicense: boolean) => void
	cancel: () => void
	dismiss: (id: string) => void
}

// Rust's SysImgError::Cancelled message.
const CANCELLED = 'installation cancelled'

// The event and the command result both end an install; the first one wins.
export const useSystemImageInstall = (
	onInstalled: (label: string | null) => void,
): SystemImageInstall => {
	const [active, setActive] = useState<InstallProgress | null>(null)
	const [failure, setFailure] = useState<InstallFailure | null>(null)
	const activeRef = useRef<InstallProgress | null>(null)
	const labelRef = useRef<{ id: string; label: string } | null>(null)
	const cancelRequested = useRef(false)

	const track = useCallback((next: InstallProgress | null): void => {
		activeRef.current = next
		setActive(next)
	}, [])

	const settle = useCallback(
		(id: string, next: InstallFailure | null): boolean => {
			if (activeRef.current?.id !== id) return false
			track(null)
			setFailure(next)
			return true
		},
		[track],
	)

	const finish = useCallback(
		(id: string): void => {
			const label =
				labelRef.current?.id === id ? labelRef.current.label : null
			if (settle(id, null)) onInstalled(label)
		},
		[settle, onInstalled],
	)

	const apply = useCallback(
		(progress: InstallProgress): void => {
			const { id, phase } = progress
			if (!isInstallFinished(progress)) {
				track(progress)
			} else if (phase === 'done') {
				finish(id)
			} else if (phase === 'failed') {
				settle(id, { id, error: progress.error ?? FAILED_TEXT })
			} else {
				settle(id, null)
			}
		},
		[track, settle, finish],
	)

	// Subscribe first, then ask: a snapshot never overwrites a newer event.
	useEffect(() => {
		let live = true
		let finishedEarly = false
		const unlisteners: UnlistenFn[] = []

		const subscribeAndLoadInstall = async (): Promise<void> => {
			const unlisten = await onSystemImageProgress((progress) => {
				if (!live) return
				if (isInstallFinished(progress)) finishedEarly = true
				apply(progress)
			})
			if (!live) {
				unlisten()
				return
			}
			unlisteners.push(unlisten)
			const running = await getSystemImageInstall()
			if (
				live &&
				!finishedEarly &&
				running !== null &&
				!isInstallFinished(running) &&
				activeRef.current === null
			) {
				track(running)
			}
		}
		subscribeAndLoadInstall().catch((e: unknown) => {
			void warn(`system image install state unavailable: ${String(e)}`)
		})

		return (): void => {
			live = false
			unlisteners.forEach((unlisten) => unlisten())
		}
	}, [apply, track])

	const startImageInstall = (
		image: RemoteImage,
		acceptLicense: boolean,
	): void => {
		const { id } = image
		if (activeRef.current !== null) return
		cancelRequested.current = false
		labelRef.current = { id, label: imageShortLabel(image) }
		setFailure(null)
		track({ id, phase: 'downloading', received: 0, total: 0, error: null })
		installSystemImage(id, acceptLicense)
			.then(() => {
				void info(`installed system image ${id}`)
				finish(id)
			})
			.catch((e: unknown) => {
				if (cancelRequested.current || String(e) === CANCELLED) {
					void info(`system image ${id} install cancelled`)
					settle(id, null)
					return
				}
				void warn(`installing system image ${id} failed: ${String(e)}`)
				settle(id, { id, error: String(e) })
			})
	}

	const cancel = (): void => {
		cancelRequested.current = true
		cancelSystemImageInstall().catch((e: unknown) => {
			cancelRequested.current = false
			void warn(
				`cancelling the system image install failed: ${String(e)}`,
			)
		})
	}

	const dismiss = useCallback((id: string): void => {
		setFailure((current) => (current?.id === id ? null : current))
	}, [])

	return { active, failure, startImageInstall, cancel, dismiss }
}
