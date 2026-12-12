import { type JSX, useEffect, useState } from 'react'

import type { Toast } from '../state/toast'
import { Icon } from './Icon'

// Matches the exit animation in EmulatorManager.css.
const EXIT_MS = 160

interface EmulatorToastProps {
	toast: Toast | null
	onDismiss: () => void
}

export const EmulatorToast = ({
	toast,
	onDismiss,
}: EmulatorToastProps): JSX.Element => {
	const [shown, setShown] = useState<Toast | null>(toast)
	if (toast !== null && toast !== shown) setShown(toast)

	useEffect(() => {
		if (toast !== null) return
		const timer = window.setTimeout(() => setShown(null), EXIT_MS)
		return (): void => window.clearTimeout(timer)
	}, [toast])

	return (
		<div className='emulator-toasts'>
			{shown !== null && (
				<div
					className={
						shown.error ? 'emulator-toast err' : 'emulator-toast'
					}
					data-state={toast === null ? 'closing' : 'open'}
					role={shown.error ? 'alert' : 'status'}
				>
					<span className={`dot ${shown.error ? 'bad' : 'ok'}`} />
					<p>{shown.text}</p>
					<button
						type='button'
						className='icon-button quiet'
						aria-label='Dismiss message'
						title='Dismiss'
						onClick={onDismiss}
					>
						<Icon name='close' />
					</button>
				</div>
			)}
		</div>
	)
}
