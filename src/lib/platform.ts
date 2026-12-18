const { userAgent } = navigator

export const IS_MAC = userAgent.includes('Macintosh')
export const IS_WINDOWS = userAgent.includes('Windows')
export const IS_LINUX = userAgent.includes('Linux')

// ⌘ on macOS, Ctrl elsewhere; the other one must be up.
export const hasCommandModifier = (e: KeyboardEvent): boolean =>
	IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey

export const shortcutLabel = (key: string): string =>
	IS_MAC ? `⌘${key}` : `Ctrl+${key}`
