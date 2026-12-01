import { ReviewWithAgentSurface } from './ReviewWithAgentSurface'
import { WslMoveDialogHost } from '../../components/wsl-move/WslMoveDialog'
import { AgentCliUpdateFailedDialogHost } from '../../components/agent-cli-update/AgentCliUpdateFailedDialogHost'
import { useAppStore } from '../../store/index'

/** Root dialog hosts that never gate on another surface, grouped to keep AppRootSurfaces inside its line budget. */
export function AppRootDialogHosts(): React.JSX.Element {
  const activeModal = useAppStore((s) => s.activeModal)
  return (
    <>
      <ReviewWithAgentSurface open={activeModal === 'review-with-agent'} />
      {/* Own store, not activeModal: another modal must never evict a running move. */}
      <WslMoveDialogHost />
      <AgentCliUpdateFailedDialogHost />
    </>
  )
}
