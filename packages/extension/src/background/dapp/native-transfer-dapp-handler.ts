import type { Account, ChainAccount } from '@/core/accounts/domain'
import type { AccountRef, DAppManager } from '@/core/dapp/dapp-manager'
import {
  NativeTransferProviderError,
  parseNativeTransferNoParams,
  type NativeTransferDAppRuntimeMethod
} from '@/core/dapp/native-transfer-provider'
import type { KeyDomainId, KeyDomainSource } from '@/core/keyring/domain'
import { parseSigningSummary } from '@/core/keyring/domain'
import type { PreparedSigningCommand, SigningCommandId, SigningResult } from '@/core/keyring/ports'
import type { SigningInteraction } from '@/infrastructure/keyring/multichain/signing-adapter-common'
import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'
import type { DAppHandler } from './dapp-handler'
import type { DAppChainAccountDescriptor } from './dapp-chain-account-catalog'
import { dappApprovalMetadata, type DAppTabInfo } from './dapp-document'
import {
  activeDAppSessionAccountMatches,
  selectDAppSessionAccounts,
  type DAppSessionAccountProposal,
  type DAppSessionAccountSelection
} from './dapp-session-accounts'

export interface ActiveNativeTransferContext {
  readonly chainAccount: ChainAccount
  readonly accountIndex: Account['accountIndex']
  readonly keyDomainSource: KeyDomainSource
  readonly publicKey?: string
}

export interface NativeTransferDAppApprovalPort {
  readonly requestExternalApproval: (
    origin: string,
    action: string,
    data?: unknown
  ) => Promise<{
    readonly approved: boolean
    readonly requestId: string
    readonly selectedIds?: readonly string[]
  }>
  readonly broadcastProviderEvent: (
    origin: string,
    chainId: 'solana' | 'near',
    eventName: 'accountsChanged' | 'networkChanged' | 'accountCapabilitiesChanged',
    data: unknown
  ) => Promise<void>
  readonly cancelPendingApprovals: (origin: string, chainId: 'solana' | 'near') => number
}

export interface BackgroundNativeTransferDAppHandlerOptions<
  Context extends ActiveNativeTransferContext = ActiveNativeTransferContext
> {
  readonly providerId: 'solana' | 'near'
  readonly familyName: 'Solana' | 'NEAR'
  readonly chainId: string
  readonly chainName: string
  readonly iconChain: string
  readonly connectApprovalAction: 'solanaConnect' | 'nearConnect'
  readonly manager: Pick<
    DAppManager,
    | 'getAllConnections'
    | 'getChainAuthorization'
    | 'getAuthorizationRevision'
    | 'removeChainAuthorization'
    | 'setChainAuthorizedAccounts'
    | 'addChainAuthorizedAccount'
  >
  readonly approval: NativeTransferDAppApprovalPort
  readonly loadActiveContext: () => Promise<Context | null>
  readonly listAccounts?: () => Promise<readonly DAppChainAccountDescriptor[]>
  readonly hasUnlockSession: () => Promise<boolean>
  readonly runActiveOperation: <T>(operation: () => Promise<T>) => Promise<T>
  readonly parseAddress: (value: string) => string
  readonly resolveExecutionIdentity?: (
    account: Readonly<{
      context: Context
      reference: { readonly walletId: KeyDomainId; readonly accountId: string }
      mainAddress: string
    }>
  ) => Promise<
    Readonly<{
      mode: DAppExecutionMode
      address: string
      publicKey?: string
      revision?: number
    }>
  >
}

export interface NativeTransferDAppRequest {
  readonly method: NativeTransferDAppRuntimeMethod
  readonly params?: readonly unknown[]
}

export type NativeTransferDAppTabInfo = DAppTabInfo

interface ActiveDAppAccount<
  Context extends ActiveNativeTransferContext = ActiveNativeTransferContext
> {
  readonly context: Context
  readonly reference: { readonly walletId: KeyDomainId; readonly accountId: string }
  readonly address: string
  readonly publicKey?: string
  readonly executionMode: DAppExecutionMode
  readonly modeRevision: number
}

export type AuthorizedNativeAccount<
  Context extends ActiveNativeTransferContext = ActiveNativeTransferContext
> = ActiveDAppAccount<Context> & { readonly authorizationRevision: number }

export interface NativeDAppSigningOptions<
  Context extends ActiveNativeTransferContext,
  Action extends string
> {
  readonly native: Pick<
    BackgroundNativeTransferDAppHandler,
    | 'request'
    | 'notifyAccountsChanged'
    | 'connectCurrentAccountToDApp'
    | 'prepareSessionAccountSelection'
    | 'resolveSessionAccountSelection'
    | 'getSessionAccounts'
  >
  readonly network: { readonly chainId: string; readonly displayName: string }
  readonly loadAuthorizedAccount: (origin: string) => Promise<AuthorizedNativeAccount<Context>>
  readonly requestApproval: (
    origin: string,
    action: Action,
    data: unknown,
    options?: { readonly onReviewRefresh?: () => Promise<unknown> }
  ) => ReturnType<DAppHandler['requestExternalApproval']>
  readonly runActiveOperation: BackgroundNativeTransferDAppHandlerOptions['runActiveOperation']
  readonly signer: {
    confirm(
      walletId: KeyDomainId,
      commandId: SigningCommandId,
      signal: undefined,
      interaction: SigningInteraction
    ): Promise<SigningResult>
    cancel(walletId: KeyDomainId, commandId: SigningCommandId): Promise<void>
  }
}

function accountRefsEqual(left: AccountRef, right: AccountRef): boolean {
  return left.walletId === right.walletId && left.accountId === right.accountId
}

function activeAccountsEqual(left: ActiveDAppAccount, right: ActiveDAppAccount): boolean {
  return (
    accountRefsEqual(left.reference, right.reference) &&
    left.context.chainAccount.id === right.context.chainAccount.id &&
    left.context.chainAccount.scope.chainId === right.context.chainAccount.scope.chainId &&
    left.context.accountIndex === right.context.accountIndex &&
    left.context.publicKey === right.context.publicKey &&
    left.address === right.address &&
    left.publicKey === right.publicKey &&
    left.executionMode === right.executionMode &&
    left.modeRevision === right.modeRevision
  )
}

export function assertNativeAuthorization(
  active: AuthorizedNativeAccount,
  current: AuthorizedNativeAccount
) {
  if (
    !activeAccountsEqual(active, current) ||
    active.authorizationRevision !== current.authorizationRevision
  )
    throw new NativeTransferProviderError(
      4100,
      'The active account or authorization changed. Review the request again.'
    )
}

export async function confirmNativeDAppSigning<Action extends string>(
  options: NativeDAppSigningOptions<ActiveNativeTransferContext, Action>,
  active: AuthorizedNativeAccount,
  prepared: PreparedSigningCommand,
  request: {
    origin: string
    tabInfo: NativeTransferDAppTabInfo
    action: Action
    matchesSigner: boolean
    inActiveOperation?: boolean
    executionMode?: DAppExecutionMode
    /** Extra approval data derived from the current command; refresh recomputes it. */
    approvalData?: (command: PreparedSigningCommand) => Record<string, unknown>
    /** Rebuilds the command from fresh chain state; enables review refresh while it is set. */
    reprepare?: () => Promise<PreparedSigningCommand>
    /** Commits flow state behind a refresh only after its replacement is displayed. */
    commitReview?: () => void | Promise<void>
    /** Batch invariants re-checked inside the locked confirm, before and after signing. */
    assertReady?: () => Promise<void>
    /** Notified as soon as the window decides, so batch state can update before signing. */
    onDecided?: (decision: {
      readonly approved: boolean
      readonly requestId: string
    }) => Promise<void>
  }
) {
  const { walletId } = active.reference
  const { origin, tabInfo, action } = request
  // A refresh replaces the command, so everything below reads it through `current`.
  let current = prepared
  const validateCommand = async (command: PreparedSigningCommand) => {
    assertNativeAuthorization(active, await options.loadAuthorizedAccount(origin))
    await tabInfo.sourceDocument?.check()
    const { expiresAt } = command
    if (!Number.isSafeInteger(expiresAt) || Date.now() >= expiresAt)
      throw new NativeTransferProviderError(4100, 'The signing request expired. Review it again.')
  }
  const validate = () => validateCommand(current)
  const assertReady = async () => {
    await validate()
    await request.assertReady?.()
  }
  const approvalData = () => ({
    chainName: options.network.displayName,
    review: {
      chainId: current.chainId,
      operation: current.operation,
      summary: current.summary,
      payloadFingerprint: current.payloadFingerprint,
      expiresAt: current.expiresAt
    },
    ...(request.executionMode === undefined ? {} : { executionMode: request.executionMode }),
    ...dappApprovalMetadata(tabInfo),
    ...(request.approvalData ? request.approvalData(current) : {})
  })
  let confirmed = false
  let finishInlinePrompt: (() => void) | undefined
  try {
    if (
      !request.matchesSigner ||
      current.chainId !== options.network.chainId ||
      current.chainId !== active.context.chainAccount.scope.chainId ||
      current.summary.review.level === 'blocked' ||
      current.summary.chainId !== current.chainId ||
      current.summary.operation !== current.operation
    )
      throw new NativeTransferProviderError(
        4100,
        'The signing review does not match the active account or chain.'
      )
    await validate()
    const decision = await options.requestApproval(
      origin,
      action,
      approvalData(),
      request.reprepare === undefined
        ? undefined
        : {
            // The displayed review stays current until its replacement passes the
            // same checks; a failed refresh cancels the unseen replacement instead.
            onReviewRefresh: async () => {
              const replacement = await request.reprepare!()
              try {
                await validateCommand(replacement)
              } catch (error) {
                await options.signer.cancel(walletId, replacement.commandId).catch(() => {})
                throw error
              }
              const replaced = current
              current = replacement
              // Flow state commits only once its replacement is the displayed review;
              // a failed prepare or validation above leaves the old state untouched.
              await request.commitReview?.()
              await options.signer.cancel(walletId, replaced.commandId).catch(() => {})
              return approvalData()
            }
          }
    )
    await request.onDecided?.({
      approved: decision.approved,
      requestId: decision.requestId
    })
    if (!decision.approved)
      throw new NativeTransferProviderError(4001, `User rejected the ${current.operation} request.`)
    finishInlinePrompt = decision.finishInlinePrompt
    const confirm = async () => {
      try {
        await assertReady()
      } catch (error) {
        await decision.reportSigningFailure?.(error)
        throw error
      }
      const result = await options.signer.confirm(walletId, current.commandId, undefined, {
        origin,
        ...decision.signingHost,
        validate: request.assertReady === undefined ? validate : assertReady
      })
      confirmed = true
      await assertReady()
      return result
    }
    return await (request.inActiveOperation ? confirm() : options.runActiveOperation(confirm))
  } finally {
    if (!confirmed) await options.signer.cancel(walletId, current.commandId).catch(() => {})
    finishInlinePrompt?.()
  }
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function confirmNativeDAppSigningBatch<Action extends string>(
  options: NativeDAppSigningOptions<ActiveNativeTransferContext, Action>,
  active: AuthorizedNativeAccount,
  prepared: readonly PreparedSigningCommand[],
  request: {
    origin: string
    tabInfo: NativeTransferDAppTabInfo
    action: Action
    matchesSigner: boolean
    inActiveOperation?: boolean
    executionMode?: DAppExecutionMode
  }
) {
  if (prepared.length === 0) {
    throw new NativeTransferProviderError(
      4100,
      'The signing review does not match the active account or chain.'
    )
  }
  const { walletId } = active.reference
  const { origin, tabInfo, action } = request
  const first = prepared[0]
  const expiresAt = Math.min(...prepared.map(item => item.expiresAt))
  const validate = async () => {
    assertNativeAuthorization(active, await options.loadAuthorizedAccount(origin))
    await tabInfo.sourceDocument?.check()
    if (!Number.isSafeInteger(expiresAt) || Date.now() >= expiresAt)
      throw new NativeTransferProviderError(4100, 'The signing request expired. Review it again.')
  }
  const confirmed = new Set<SigningCommandId>()
  let finishInlinePrompt: (() => void) | undefined
  try {
    if (
      !request.matchesSigner ||
      prepared.some(
        item =>
          item.chainId !== options.network.chainId ||
          item.chainId !== active.context.chainAccount.scope.chainId ||
          item.summary.review.level === 'blocked' ||
          item.summary.chainId !== item.chainId ||
          item.summary.operation !== item.operation ||
          item.operation !== first.operation
      )
    )
      throw new NativeTransferProviderError(
        4100,
        'The signing review does not match the active account or chain.'
      )
    const items = prepared.map(item => {
      if (
        item.summary.schema !== 'near.delegate-action.v1' ||
        item.summary.fields.items.length !== 1
      ) {
        throw new NativeTransferProviderError(
          4100,
          'The signing review does not match the active account or chain.'
        )
      }
      return item.summary.fields.items[0]
    })
    const summary = parseSigningSummary(
      {
        schema: 'near.delegate-action.v1',
        chainId: first.chainId,
        operation: first.operation,
        review: first.summary.review,
        fields: {
          signerId:
            first.summary.schema === 'near.delegate-action.v1' ? first.summary.fields.signerId : '',
          publicKey:
            first.summary.schema === 'near.delegate-action.v1'
              ? first.summary.fields.publicKey
              : '',
          items
        }
      },
      { family: 'near', chainId: first.chainId, operation: first.operation }
    )
    const payloadFingerprint = Object.freeze({
      algorithm: 'sha256' as const,
      digestHex: await sha256Hex(prepared.map(item => item.payloadFingerprint.digestHex).join(''))
    })
    await validate()
    const decision = await options.requestApproval(origin, action, {
      chainName: options.network.displayName,
      review: {
        chainId: first.chainId,
        operation: first.operation,
        summary,
        payloadFingerprint,
        expiresAt
      },
      ...(request.executionMode === undefined ? {} : { executionMode: request.executionMode }),
      ...dappApprovalMetadata(tabInfo)
    })
    if (!decision.approved)
      throw new NativeTransferProviderError(4001, `User rejected the ${first.operation} request.`)
    finishInlinePrompt = decision.finishInlinePrompt
    const confirm = async () => {
      const results: SigningResult[] = []
      for (const item of prepared) {
        try {
          await validate()
        } catch (error) {
          await decision.reportSigningFailure?.(error)
          throw error
        }
        const result = await options.signer.confirm(walletId, item.commandId, undefined, {
          origin,
          ...decision.signingHost,
          validate
        })
        confirmed.add(item.commandId)
        await validate()
        results.push(result)
      }
      return Object.freeze(results)
    }
    return await (request.inActiveOperation ? confirm() : options.runActiveOperation(confirm))
  } finally {
    await Promise.all(
      prepared
        .filter(item => !confirmed.has(item.commandId))
        .map(item => options.signer.cancel(walletId, item.commandId).catch(() => {}))
    )
    finishInlinePrompt?.()
  }
}

export class BackgroundNativeTransferDAppHandler<
  Context extends ActiveNativeTransferContext = ActiveNativeTransferContext
> {
  constructor(private readonly options: BackgroundNativeTransferDAppHandlerOptions<Context>) {}

  async loadAuthorizedAccount(origin: string): Promise<AuthorizedNativeAccount<Context>> {
    const active = await this.requireUnlockedActiveAccount()
    const { manager, chainId, familyName } = this.options
    const authorizationRevision = await manager.getAuthorizationRevision(origin)
    const authorization = await manager.getChainAuthorization(origin, chainId)
    if (
      !authorization?.accounts.some(account => accountRefsEqual(account, active.reference)) ||
      authorizationRevision !== (await manager.getAuthorizationRevision(origin))
    ) {
      throw new NativeTransferProviderError(4100, `This site is not authorized for ${familyName}.`)
    }
    return Object.freeze({ ...active, authorizationRevision })
  }

  async request(
    request: NativeTransferDAppRequest,
    origin: string,
    tabInfo: NativeTransferDAppTabInfo
  ): Promise<unknown> {
    switch (request.method) {
      case 'connect': {
        const account = await this.authorizeAccount(origin, tabInfo, request.params, true)
        return Object.freeze({
          address: account.address,
          ...(account.publicKey === undefined ? {} : { publicKey: account.publicKey })
        })
      }
      case 'requestAccounts':
        await this.authorizeAccount(origin, tabInfo, request.params)
        return this.getAccounts(origin)
      case 'getAccounts':
        parseNativeTransferNoParams(request.params)
        return this.getAccounts(origin)
      case 'disconnect':
        parseNativeTransferNoParams(request.params)
        await this.options.runActiveOperation(async () => {
          await this.options.manager.removeChainAuthorization(origin, this.options.chainId)
          this.options.approval.cancelPendingApprovals(origin, this.options.providerId)
          await this.options.approval
            .broadcastProviderEvent(origin, this.options.providerId, 'accountsChanged', [])
            .catch(() => {})
        })
        return null
    }
  }

  /** The wallet connection coordinator holds the account-transition lock. */
  async connectCurrentAccountToDApp(origin: string): Promise<void> {
    const active = await this.requireUnlockedActiveAccount()
    await this.options.manager.addChainAuthorizedAccount(
      origin,
      this.options.chainId,
      active.reference
    )
    await this.notifyAccountsChanged(origin)
  }

  async notifyAccountsChanged(origin?: string): Promise<void> {
    const connections = await this.options.manager.getAllConnections()
    const matching = connections.filter(
      connection =>
        (origin === undefined || connection.origin === origin) &&
        connection.chainAuthorizations?.some(item => item.chainId === this.options.chainId)
    )
    if (matching.length === 0) return
    await Promise.all(
      matching.map(async connection => {
        const accounts = await this.getAccounts(connection.origin).catch(() => [])
        await this.options.approval
          .broadcastProviderEvent(
            connection.origin,
            this.options.providerId,
            'accountsChanged',
            accounts
          )
          .catch(() => {})
      })
    )
  }

  async prepareSessionAccountSelection(origin: string): Promise<DAppSessionAccountProposal> {
    const active = await this.requireUnlockedActiveAccount()
    const existing = await this.options.manager.getChainAuthorization(origin, this.options.chainId)
    const available = await this.listAvailableAccounts(active)
    const accounts = available.map(item =>
      Object.freeze({
        ...item,
        required: accountRefsEqual(item.reference, active.reference)
      })
    )
    return Object.freeze({
      chainId: this.options.chainId,
      chainName: this.options.chainName,
      iconChain: this.options.iconChain,
      accounts: Object.freeze(accounts),
      preselectedIds: Object.freeze(
        accounts
          .filter(
            item =>
              item.required ||
              existing?.accounts.some(account => accountRefsEqual(account, item.reference))
          )
          .map(item => item.id)
      ),
      activeReference: active.reference,
      activeAddress: active.address
    })
  }

  async resolveSessionAccountSelection(
    proposal: DAppSessionAccountProposal,
    selectedIds: readonly string[]
  ): Promise<DAppSessionAccountSelection> {
    const current = await this.requireUnlockedActiveAccount()
    if (!activeDAppSessionAccountMatches(proposal, current)) {
      throw new NativeTransferProviderError(
        4100,
        `The active ${this.options.familyName} account changed. Review the connection request again.`
      )
    }
    return selectDAppSessionAccounts(proposal, selectedIds)
  }

  async getSessionAccounts(origin: string): Promise<readonly string[]> {
    return this.listAuthorizedAccounts(origin, false)
  }

  private async loadActiveAccount(): Promise<ActiveDAppAccount<Context>> {
    const context = await this.options.loadActiveContext()
    if (!context || context.chainAccount.identity.kind !== 'account-identifier') {
      throw new NativeTransferProviderError(
        4100,
        `The active wallet has no ${this.options.familyName} account.`
      )
    }
    const reference = Object.freeze({
      walletId: context.chainAccount.scope.keyDomainId,
      accountId: context.chainAccount.scope.accountId
    })
    const mainAddress = this.options.parseAddress(context.chainAccount.identity.value)
    const executionIdentity = this.options.resolveExecutionIdentity
      ? await this.options.resolveExecutionIdentity({ context, reference, mainAddress })
      : Object.freeze({
          mode: 'main' as const,
          address: mainAddress,
          publicKey: context.publicKey,
          revision: 0
        })
    const address = this.options.parseAddress(executionIdentity.address)
    if (executionIdentity.mode === 'main' && address !== mainAddress) {
      throw new NativeTransferProviderError(
        4100,
        `Main execution identity does not match the active ${this.options.familyName} account.`
      )
    }
    const publicKey = executionIdentity.publicKey ?? context.publicKey
    return Object.freeze({
      context,
      reference,
      address,
      executionMode: executionIdentity.mode,
      modeRevision: executionIdentity.revision ?? 0,
      ...(publicKey === undefined ? {} : { publicKey })
    })
  }

  private async requireUnlockedActiveAccount(): Promise<ActiveDAppAccount<Context>> {
    if (!(await this.options.hasUnlockSession())) {
      throw new NativeTransferProviderError(4100, 'Unlock Noir Wallet before connecting this site.')
    }
    return this.loadActiveAccount()
  }

  private async listAvailableAccounts(
    active: ActiveDAppAccount
  ): Promise<readonly DAppChainAccountDescriptor[]> {
    const listed = (await this.options.listAccounts?.()) ?? []
    const activeDescriptor = listed.find(item => accountRefsEqual(item.reference, active.reference))
    const current = Object.freeze(
      activeDescriptor
        ? { ...activeDescriptor, address: active.address }
        : {
            id: JSON.stringify([active.reference.walletId, active.reference.accountId]),
            label: 'Current account',
            reference: active.reference,
            address: active.address
          }
    )
    if (active.executionMode === 'private') return Object.freeze([current])
    return Object.freeze([
      current,
      ...listed.filter(item => !accountRefsEqual(item.reference, active.reference))
    ])
  }

  private async getAccounts(origin: string): Promise<readonly string[]> {
    return this.listAuthorizedAccounts(origin, true)
  }

  private async listAuthorizedAccounts(
    origin: string,
    requireCurrentAccount: boolean
  ): Promise<readonly string[]> {
    try {
      const active = await this.requireUnlockedActiveAccount()
      const authorization = await this.options.manager.getChainAuthorization(
        origin,
        this.options.chainId
      )
      if (!authorization) return Object.freeze([])
      const currentAuthorized = authorization.accounts.some(account =>
        accountRefsEqual(account, active.reference)
      )
      if (requireCurrentAccount && !currentAuthorized) return Object.freeze([])
      const available = await this.listAvailableAccounts(active)
      const authorized = available.filter(item =>
        authorization.accounts.some(account => accountRefsEqual(account, item.reference))
      )
      if (requireCurrentAccount && this.options.providerId === 'solana') {
        await this.options.approval
          .broadcastProviderEvent(
            origin,
            'solana',
            'accountCapabilitiesChanged',
            authorized.map(item => ({
              address: item.address,
              signMessage: item.messageSigningSupported === true
            }))
          )
          .catch(() => {})
      }
      return Object.freeze([...new Set(authorized.map(item => item.address))])
    } catch {
      return Object.freeze([])
    }
  }

  private async authorizeAccount(
    origin: string,
    tabInfo: NativeTransferDAppTabInfo,
    params?: readonly unknown[],
    forceReview = false
  ): Promise<ActiveDAppAccount> {
    parseNativeTransferNoParams(params)
    const active = await this.requireUnlockedActiveAccount()
    const existing = await this.options.manager.getChainAuthorization(origin, this.options.chainId)
    if (
      !forceReview &&
      existing?.accounts.some(account => accountRefsEqual(account, active.reference))
    ) {
      return active
    }
    const available = await this.listAvailableAccounts(active)
    const preselectedIds = available
      .filter(
        item =>
          accountRefsEqual(item.reference, active.reference) ||
          existing?.accounts.some(account => accountRefsEqual(account, item.reference))
      )
      .map(item => item.id)
    const decision = await this.options.approval.requestExternalApproval(
      origin,
      this.options.connectApprovalAction,
      {
        chainId: this.options.chainId,
        chainName: this.options.chainName,
        address: active.address,
        executionMode: active.executionMode,
        accounts: available.map(item => ({
          id: item.id,
          label: item.label,
          address: item.address,
          required: accountRefsEqual(item.reference, active.reference)
        })),
        preselectedIds,
        ...dappApprovalMetadata(tabInfo)
      }
    )
    if (!decision.approved) {
      throw new NativeTransferProviderError(4001, 'User rejected the connection request.')
    }
    return this.options.runActiveOperation(async () => {
      const current = await this.requireUnlockedActiveAccount()
      if (!activeAccountsEqual(current, active)) {
        throw new NativeTransferProviderError(
          4100,
          `The active ${this.options.familyName} account changed. Review the connection request again.`
        )
      }
      const selectedIds = decision.selectedIds ?? preselectedIds
      const chosen = available.filter(item => selectedIds.includes(item.id))
      if (!chosen.some(item => accountRefsEqual(item.reference, current.reference))) {
        throw new NativeTransferProviderError(
          4100,
          `The active ${this.options.familyName} account must remain authorized.`
        )
      }
      await tabInfo.sourceDocument?.check()
      await this.options.manager.setChainAuthorizedAccounts(
        origin,
        tabInfo,
        this.options.chainId,
        chosen.map(item => item.reference),
        current.reference
      )
      return current
    })
  }
}
