import type { JSX } from 'react'

// Geometry copied from assets/brand/icon.svg; keep the two in step.
const SQUARES: ReadonlyArray<readonly [x: number, y: number, row: number]> = [
	[163, 163, 0],
	[307, 163, 0],
	[187, 211, 1],
	[283, 211, 1],
	[211, 259, 2],
	[259, 259, 2],
	[235, 307, 3],
]

interface BrandMarkProps {
	frame?: boolean
	live?: boolean
}

export const BrandMark = ({
	frame = false,
	live = false,
}: BrandMarkProps): JSX.Element => (
	<svg
		className={live ? 'brand-mark live' : 'brand-mark'}
		viewBox={frame ? '88 88 336 336' : '157 157 198 198'}
		aria-hidden='true'
		focusable='false'
	>
		{frame && (
			<>
				<rect
					className='mark-frame'
					x='104'
					y='104'
					width='304'
					height='304'
					rx='56'
				/>
				<rect
					className='mark-ear'
					x='230'
					y='132'
					width='52'
					height='12'
					rx='6'
				/>
			</>
		)}
		{SQUARES.map(([x, y, row]) => (
			<rect
				key={`${x}-${y}`}
				data-row={row}
				x={x}
				y={y}
				width='42'
				height='42'
				rx='9'
			/>
		))}
	</svg>
)
