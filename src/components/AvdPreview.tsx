import type { JSX } from 'react'

import {
	imageSummary,
	type PixelSize,
	previewScale,
	scaleSize,
	sizeText,
} from '../lib/avd'
import type { DisplaySize, SystemImage } from '../lib/ipc'

const PREVIEW_LIMIT = 200
const PLACEHOLDER_SIDE = 96

interface AvdPreviewProps {
	screen: PixelSize | null
	density: number | null
	customer: DisplaySize | null
	image: SystemImage | null
	ramGb: number
	storageGb: number
}

export const AvdPreview = ({
	screen,
	density,
	customer,
	image,
	ramGb,
	storageGb,
}: AvdPreviewProps): JSX.Element => {
	const scale =
		screen === null
			? 1
			: previewScale(
					customer ? [screen, customer] : [screen],
					PREVIEW_LIMIT,
				)

	return (
		<aside className='avd-preview-col' aria-label='Preview'>
			<div className='avd-preview'>
				<div className='preview-stage'>
					{screen === null ? (
						<PreviewScreen
							size={{
								width: PLACEHOLDER_SIDE,
								height: PLACEHOLDER_SIDE,
							}}
							caption='Enter a screen size'
							empty
						/>
					) : (
						<>
							<PreviewScreen
								size={scaleSize(screen, scale)}
								caption={
									density === null
										? sizeText(screen)
										: `${sizeText(screen)} · ${density} dpi`
								}
							/>
							{customer && (
								<PreviewScreen
									size={scaleSize(customer, scale)}
									caption={`Customer ${sizeText(customer)}`}
								/>
							)}
						</>
					)}
				</div>
				<dl className='preview-summary'>
					<dt>System image</dt>
					<dd>{image ? imageSummary(image) : 'None selected'}</dd>
					<dt>Memory</dt>
					<dd>{ramGb} GB</dd>
					<dt>Storage</dt>
					<dd>{storageGb} GB</dd>
				</dl>
			</div>
		</aside>
	)
}

interface PreviewScreenProps {
	size: PixelSize
	caption: string
	empty?: boolean
}

const PreviewScreen = ({
	size,
	caption,
	empty = false,
}: PreviewScreenProps): JSX.Element => (
	<figure className='preview-screen'>
		<div
			className={empty ? 'preview-rect empty' : 'preview-rect'}
			style={size}
			aria-hidden='true'
		/>
		<figcaption>{caption}</figcaption>
	</figure>
)
