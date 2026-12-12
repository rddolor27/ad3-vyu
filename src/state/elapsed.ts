import { useEffect, useState } from 'react'

const TICK_MS = 1000

export const useElapsedMs = (running: boolean): number => {
	const [elapsedMs, setElapsedMs] = useState(0)

	useEffect(() => {
		if (!running) return
		const since = Date.now()
		const timer = window.setInterval(
			() => setElapsedMs(Date.now() - since),
			TICK_MS,
		)
		return (): void => {
			window.clearInterval(timer)
			setElapsedMs(0)
		}
	}, [running])

	return elapsedMs
}
