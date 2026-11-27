import { registerSleepingMailAvailability } from './renderer-relays/sleeping-mail-window-relay'

import { ipcMain, type BrowserWindow } from 'electron'

import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerRendererDocumentNavigation } from './security/renderer-document-navigation'
import { createRuntimeRendererNotificationSender } from './renderer-relays/runtime-renderer-notification-sender'
import { createWindowRuntimeNotifier } from './renderer-relays/window-runtime-notifier'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type { AgentListVerdictUpdate } from '../../shared/agent-status/presentation/agent-list-status'
import { addFanoutListener } from '../runtime/events/event-listener-fanout'

let runtimeNotifierTokenCounter = 0
let activeRuntimeNotifierToken: number | null = null

export function registerRuntimeWindowLifecycle(
  mainWindow: BrowserWindow,
  runtime: OrcaRuntimeService
): void {
  const notifierToken = ++runtimeNotifierTokenCounter
  activeRuntimeNotifierToken = notifierToken
  runtime.attachWindow(mainWindow.id)
  const mainWebContents = mainWindow.webContents
  const rendererNotifications = createRuntimeRendererNotificationSender({
    isWindowDestroyed: () => mainWindow.isDestroyed(),
    webContents: mainWebContents,
    onFailure: (reason) => runtime.markGraphReloadFailed(mainWindow.id, reason)
  })
  const send = rendererNotifications.send
  runtime.setNotifier(createWindowRuntimeNotifier({ mainWindow, mainWebContents, send }))
  const detachClientNotices = runtime.onClientEvent(
    (event) => {
      if (event.type === 'linearLinkedIssueUpdated') {
        send('linear:linkedIssueUpdated', event)
      } else if (ORCA_SIDEBAR_INPUTS_IS_MAIN && event.type === 'sidebarInputsChanged') {
        send('runtime:sidebarInputsChanged', event)
      }
    },
    { consumesTerminalSideEffects: false }
  )
  // Only this window's live document speaks for the Agents list; a gone one leaves no verdicts behind.
  const releaseAgentListVerdicts = addFanoutListener(
    ipcMain,
    'agentStatus:listVerdicts',
    (event: Electron.IpcMainEvent, update: AgentListVerdictUpdate | null) => {
      if (event.sender === mainWebContents && event.senderFrame === mainWebContents.mainFrame) {
        runtime.applyAgentListUpdate(update)
      }
    }
  )
  const releaseSleepingMailAvailability = registerSleepingMailAvailability(mainWindow, runtime)
  registerRendererDocumentNavigation(mainWebContents, () => {
    rendererNotifications.onMainFrameReloadStarted()
    runtime.withholdAgentList()
    const fence = runtime.markRendererReloading(mainWindow.id)
    return () => {
      if (fence && runtime.markRendererReloadCancelled(mainWindow.id, fence)) {
        rendererNotifications.onMainFrameReloadCancelled()
      }
      // The surviving document only re-sends on change.
      runtime.restoreAgentList()
    }
  })
  mainWebContents.on('did-finish-load', () => {
    rendererNotifications.onMainFrameLoadFinished()
    // Sleeping-mail changes sent while the page loaded were dropped.
    runtime.resendSleepingMailWorktrees()
  })
  mainWebContents.on('render-process-gone', () => {
    rendererNotifications.onRendererProcessGone()
    runtime.setAgentListPublication(null)
  })
  mainWindow.on('closed', () => {
    detachClientNotices()
    releaseAgentListVerdicts()
    releaseSleepingMailAvailability()
    runtime.setAgentListPublication(null)
    rendererNotifications.close()
    runtime.markGraphUnavailable(mainWindow.id)
    if (activeRuntimeNotifierToken === notifierToken) {
      // Clear window-capturing notifier closures during windowless gaps to release destroyed graphs.
      runtime.setNotifier(null)
      activeRuntimeNotifierToken = null
    }
  })
}
