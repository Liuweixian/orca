import type { TaskPageComposerActionsModel } from './use-task-page-composer-actions'
import { cn } from '@/lib/class-names'
import { TaskPageGitHubListChrome } from './github/listing/Filters'
import { TaskPageProviderFilters } from './ProviderFilters'

type Props = { model: TaskPageComposerActionsModel }

export function TaskPageListChrome({ model }: Props): React.JSX.Element {
  // Why: the browser tab hosts its own controls, so provider mode/filters must not stack above it,
  // while the source bar (with the browser tab button, rendered by the list bands) stays visible to switch back.
  const hidden = model.taskPageListChromeHidden || model.taskPageBrowserActive
  return (
    <div className={cn('flex shrink-0 flex-col', hidden && 'hidden')}>
      {model.taskSource === 'github' ? (
        <TaskPageGitHubListChrome model={model} />
      ) : (
        <TaskPageProviderFilters model={model} />
      )}
    </div>
  )
}
