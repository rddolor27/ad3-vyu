import './EmulatorManager.css'

import { type JSX, useCallback, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { avdTitle } from '../lib/avd'
import type { Avd } from '../lib/ipc'
import { useAvdActions, useAvds } from '../state/avds'
import { useModal } from '../state/modal'
import { useSystemImageInstall } from '../state/system-image-install'
import { useSystemImages } from '../state/system-images'
import { useToast } from '../state/toast'
import { AvdList } from './AvdList'
import { CreateAvdForm } from './CreateAvdForm'
import { EmulatorToast } from './EmulatorToast'
import { Icon } from './Icon'
import { SystemImages } from './SystemImages'

interface EmulatorManagerProps {
	open: boolean
	onOpenChange: (open: boolean) => void
	onOpen: (serial: string) => void
}

export const EmulatorManager = ({
	open,
	onOpenChange,
	onOpen,
}: EmulatorManagerProps): JSX.Element => {
	const close = useCallback((): void => onOpenChange(false), [onOpenChange])

	return (
		<div className='emulator-menu'>
			<button
				onClick={() => onOpenChange(true)}
				aria-haspopup='dialog'
				aria-expanded={open}
				title='Create and manage Android emulators'
			>
				<Icon name='phone' />
				Emulators
			</button>
			{open &&
				createPortal(
					<EmulatorDialog onOpen={onOpen} onClose={close} />,
					document.body,
				)}
		</div>
	)
}

type View = 'list' | 'create' | 'images'
type ImagesOrigin = 'list' | 'create'

const TITLES: Record<View, string> = {
	list: 'Emulators',
	create: 'Create emulator',
	images: 'System images',
}

interface EmulatorDialogProps {
	onOpen: (serial: string) => void
	onClose: () => void
}

const EmulatorDialog = ({
	onOpen,
	onClose,
}: EmulatorDialogProps): JSX.Element => {
	const [view, setView] = useState<View>('list')
	const [origin, setOrigin] = useState<ImagesOrigin>('list')
	const [imageChanges, setImageChanges] = useState(0)
	const [footer, setFooter] = useState<HTMLDivElement | null>(null)
	const toasts = useToast()
	const { show: showToast, dismiss: dismissToast } = toasts
	const { avds, error, refresh } = useAvds()
	const actions = useAvdActions({ avds, refresh, onOpen, toast: toasts })
	const { load: imagesLoad, reload: reloadImages } = useSystemImages()
	const onImagesChanged = useCallback((): void => {
		reloadImages()
		setImageChanges((n) => n + 1)
	}, [reloadImages])
	const onInstalled = useCallback(
		(label: string | null): void => {
			onImagesChanged()
			showToast(
				`Installed ${label ?? 'the system image'}. You can use it when creating an emulator.`,
			)
		},
		[onImagesChanged, showToast],
	)
	const install = useSystemImageInstall(onInstalled)
	const dialogRef = useRef<HTMLDivElement>(null)
	const titleId = useId()
	useModal(dialogRef, onClose)

	const created = (avd: Avd, startAfter: boolean): void => {
		setView('list')
		void refresh()
		if (startAfter) void actions.start(avd)
		else showToast(`Created ${avdTitle(avd)}.`)
	}

	const showImages = (): void => {
		setOrigin(view === 'create' ? 'create' : 'list')
		setView('images')
	}

	const goBack = (): void => setView(view === 'images' ? origin : 'list')

	const dismissNote = (): void => {
		dismissToast()
		dialogRef.current?.focus()
	}

	const backLabel =
		view === 'images' && origin === 'create'
			? 'Back to the new emulator'
			: 'Back to the emulator list'
	const keepForm =
		view === 'create' || (view === 'images' && origin === 'create')

	return (
		<div
			className='emulator-backdrop'
			onPointerDown={(e) => {
				if (e.target === e.currentTarget) onClose()
			}}
		>
			<div
				className='emulator-dialog'
				role='dialog'
				aria-modal='true'
				aria-labelledby={titleId}
				tabIndex={-1}
				ref={dialogRef}
			>
				<header className='emulator-head'>
					{view !== 'list' && (
						<button
							type='button'
							className='icon-button'
							aria-label={backLabel}
							title={backLabel}
							onClick={goBack}
						>
							<Icon name='chevronLeft' />
						</button>
					)}
					<h2 id={titleId}>{TITLES[view]}</h2>
					{view === 'list' && (
						<>
							<button
								type='button'
								onClick={showImages}
								title='Download, update and remove Android system images'
							>
								<Icon name='download' />
								System images
							</button>
							<button
								type='button'
								className='primary'
								onClick={() => setView('create')}
							>
								<Icon name='plus' />
								Create emulator
							</button>
						</>
					)}
					<button
						type='button'
						className='icon-button emulator-close'
						aria-label='Close'
						title='Close (Esc)'
						onClick={onClose}
					>
						<Icon name='close' />
					</button>
				</header>
				<div className='emulator-stage'>
					<div className='emulator-body'>
						{keepForm && (
							<div hidden={view !== 'create'}>
								<CreateAvdForm
									existingNames={(avds ?? []).map(
										(avd) => avd.name,
									)}
									imagesLoad={imagesLoad}
									active={view === 'create'}
									footer={footer}
									onReloadImages={reloadImages}
									onDownloadImages={showImages}
									onCancel={() => setView('list')}
									onCreated={created}
								/>
							</div>
						)}
						{view === 'images' && (
							<SystemImages
								install={install}
								changes={imageChanges}
								footer={footer}
								onChanged={onImagesChanged}
							/>
						)}
						{view === 'list' && (
							<>
								{error && (
									<p className='emulator-note err'>{error}</p>
								)}
								{avds === null && !error && (
									<p className='muted'>
										Looking for emulators…
									</p>
								)}
								{avds?.length === 0 && (
									<div className='avd-empty'>
										<strong>No emulators yet</strong>
										<p className='muted'>
											Create one with the profile and
											system image you need.
										</p>
									</div>
								)}
								{avds && avds.length > 0 && (
									<AvdList
										avds={avds}
										busy={actions.busy}
										onStart={(avd, options) =>
											void actions.start(avd, options)
										}
										onStop={(avd) => void actions.stop(avd)}
										onDelete={(avd) =>
											void actions.remove(avd)
										}
										onOpen={(serial) => {
											onOpen(serial)
											onClose()
										}}
									/>
								)}
								<p className='emulator-foot muted'>
									Emulators boot without a window (host GPU)
									and show up as a tab like a device. Closing
									ad3.vyu stops the emulators it started.
								</p>
							</>
						)}
					</div>
					<EmulatorToast
						toast={toasts.toast}
						onDismiss={dismissNote}
					/>
				</div>
				<div className='emulator-footer' ref={setFooter} />
			</div>
		</div>
	)
}
