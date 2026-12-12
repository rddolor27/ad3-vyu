import { type JSX, useId } from 'react'

import {
	HARDWARE_PROFILES,
	type HardwareProfile,
	previewScale,
	profileSizeText,
	scaleSize,
} from '../lib/avd'

const SHAPE_LIMIT = 26

interface ProfilePickerProps {
	value: string
	disabled: boolean
	onChange: (id: string) => void
}

export const ProfilePicker = ({
	value,
	disabled,
	onChange,
}: ProfilePickerProps): JSX.Element => {
	const labelId = useId()
	const groupName = useId()

	return (
		<div className='avd-field'>
			<span className='avd-field-label' id={labelId}>
				Hardware profile
			</span>
			<div
				className='profile-grid'
				role='radiogroup'
				aria-labelledby={labelId}
			>
				{HARDWARE_PROFILES.map((profile) => (
					<label key={profile.id} className='profile-tile'>
						<input
							type='radio'
							name={groupName}
							value={profile.id}
							checked={profile.id === value}
							disabled={disabled}
							onChange={() => onChange(profile.id)}
						/>
						<ProfileShape profile={profile} />
						<span className='profile-text'>
							<span className='profile-name'>
								{profile.label}
							</span>
							<span className='profile-size'>
								{profileSizeText(profile)}
							</span>
						</span>
					</label>
				))}
			</div>
		</div>
	)
}

interface ProfileShapeProps {
	profile: HardwareProfile
}

const ProfileShape = ({ profile }: ProfileShapeProps): JSX.Element => {
	const { screen } = profile
	return (
		<span className='profile-shape' aria-hidden='true'>
			{screen ? (
				<span
					className='profile-box'
					style={scaleSize(
						screen,
						previewScale([screen], SHAPE_LIMIT),
					)}
				/>
			) : (
				<span className='profile-box open' />
			)}
		</span>
	)
}
