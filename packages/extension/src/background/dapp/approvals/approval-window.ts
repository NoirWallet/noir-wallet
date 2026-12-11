import { UI_CONFIG } from '@/config/extension'
import type { FeeTier } from '@/config/fee'
import { dappManager } from '@/core/dapp/dapp-manager'
import { parseEvmFeeSelection, type EvmFeeSelection } from '@/infrastructure/chains/evm'
import {
  isOwnExtensionRouteSender,
  parseDAppApprovalResultMessage
} from '@/lib/runtime-message-security'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types'
import { dappExecutionModeRequestGate } from '../../account/dapp-execution-mode'
import { closeAllPopupWindows } from '../../platform/window-manager'
import { backgroundZcashWalletRuntime } from '../../network/zcash/zcash-wallet-runtime'
import { getApprovalContext } from './approval-context'
import { APPROVAL_ACTIONS_BY_CHAIN } from './approval-context-policy'
import { EVM_GAS_FUNDING_APPROVAL_TIMEOUT_MS, pendingRequestsManager } from './pending-requests'

interface DAppApprovalDecision {
  approved: boolean
  requestId: string
  walletId: string
  accountId: string
  authorizationRevision: number
  marginalFeeZats?: number
  feeQuoteId?: string
  feeTier?: FeeTier
  feeZats?: number
  selectedIds?: string[]
  selectedScopes?: Readonly<Record<string, readonly string[]>>
  transferPrivacyRevision?: number
}

export interface ApprovalRequestOptions {
  readonly onNetworkFeeTierChange?: (tier: 'low' | 'standard' | 'fast') => Promise<unknown>
  readonly onEvmFeeSelectionChange?: (selection: EvmFeeSelection) => Promise<unknown>
  readonly onEvmFeeTierPreviews?: () => Promise<unknown>
  readonly onEvmTransferPrivacyChange?: (enabled: boolean) => Promise<unknown>
  readonly cancelOnNetworkFeeTierChangeError?: boolean
}

interface ApprovalAccountContext {
  readonly walletId: string
  readonly accountId: string
  readonly revision: number
}

interface ApprovalWindowOptions extends ApprovalRequestOptions {
  readonly viewingKeyContext?: {
    readonly bound: ApprovalAccountContext
    readonly network: Network
    readonly signal: AbortSignal
    readonly assertAuthorized: () => Promise<void>
  }
}

const CONNECT_APPROVAL_ACTIONS = new Set([
  'connect',
  'evmConnect',
  'bitcoinConnect',
  'solanaConnect',
  'nearConnect',
  'multichainConnect'
])

export class DAppApprovalWindow {
  private approvalWindowLaunch: Promise<void> = Promise.resolve()
  private readonly activeConnectApprovals = new Map<
    string,
    { promise: Promise<DAppApprovalDecision>; window: { id?: number } }
  >()

  constructor(
    private readonly getBoundZcashAccount: (
      origin: string
    ) => Promise<ApprovalAccountContext | null>
  ) {}

  async request(
    origin: string,
    action: string,
    data?: unknown,
    options?: ApprovalWindowOptions
  ): Promise<DAppApprovalDecision> {
    if (!CONNECT_APPROVAL_ACTIONS.has(action)) {
      return this.open(origin, action, data, options)
    }

    const state = useWalletStore.getState()
    const key = JSON.stringify([
      origin,
      action,
      state.currentNetwork,
      state.currentWalletId,
      backgroundZcashWalletRuntime.getCurrentAccount()?.id,
      data
    ])
    const active = this.activeConnectApprovals.get(key)
    if (active) {
      if (active.window.id !== undefined) {
        await chrome.windows.update(active.window.id, { focused: true }).catch(() => {})
      }
      return active.promise
    }

    const window: { id?: number } = {}
    const entry = {
      window,
      promise: this.open(origin, action, data, options, windowId => {
        window.id = windowId
      })
    }
    this.activeConnectApprovals.set(key, entry)
    try {
      return await entry.promise
    } finally {
      if (this.activeConnectApprovals.get(key) === entry) {
        this.activeConnectApprovals.delete(key)
      }
    }
  }

  private async open(
    origin: string,
    action: string,
    data?: unknown,
    options?: ApprovalWindowOptions,
    onWindowCreated?: (windowId: number) => void
  ): Promise<DAppApprovalDecision> {
    const viewingKeyContext = options?.viewingKeyContext
    const bound =
      viewingKeyContext?.bound ??
      (action !== 'connect' && APPROVAL_ACTIONS_BY_CHAIN.zcash.includes(action)
        ? await this.getBoundZcashAccount(origin)
        : null)
    if (action !== 'connect' && APPROVAL_ACTIONS_BY_CHAIN.zcash.includes(action) && !bound) {
      throw new Error('Wallet account or site connection changed. Reconnect and try again.')
    }
    const capturedWalletId = bound?.walletId ?? useWalletStore.getState().currentWalletId ?? ''
    const capturedAccountId =
      bound?.accountId ?? backgroundZcashWalletRuntime.getCurrentAccount()?.id ?? ''
    const capturedNetwork = viewingKeyContext?.network ?? useWalletStore.getState().currentNetwork
    let releaseLaunch = () => {}
    const nextLaunch = new Promise<void>(resolve => {
      releaseLaunch = resolve
    })
    const previousLaunch = this.approvalWindowLaunch
    this.approvalWindowLaunch = nextLaunch
    await previousLaunch
    let authorizationRevision = 0
    let requestId = ''
    let left: number | undefined
    let top: number | undefined
    const windowWidth = UI_CONFIG.DAPP_WINDOW.WIDTH
    const windowHeight = UI_CONFIG.DAPP_WINDOW.HEIGHT
    try {
      await viewingKeyContext?.assertAuthorized()
      authorizationRevision =
        viewingKeyContext?.bound.revision ?? (await dappManager.getAuthorizationRevision(origin))
      const executionModeRequestToken =
        capturedWalletId &&
        capturedAccountId &&
        APPROVAL_ACTIONS_BY_CHAIN.evm.some(candidate => candidate === action)
          ? dappExecutionModeRequestGate.capture({
              network: DEFAULT_NETWORK,
              keyDomainId: capturedWalletId,
              accountId: capturedAccountId
            })
          : null

      if (executionModeRequestToken) {
        await dappExecutionModeRequestGate.waitForStable(executionModeRequestToken)
      }
      pendingRequestsManager.cancelAll()
      await closeAllPopupWindows()
      if (executionModeRequestToken) {
        await dappExecutionModeRequestGate.waitForStable(executionModeRequestToken)
      }

      requestId = pendingRequestsManager.create(
        origin,
        action,
        data,
        capturedWalletId,
        capturedAccountId,
        capturedNetwork,
        authorizationRevision
      )

      const lastWindow = await chrome.windows.getLastFocused()
      viewingKeyContext?.signal.throwIfAborted()

      left =
        lastWindow?.left !== undefined && lastWindow?.width !== undefined
          ? lastWindow.left + lastWindow.width - windowWidth - 20
          : undefined
      top = lastWindow?.top !== undefined ? lastWindow.top + 100 : undefined
    } catch (error) {
      if (requestId && viewingKeyContext) pendingRequestsManager.cancel(requestId)
      releaseLaunch()
      throw error
    }

    return await new Promise<DAppApprovalDecision>((resolve, reject) => {
      let retriedWithoutPosition = false
      const failWindowCreation = () => {
        reject(new Error('Wallet approval window could not be opened.'))
      }
      chrome.windows.create(
        {
          url: `index.html#approval?requestId=${requestId}`,
          type: 'popup',
          width: windowWidth,
          height: windowHeight,
          left,
          top,
          focused: true
        },
        function handleApprovalWindow(window) {
          const windowError = chrome.runtime.lastError?.message
          if (
            !window?.id &&
            !retriedWithoutPosition &&
            (left !== undefined || top !== undefined) &&
            /bounds|screen space/i.test(windowError ?? '')
          ) {
            retriedWithoutPosition = true
            try {
              chrome.windows.create(
                {
                  url: `index.html#approval?requestId=${requestId}`,
                  type: 'popup',
                  width: windowWidth,
                  height: windowHeight,
                  focused: true
                },
                handleApprovalWindow
              )
            } catch {
              failWindowCreation()
            }
            return
          }
          if (!window || !window.id) {
            failWindowCreation()
            return
          }

          const windowId = window.id
          onWindowCreated?.(windowId)

          let finished = false
          let feeUpdateInFlight = false
          let checkInterval: ReturnType<typeof setInterval>
          let timeoutId: ReturnType<typeof setTimeout>
          let removeCancellationListener = () => {}

          const onSourceLeft = () => finish(false)

          const finish = (
            approved: boolean,
            extras?: {
              marginalFeeZats?: number
              feeQuoteId?: string
              feeTier?: FeeTier
              feeZats?: number
              selectedIds?: string[]
              selectedScopes?: Readonly<Record<string, readonly string[]>>
              transferPrivacyRevision?: number
            }
          ) => {
            if (finished) return
            finished = true
            clearInterval(checkInterval)
            clearTimeout(timeoutId)
            viewingKeyContext?.signal.removeEventListener('abort', onSourceLeft)
            removeCancellationListener()
            chrome.runtime.onMessage.removeListener(messageListener)
            pendingRequestsManager.complete(requestId)
            if (!approved) {
              chrome.windows.remove(windowId).catch(() => {})
            }
            resolve({
              approved,
              requestId,
              walletId: capturedWalletId,
              accountId: capturedAccountId,
              authorizationRevision,
              marginalFeeZats: extras?.marginalFeeZats,
              feeQuoteId: extras?.feeQuoteId,
              feeTier: extras?.feeTier,
              feeZats: extras?.feeZats,
              selectedIds: extras?.selectedIds,
              selectedScopes: extras?.selectedScopes,
              transferPrivacyRevision: extras?.transferPrivacyRevision
            })
          }

          const messageListener = (
            msg: unknown,
            sender: chrome.runtime.MessageSender,
            sendResponse: (response?: unknown) => void
          ): boolean | undefined => {
            if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/approval', { windowId })) {
              return
            }

            if (
              typeof msg === 'object' &&
              msg !== null &&
              !Array.isArray(msg) &&
              Reflect.get(msg, 'type') === 'dapp/fee' &&
              Reflect.get(msg, 'action') === 'tier' &&
              Reflect.get(msg, 'requestId') === requestId &&
              (Reflect.get(msg, 'feeTier') === 'low' ||
                Reflect.get(msg, 'feeTier') === 'standard' ||
                Reflect.get(msg, 'feeTier') === 'fast') &&
              options?.onNetworkFeeTierChange
            ) {
              if (feeUpdateInFlight) {
                sendResponse({ error: 'Wait for the network fee update to complete' })
                return false
              }
              const feeTier = Reflect.get(msg, 'feeTier') as 'low' | 'standard' | 'fast'
              feeUpdateInFlight = true
              void Promise.resolve()
                .then(() => options.onNetworkFeeTierChange?.(feeTier))
                .then(updatedData => {
                  feeUpdateInFlight = false
                  if (finished || !pendingRequestsManager.updateData(requestId, updatedData)) {
                    sendResponse({ error: 'Approval request is no longer active' })
                    return
                  }
                  sendResponse({ data: updatedData })
                })
                .catch(error => {
                  feeUpdateInFlight = false
                  if (options.cancelOnNetworkFeeTierChangeError) {
                    pendingRequestsManager.cancel(requestId)
                  }
                  sendResponse({
                    error: error instanceof Error ? error.message : 'Network fee update failed'
                  })
                })
              return true
            }

            if (
              typeof msg === 'object' &&
              msg !== null &&
              !Array.isArray(msg) &&
              Reflect.get(msg, 'type') === 'dapp/fee' &&
              Reflect.get(msg, 'action') === 'privacy' &&
              Reflect.get(msg, 'requestId') === requestId &&
              options?.onEvmTransferPrivacyChange
            ) {
              const enabled = Reflect.get(msg, 'enabled')
              if (typeof enabled !== 'boolean') {
                sendResponse({ error: 'Invalid transfer privacy selection' })
                return false
              }
              if (feeUpdateInFlight) {
                sendResponse({ error: 'Wait for the network fee update to complete' })
                return false
              }
              feeUpdateInFlight = true
              void Promise.resolve()
                .then(() => options.onEvmTransferPrivacyChange?.(enabled))
                .then(updatedData => {
                  feeUpdateInFlight = false
                  if (finished || !pendingRequestsManager.updateData(requestId, updatedData)) {
                    sendResponse({ error: 'Approval request is no longer active' })
                    return
                  }
                  sendResponse({ data: updatedData })
                })
                .catch(error => {
                  feeUpdateInFlight = false
                  if (finished || !pendingRequestsManager.get(requestId)) {
                    sendResponse({ error: 'Approval request is no longer active' })
                    return
                  }
                  sendResponse({
                    error: error instanceof Error ? error.message : 'Transfer privacy update failed'
                  })
                })
              return true
            }

            if (
              typeof msg === 'object' &&
              msg !== null &&
              !Array.isArray(msg) &&
              Reflect.get(msg, 'type') === 'dapp/fee' &&
              Reflect.get(msg, 'action') === 'previews' &&
              Reflect.get(msg, 'requestId') === requestId &&
              options?.onEvmFeeTierPreviews
            ) {
              void Promise.resolve()
                .then(() => options.onEvmFeeTierPreviews?.())
                .then(previews => {
                  sendResponse(
                    finished ? { error: 'Approval request is no longer active' } : { previews }
                  )
                })
                .catch(error => {
                  sendResponse({
                    error: error instanceof Error ? error.message : 'Fee preview failed'
                  })
                })
              return true
            }

            if (
              typeof msg === 'object' &&
              msg !== null &&
              !Array.isArray(msg) &&
              Reflect.get(msg, 'type') === 'dapp/fee' &&
              Reflect.get(msg, 'action') === 'selection' &&
              Reflect.get(msg, 'requestId') === requestId &&
              options?.onEvmFeeSelectionChange
            ) {
              let feeSelection: EvmFeeSelection
              try {
                feeSelection = parseEvmFeeSelection(Reflect.get(msg, 'feeSelection'))
              } catch (error) {
                sendResponse({
                  error: error instanceof Error ? error.message : 'Invalid EVM fee selection'
                })
                return false
              }
              if (feeUpdateInFlight) {
                sendResponse({ error: 'Wait for the network fee update to complete' })
                return false
              }
              feeUpdateInFlight = true
              void Promise.resolve()
                .then(() => options.onEvmFeeSelectionChange?.(feeSelection))
                .then(updatedData => {
                  feeUpdateInFlight = false
                  if (finished || !pendingRequestsManager.updateData(requestId, updatedData)) {
                    sendResponse({ error: 'Approval request is no longer active' })
                    return
                  }
                  sendResponse({ data: updatedData })
                })
                .catch(error => {
                  feeUpdateInFlight = false
                  sendResponse({
                    error: error instanceof Error ? error.message : 'Network fee update failed'
                  })
                })
              return true
            }

            let result
            try {
              result = parseDAppApprovalResultMessage(msg, requestId)
            } catch {
              return
            }
            if (feeUpdateInFlight && result.success) {
              sendResponse({ error: 'Wait for the network fee update to complete' })
              return false
            }
            if (!result.success) {
              finish(false)
              sendResponse({ success: true })
              return false
            }
            void getApprovalContext(requestId)
              .then(() => viewingKeyContext?.assertAuthorized())
              .then(() => {
                if (finished) {
                  sendResponse({ error: 'Approval request is no longer active' })
                  return
                }
                finish(true, {
                  marginalFeeZats: result.marginalFeeZats,
                  feeQuoteId: result.feeQuoteId,
                  feeTier: result.feeTier,
                  feeZats: result.feeZats,
                  selectedIds: result.selectedIds ? [...result.selectedIds] : undefined,
                  selectedScopes: result.selectedScopes,
                  transferPrivacyRevision: result.transferPrivacyRevision
                })
                sendResponse({ success: true })
              })
              .catch(error => {
                finish(false)
                sendResponse({
                  error: error instanceof Error ? error.message : 'Approval expired'
                })
              })
            return true
          }

          removeCancellationListener = pendingRequestsManager.onCancel(requestId, () =>
            finish(false)
          )
          if (finished) {
            releaseLaunch()
            return
          }

          chrome.runtime.onMessage.addListener(messageListener)

          checkInterval = setInterval(() => {
            chrome.windows.get(windowId, w => {
              if (chrome.runtime.lastError || !w) {
                finish(false)
              }
            })
          }, 500)

          timeoutId = setTimeout(
            () => {
              finish(false)
            },
            action === 'evmGasFunding' ? EVM_GAS_FUNDING_APPROVAL_TIMEOUT_MS : 120000
          )
          viewingKeyContext?.signal.addEventListener('abort', onSourceLeft, { once: true })
          if (viewingKeyContext?.signal.aborted) finish(false)
          releaseLaunch()
        }
      )
    })
      .catch(error => {
        pendingRequestsManager.cancel(requestId)
        throw error
      })
      .finally(releaseLaunch)
  }
}
