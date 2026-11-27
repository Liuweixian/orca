import type React from 'react'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsSearchEntry } from '../search/settings-search'

/** Why its own module: the appearance pane sits on the 400-line gate and this row shares no state. */
export function AppearanceWorkflowsButtonRow({
  entry
}: {
  entry: SettingsSearchEntry | undefined
}): React.JSX.Element {
  const updateSettings = useAppStore((s) => s.updateSettings)
  const visible = useAppStore((s) => s.settings?.showAgentsWorkflowButton !== false)
  const label = translate(
    'auto.components.settings.AppearancePane.agentsWorkflows',
    'Show Workflows Button'
  )
  return (
    <SearchableSetting
      title={label}
      description={entry?.description}
      keywords={entry?.keywords ?? ['workflow', 'agent', '工作流', 'sidebar']}
    >
      <SettingsSwitchRow
        label={label}
        checked={visible}
        onChange={() => updateSettings({ showAgentsWorkflowButton: !visible })}
      />
    </SearchableSetting>
  )
}
