import type { Store } from '../../persistence/loading-store/store'

/** Fork-only agents-workflow store surface; kept separate to stay within the runtime store contract line budget. */
export type RuntimeStoreAgentsWorkflow = {
  listAgentsWorkflows?: Store['listAgentsWorkflows']
  showAgentsWorkflow?: Store['showAgentsWorkflow']
  createAgentsWorkflow?: Store['createAgentsWorkflow']
  updateAgentsWorkflow?: Store['updateAgentsWorkflow']
  deleteAgentsWorkflow?: Store['deleteAgentsWorkflow']
  createAgentsWorkflowRun?: Store['createAgentsWorkflowRun']
  createSkippedAgentsWorkflowOccurrence?: Store['createSkippedAgentsWorkflowOccurrence']
  updateAgentsWorkflowRun?: Store['updateAgentsWorkflowRun']
  replaceAgentsWorkflowRunTrace?: Store['replaceAgentsWorkflowRunTrace']
  markInterruptedAgentsWorkflowRunsUnverifiable?: Store['markInterruptedAgentsWorkflowRunsUnverifiable']
  clearAgentsWorkflowRuns?: Store['clearAgentsWorkflowRuns']
  listAgentsWorkflowRuns?: Store['listAgentsWorkflowRuns']
  showAgentsWorkflowRun?: Store['showAgentsWorkflowRun']
}
