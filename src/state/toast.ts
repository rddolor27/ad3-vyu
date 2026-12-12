import { useCallback, useEffect, useState } from 'react'

const TOAST_MS = 6000

export interface Toast {
	text: string
	error: boolean
}

export interface ToastControls {
	show: (text: string, error?: boolean) => void
	dismiss: () => void
}

export interface ToastState extends ToastControls {
	toast: Toast | null
}

// Errors stay until dismissed or replaced; everything else clears itself.
export const useToast = (): ToastState => {
	const [toast, setToast] = useState<Toast | null>(null)

	useEffect(() => {
		if (toast === null || toast.error) return
		const timer = window.setTimeout(() => setToast(null), TOAST_MS)
		return (): void => window.clearTimeout(timer)
	}, [toast])

	const show = useCallback(
		(text: string, error = false): void => setToast({ text, error }),
		[],
	)
	const dismiss = useCallback((): void => setToast(null), [])

	return { toast, show, dismiss }
}
