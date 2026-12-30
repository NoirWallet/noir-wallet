import { useEffect, useRef, useState } from 'react'
import { useTranslation, type Translator } from '@/i18n'
import { PASSWORD_POLICY } from '@/config/wallet'
import { useSearchParams } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { PageHeader } from '../../components/common/PageHeader'
import { useNavigate } from '../../provider/Router'
import { ChainIcon } from '../../components/common/ChainIcon'
import { PasswordInput } from '../../components/auth/PasswordInput'
import { PasswordStrength } from '../../components/auth/PasswordStrength'
import { SyncOptionsModal, type SyncStart } from '../../components/zcash/SyncOptionsModal'
import { openModal } from '../../provider/ModalManager'
import {
  accountNetworksClient,
  type AccountNetworksCatalogView
} from '@/services/account/account-networks-client'
import { ledgerHardwareProvisioningClient } from '@/services/hardware/hardware-provisioning-client'
import {
  exportLedgerWalletAccounts,
  ledgerCredentialAccounts,
  ledgerImportConfirmFamily,
  ledgerImportConfirmSteps,
  type LedgerConfirmStep
} from '@/services/hardware/ledger-account-export'
import {
  LEDGER_CHAIN_FAMILIES,
  type LedgerChainFamily,
  type LedgerHardwareCredential,
  type LedgerPublicAccount
} from '@/core/wallet/hardware-wallet-data'
import {
  importedLedgerWalletName,
  type LedgerImportedAccountLookup
} from '@/core/wallet/ledger-imported-account'
import {
  discoverLedger,
  listPermittedLedgerDevices,
  type LedgerSessionOptions,
  type LedgerTransport
} from '@/lib/ledger/device'
import type {
  LedgerDerivationMode,
  LedgerEvmDerivationMode
} from '@/core/wallet/ledger-derivation-path'
import {
  evmApplyRow,
  evmFirstChainSharedIndex,
  evmFollowerSelection,
  evmPagerValues,
  evmSelectionFromPager,
  type EvmLedgerPaging
} from '@/core/wallet/evm-ledger-selection'
import {
  ledgerChooserConstraint,
  ledgerFollowerConstraint,
  ledgerNewImportAlignedIndex,
  nearFirstChainSharedIndex,
  readSharedLedgerIndex,
  type LedgerPickerConstraint,
  type LedgerSharedPath
} from '@/core/wallet/ledger-aligned-account'
import {
  isLedgerDerivationIndex,
  isLedgerPageNumber,
  ledgerPageStart,
  type LedgerDerivationIndex,
  type LedgerPageNumber
} from '@/core/wallet/ledger-account-page'
import type { LedgerPathFixed } from '@/core/wallet/ledger-path-template'
import { setActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/near/runtime-config'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near'
import type { NearReadRpc } from '@/infrastructure/chains/near/near-rpc-types'
import {
  ledgerNearImportedAccountIds,
  ledgerNewAccountDisplayName
} from '@/core/wallet/ledger-hardware-credential'
import type { Network } from '@/types'
import {
  loadLedgerAccountCandidates,
  LEDGER_PATH_MODES,
  type LedgerAccountCandidate,
  type LedgerEvmCandidatePage,
  type LedgerSelectableFamily
} from '@/services/hardware/ledger-account-discovery'
import {
  readLedgerAccountPreview,
  resolveLedgerEvmPreviewConfig,
  type LedgerAccountPreview
} from '@/services/hardware/ledger-account-preview'
import { chainEndpointSettingsClient } from '@/services/account/chain-endpoint-settings-client'
import {
  applyLedgerNearBoundResult,
  LEDGER_NEAR_BOUND_DEBOUNCE_MS,
  loadLedgerNearBoundAccounts,
  openLedgerNearBound,
  selectedLedgerNearBoundAccountIds,
  toggleLedgerNearBoundAccount,
  type LedgerNearBoundSelection,
  type LedgerNearBoundState
} from '@/services/hardware/ledger-near-bound-accounts'
import { LedgerAccountPicker } from './ledger-account-picker'
import {
  ledgerAppName,
  ledgerDeviceStatus,
  type LedgerDeviceStatus
} from '@/services/hardware/ledger-device-status'
import { cn } from '@/lib/utils'
import { getNewPasswordIssue } from '@/core/wallet/password-policy'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { nextHardwareWalletName } from '@/lib/hardware-connect-options'
import {
  formatHardwareSigningError,
  isHardwareDeviceSelectionCancelled
} from '@/lib/hardware-signing-error'
import { logger } from '@/lib/logger'
import { toast } from '@/store/toast-store'
import {
  classifyLedgerImportError,
  classifyLedgerImportFailure,
  type LedgerImportNotice,
  type LedgerImportRecovery
} from '@/services/hardware/ledger-import-error'
import {
  ensureLedgerImportApp,
  probeLedgerImportDevice,
  type LedgerImportDeviceReady
} from '@/services/hardware/ledger-import-device'
import { selectSilentLedgerDevice } from '@/services/hardware/ledger-sign-link'
import {
  ledgerProvisioningCredential,
  ledgerRegisteredFamilies,
  ledgerCanAddZcashAccount,
  ledgerAvailableFamilies,
  ledgerFamilyChoices,
  ledgerPickerFamilies,
  ledgerSelectedPaths,
  canCreateLedgerWallet,
  ledgerConfirmSelectionMatches,
  ledgerImportSelectionsComplete,
  type LedgerConfirmSelectionSnapshot,
  type LedgerZcashPreviewIdentity
} from '@/services/hardware/ledger-connect-model'

function ledgerIndex(value: number): LedgerDerivationIndex {
  if (!isLedgerDerivationIndex(value)) throw new Error('Invalid Ledger derivation index')
  return value
}

function ledgerPage(value: number): LedgerPageNumber {
  if (!isLedgerPageNumber(value)) throw new Error('Invalid Ledger page')
  return value
}

function isEvmMode(mode: LedgerDerivationMode): mode is LedgerEvmDerivationMode {
  return mode === 'ledger-live' || mode === 'standard' || mode === 'legacy'
}

async function openNearBoundRpc(
  network: Network,
  signal: AbortSignal
): Promise<Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>> {
  const settings = setActiveChainEndpointSettings(await chainEndpointSettingsClient.read())
  signal.throwIfAborted()
  const config = resolveNearRuntimeNetworkConfig(network, settings)
  const rpc = createConfiguredNearRpcClient(config)
  await rpc.assertExpectedChain(signal)
  return rpc
}

const EXISTING_LEDGER_WALLET_ERROR = 'Ledger Wallet already exists'

function isLedgerChainFamily(family: string): family is LedgerChainFamily {
  return (LEDGER_CHAIN_FAMILIES as readonly string[]).includes(family)
}

function ledgerDuplicateImportMessage(t: Translator, wallet?: string | null): string {
  return wallet ? t('hardware.alreadyImportedIn', { wallet }) : t('hardware.alreadyImported')
}

function ledgerPrompt(t: Translator, app: string, interaction?: string): string {
  switch (interaction) {
    case undefined:
      return t('hardware.connectingApp', { app })
    case 'none':
      return t('hardware.readingAccounts')
    case 'unlock-device':
      return t('hardware.unlockLedger')
    case 'confirm-open-app':
      return t('hardware.confirmApp', { app })
    case 'verify-address':
    case 'verify-safe-address':
      return t('hardware.confirmAddress')
    case 'allow-secure-connection':
    case 'grant-consent':
      return t('hardware.allowAccess')
    case 'register-wallet':
      return t('hardware.confirmWallet')
    default:
      return t('hardware.checkLedger')
  }
}

function ledgerImportedLookups(
  catalog: AccountNetworksCatalogView | null
): readonly LedgerImportedAccountLookup[] {
  return (catalog?.accounts ?? []).flatMap(account => {
    if (
      account.walletSource.kind !== 'hardware' ||
      account.walletSource.hardware.vendor !== 'ledger'
    ) {
      return []
    }
    return [
      {
        walletId: account.walletId,
        accountDisplayName: account.accountDisplayName,
        chains: account.networks.flatMap(network =>
          isLedgerChainFamily(network.chain.family)
            ? [
                {
                  family: network.chain.family,
                  addresses: network.addresses.map(item => item.value)
                }
              ]
            : []
        )
      }
    ]
  })
}

function ledgerConnectDefaultAccountName(
  catalog: AccountNetworksCatalogView | null,
  exported: { readonly credential: LedgerHardwareCredential } | null
): string {
  const increment = nextHardwareWalletName('ledger', catalog?.accounts ?? [])
  if (!exported) return increment
  const importAccounts = ledgerCredentialAccounts(exported.credential)
  if (importAccounts.length === 0) return increment
  const index = Math.min(...importAccounts.map(account => account.accountIndex))
  return ledgerNewAccountDisplayName(
    index,
    importAccounts.filter(account => account.accountIndex === index),
    {
      requestedName: increment,
      importAccounts
    }
  )
}

function selectedDuplicateWallet(
  lookups: readonly LedgerImportedAccountLookup[],
  picked: LedgerAccountCandidate | null,
  nearBound: LedgerNearBoundState,
  ignoreWalletId: string
): string | null {
  if (!picked) return null
  const ignore = ignoreWalletId === '' ? undefined : ignoreWalletId
  const candidates: { readonly family: LedgerChainFamily; readonly address: string }[] = []
  if (picked.kind === 'zcash') {
    candidates.push({ family: 'zcash', address: picked.preview.displayAddress })
  } else if ('address' in picked.account) {
    candidates.push({ family: picked.account.family, address: picked.account.address })
  }
  if (picked.kind === 'public' && picked.account.family === 'near') {
    for (const address of selectedLedgerNearBoundAccountIds(nearBound)) {
      candidates.push({ family: 'near', address })
    }
  }
  for (const candidate of candidates) {
    const name = importedLedgerWalletName(lookups, candidate, ignore)
    if (name) return name
  }
  return null
}

function credentialDuplicateWallet(
  credential: LedgerHardwareCredential,
  lookups: readonly LedgerImportedAccountLookup[]
): string | null {
  if (credential.schemaVersion !== 3) return null
  for (const account of credential.accountExport.accounts) {
    if (!('address' in account)) continue
    const name = importedLedgerWalletName(lookups, {
      family: account.family,
      address: account.address
    })
    if (name) return name
    if (account.family === 'near' && account.nearAccountId) {
      const named = importedLedgerWalletName(lookups, {
        family: 'near',
        address: account.nearAccountId
      })
      if (named) return named
    }
  }
  return null
}

const CHAIN_NAMES: Record<LedgerChainFamily, string> = {
  zcash: 'Zcash',
  evm: 'EVM',
  bitcoin: 'Bitcoin',
  solana: 'Solana',
  near: 'NEAR'
}

function ledgerEvmPreviewChainId(network: Network): string {
  return resolveLedgerEvmPreviewConfig(network, useSettingsStore.getState().chainEndpointSettings)
    .chainId
}

type LedgerImportFailedStep =
  | { kind: 'detect'; transport: LedgerTransport }
  | { kind: 'read-page' }
  | { kind: 'confirm' }
  | { kind: 'continue' }
  | { kind: 'create' }
  | { kind: 'catalog' }
  | { kind: 'credential' }

type LedgerReadPageRequest = {
  readonly family: LedgerSelectableFamily
  readonly mode: LedgerDerivationMode
  readonly page: LedgerPageNumber
  readonly fixed?: LedgerPathFixed
  readonly selectIndex?: LedgerDerivationIndex
  readonly showWaiting: boolean
  readonly failureStep: 'accounts' | 'connect'
  readonly evmPage?: LedgerEvmCandidatePage
  readonly nearHeldIndex?: LedgerDerivationIndex
}

export function LedgerConnect() {
  const { t } = useTranslation()
  const { replace } = useNavigate()
  const [searchParams] = useSearchParams()
  const requestedWalletId = searchParams.get('walletId')
  const requestedAccountId = searchParams.get('accountId')
  const scoped = requestedWalletId !== null || requestedAccountId !== null
  const network = useWalletStore(state => state.currentNetwork)
  const retainedWalletCount = useWalletStore(state => state.wallets.length)
  const [evmPreviewChainId, setEvmPreviewChainId] = useState(() => ledgerEvmPreviewChainId(network))
  const evmPreviewChainIdRef = useRef(evmPreviewChainId)
  const [evmPreviewNetwork, setEvmPreviewNetwork] = useState(network)
  if (network !== evmPreviewNetwork) {
    const nextChainId = ledgerEvmPreviewChainId(network)
    evmPreviewChainIdRef.current = nextChainId
    setEvmPreviewNetwork(network)
    setEvmPreviewChainId(nextChainId)
  }
  const [catalog, setCatalog] = useState<AccountNetworksCatalogView | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [credentialLoading, setCredentialLoading] = useState(false)
  const [catalogLoadAttempt, setCatalogLoadAttempt] = useState(0)
  const [credentialLoadAttempt, setCredentialLoadAttempt] = useState(0)
  const loading = catalogLoading || credentialLoading
  const [catalogAvailable, setCatalogAvailable] = useState(false)
  const [step, setStep] = useState<'connect' | 'waiting' | 'accounts' | 'configure' | 'success'>(
    'connect'
  )
  const [existingCredential, setExistingCredential] = useState<
    LedgerHardwareCredential | undefined
  >()
  const [families, setFamilies] = useState<readonly LedgerChainFamily[]>(scoped ? [] : ['zcash'])
  const [exported, setExported] = useState<{
    credential: LedgerHardwareCredential
    anchorProof?: LedgerPublicAccount
  } | null>(null)
  const [newWalletName, setNewWalletName] = useState<string>()
  const [syncStart, setSyncStart] = useState<SyncStart>()
  const birthdayHeight = syncStart?.height
  const [password, setPassword] = useState('')
  const passwordIssue = password ? getNewPasswordIssue(password) : null
  const [confirmPassword, setConfirmPassword] = useState('')
  const [devicePrompt, setDevicePrompt] = useState<
    'select' | 'dialog' | { app: string; interaction?: string }
  >('select')
  const deviceStatus: LedgerDeviceStatus =
    devicePrompt === 'select'
      ? { message: t('hardware.selectLedger'), awaitingDevice: false }
      : devicePrompt === 'dialog'
        ? { message: t('hardware.selectLedgerDialog'), awaitingDevice: true }
        : {
            awaitingDevice: ledgerDeviceStatus(devicePrompt.app, devicePrompt.interaction)
              .awaitingDevice,
            message: ledgerPrompt(t, devicePrompt.app, devicePrompt.interaction)
          }
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [importBlocked, setImportBlocked] = useState(false)
  const [pickerConstraint, setPickerConstraint] = useState<LedgerPickerConstraint>({ kind: 'free' })
  const [pickerFamily, setPickerFamily] = useState<LedgerSelectableFamily>('evm')
  const [pathMode, setPathMode] = useState<LedgerDerivationMode>('ledger-live')
  const [pageNumber, setPageNumber] = useState<LedgerPageNumber>(() => ledgerPage(1))
  const [pagedIndex, setPagedIndex] = useState<LedgerDerivationIndex>(() => ledgerIndex(0))
  const [evmHeld, setEvmHeld] = useState<LedgerDerivationIndex>(() => ledgerIndex(0))
  const evmPaging: EvmLedgerPaging =
    pickerConstraint.kind === 'evm-field-locked' ? 'follower' : 'free'
  const [pathFixed, setPathFixed] = useState<LedgerPathFixed | undefined>(undefined)
  const [candidates, setCandidates] = useState<readonly LedgerAccountCandidate[]>([])
  const [picked, setPicked] = useState<LedgerAccountCandidate | null>(null)
  const [nearBound, setNearBound] = useState<LedgerNearBoundState>({ status: 'idle' })
  const [nearBoundRetry, setNearBoundRetry] = useState(0)
  const [previews, setPreviews] = useState<Readonly<Record<string, LedgerAccountPreview>>>({})
  const [readingAccounts, setReadingAccounts] = useState(false)
  const [confirmProgress, setConfirmProgress] = useState<{
    readonly steps: readonly LedgerConfirmStep[]
    readonly index: number
  } | null>(null)
  const confirmProgressRef = useRef<{
    readonly steps: readonly LedgerConfirmStep[]
    readonly index: number
  } | null>(null)
  const abort = useRef<AbortController | null>(null)
  const previewAbort = useRef<AbortController | null>(null)
  const selectedAccounts = useRef<readonly LedgerPublicAccount[]>([])
  const selectedZcashPath = useRef<string | undefined>(undefined)
  const selectedZcashPreview = useRef<LedgerZcashPreviewIdentity | undefined>(undefined)
  const nearAccountIds = useRef<readonly string[] | undefined>(undefined)
  const confirmSelection = useRef<LedgerConfirmSelectionSnapshot | null>(null)
  const nearBoundRef = useRef<LedgerNearBoundState>({ status: 'idle' })
  const nearBoundAbort = useRef<AbortController | null>(null)
  const connection = useRef<{
    device: NonNullable<LedgerSessionOptions['device']>
    transport: LedgerTransport
    families: readonly LedgerChainFamily[]
  } | null>(null)
  const connecting = useRef(false)
  const pickerConstraintRef = useRef<LedgerPickerConstraint>({ kind: 'free' })
  const sharedLedger = useRef<{
    readonly sharedIndex: LedgerDerivationIndex
    readonly sourceFamily: LedgerChainFamily
    readonly sourcePath: string
    readonly otherPaths: readonly LedgerSharedPath[]
    readonly sourceOrigin: 'picked' | 'existing'
  } | null>(null)
  const lastTransport = useRef<LedgerTransport>('usb')
  const provisioning = useRef(false)
  const failedStep = useRef<LedgerImportFailedStep | null>(null)
  const lastNotice = useRef<LedgerImportNotice | null>(null)
  const lastReadPage = useRef<LedgerReadPageRequest | null>(null)
  const lastImportApp = useRef<string | null>(null)
  const importToastDismiss = useRef<(() => void) | null>(null)
  const exportedRef = useRef<{
    credential: LedgerHardwareCredential
    anchorProof?: LedgerPublicAccount
  } | null>(null)
  const retryFailedImportRef = useRef<() => Promise<void>>(async () => {})
  const requestedAccount = scoped
    ? catalog?.accounts.find(
        account =>
          account.walletId === requestedWalletId &&
          account.accountId === requestedAccountId &&
          isLedgerDerivationIndex(account.accountIndex) &&
          account.walletSource.kind === 'hardware' &&
          account.walletSource.hardware.vendor === 'ledger'
      )
    : undefined
  const targetWalletId = requestedAccount?.walletId ?? ''
  const accountIndex = scoped ? (requestedAccount?.accountIndex ?? null) : 0
  const walletName =
    requestedAccount?.walletDisplayName ??
    newWalletName ??
    ledgerConnectDefaultAccountName(catalog, exported)
  const sharedIndexRead =
    existingCredential && accountIndex !== null
      ? readSharedLedgerIndex({
          credential: existingCredential,
          logicalAccountIndex: accountIndex,
          network
        })
      : null
  const pathReuseBlocked = sharedIndexRead?.status === 'unreadable'
  const registeredFamilies = ledgerRegisteredFamilies(existingCredential, accountIndex, network)
  const canAddZcash = ledgerCanAddZcashAccount(existingCredential, accountIndex, network)
  const availableFamilies = ledgerAvailableFamilies(network)
  const selectedFamilies = ledgerPickerFamilies(families, registeredFamilies).filter(
    family => availableFamilies.includes(family) && (family !== 'zcash' || canAddZcash)
  )
  const firstWallet = !loading && !catalog?.accounts.length && retainedWalletCount === 0
  const familyChoices = ledgerFamilyChoices(availableFamilies)
  const canConnect =
    catalogAvailable &&
    !loading &&
    accountIndex !== null &&
    (!scoped || !!existingCredential) &&
    !pathReuseBlocked &&
    selectedFamilies.length > 0
  useEffect(() => {
    let disposed = false
    setCatalogLoading(true)
    setCatalogAvailable(false)
    void accountNetworksClient
      .getCatalog()
      .then(result => {
        if (!disposed) {
          setCatalog(result)
          setCatalogAvailable(true)
          if (failedStep.current?.kind === 'catalog') {
            failedStep.current = null
            dismissImportToast()
          }
        }
      })
      .catch(() => {
        if (!disposed) {
          failedStep.current = { kind: 'catalog' }
          showImportNotice({
            messageKey: 'hardware.walletCheckFailed',
            recovery: 'retry-step'
          })
        }
      })
      .finally(() => {
        if (!disposed) setCatalogLoading(false)
      })
    return () => {
      disposed = true
      abort.current?.abort()
      previewAbort.current?.abort()
    }
  }, [catalogLoadAttempt])
  useEffect(() => {
    return () => {
      dismissImportToast()
    }
  }, [])
  useEffect(() => {
    let disposed = false
    setExistingCredential(undefined)
    if (!targetWalletId) {
      setCredentialLoading(false)
      return
    }
    setCredentialLoading(true)
    void ledgerHardwareProvisioningClient
      .getCredential(targetWalletId)
      .then(credential => {
        if (!disposed) {
          setExistingCredential(credential)
          if (failedStep.current?.kind === 'credential') {
            failedStep.current = null
            dismissImportToast()
          }
        }
      })
      .catch(cause => {
        if (!disposed) {
          const diagnostic = formatHardwareSigningError(cause)
          logger.error(`[Hardware connection] Ledger credential loading failed: ${diagnostic}`)
          showImportFailure(cause, { kind: 'credential' })
        }
      })
      .finally(() => {
        if (!disposed) setCredentialLoading(false)
      })
    return () => {
      disposed = true
    }
  }, [targetWalletId, credentialLoadAttempt])
  const commitNearBound = (next: LedgerNearBoundState) => {
    nearBoundRef.current = next
    setNearBound(next)
  }
  const visibleConfirmSelection = (
    candidate: LedgerAccountCandidate | null,
    bound: LedgerNearBoundState
  ): LedgerConfirmSelectionSnapshot | null => {
    if (!candidate) return null
    return {
      family: pickerFamily,
      path:
        candidate.kind === 'zcash'
          ? candidate.preview.derivationPath
          : candidate.account.derivationPath,
      nearAccountIds: pickerFamily === 'near' ? selectedLedgerNearBoundAccountIds(bound) : []
    }
  }
  const nearBoundSelectionSettled = (bound: LedgerNearBoundState): boolean =>
    bound.status === 'open' && (bound.load.status === 'ready' || bound.load.status === 'failed')
  const invalidateConfirmRetry = () => {
    if (failedStep.current?.kind !== 'confirm') return
    dismissImportToast()
    failedStep.current = null
    lastNotice.current = null
    confirmSelection.current = null
  }
  const invalidateConfirmRetryIfSelectionChanged = (
    candidate: LedgerAccountCandidate | null,
    bound: LedgerNearBoundState
  ) => {
    const snapshot = confirmSelection.current
    if (!snapshot || failedStep.current?.kind !== 'confirm') return
    if (pickerFamily === 'near' && !nearBoundSelectionSettled(bound)) return
    const current = visibleConfirmSelection(candidate, bound)
    if (!current || !ledgerConfirmSelectionMatches(snapshot, current)) invalidateConfirmRetry()
  }
  const assignConstraint = (constraint: LedgerPickerConstraint) => {
    pickerConstraintRef.current = constraint
    setPickerConstraint(constraint)
  }
  const dismissImportToast = () => {
    importToastDismiss.current?.()
    importToastDismiss.current = null
    setImportBlocked(false)
  }
  const showImportNotice = (
    notice: LedgerImportNotice,
    recovery: LedgerImportRecovery = notice.recovery
  ) => {
    lastNotice.current = { ...notice, recovery }
    const message = t(notice.messageKey, notice.values)
    if (recovery === 'none') {
      dismissImportToast()
      setError(message)
      return
    }
    setError('')
    importToastDismiss.current?.()
    importToastDismiss.current = null
    setImportBlocked(true)
    importToastDismiss.current = toast.warning(message, undefined, {
      persistent: true,
      action: {
        label: t('common.retry'),
        onClick: () => {
          void retryFailedImportRef.current()
        }
      }
    })
  }
  const showImportFailure = (cause: unknown, step: LedgerImportFailedStep) => {
    failedStep.current = step
    showImportNotice(classifyLedgerImportError(cause))
  }
  const confirmImportApp = (): string | null => {
    const current = connection.current
    if (!current || accountIndex === null) return lastImportApp.current
    return ledgerAppName(
      ledgerImportConfirmFamily({
        families: current.families,
        existing: existingCredential,
        accountIndex,
        network
      }),
      network
    )
  }
  const showImportDeviceNotice = (
    probe: LedgerImportDeviceReady,
    step: LedgerImportFailedStep,
    cause?: unknown
  ) => {
    failedStep.current = step
    showImportNotice(
      classifyLedgerImportFailure(cause ?? new Error('Ledger device is not ready'), probe)
    )
  }
  const showImportFailureAfterProbe = async (
    cause: unknown,
    step: LedgerImportFailedStep,
    expectedApp: string
  ) => {
    const current = connection.current
    const controller = abort.current
    if (!current || !controller || controller.signal.aborted) {
      if (!controller?.signal.aborted) showImportFailure(cause, step)
      return
    }
    try {
      const probe = await probeLedgerImportDevice({
        transport: current.transport,
        device: current.device,
        expectedApp,
        signal: controller.signal
      })
      if (controller.signal.aborted) return
      showImportDeviceNotice(probe, step, cause)
    } catch {
      if (!controller.signal.aborted) showImportFailure(cause, step)
    }
  }
  const prepareLedgerImportApp = async (
    expectedApp: string,
    openIfNeeded: boolean
  ): Promise<LedgerImportDeviceReady | null> => {
    const current = connection.current
    const controller = abort.current
    if (!current || !controller) return null
    lastImportApp.current = expectedApp
    return ensureLedgerImportApp({
      transport: current.transport,
      device: current.device,
      expectedApp,
      openIfNeeded,
      signal: controller.signal,
      onInteraction: interaction => {
        if (controller.signal.aborted) return
        setDevicePrompt({ app: expectedApp, interaction })
        if (interaction === 'confirm-open-app' || interaction === 'unlock-device') {
          setStep('waiting')
        }
      }
    })
  }
  const cancelConnection = () => {
    if (provisioning.current) return
    abort.current?.abort()
    previewAbort.current?.abort()
    abort.current = null
    connecting.current = false
    setReadingAccounts(false)
    confirmProgressRef.current = null
    setConfirmProgress(null)
    setError('')
    dismissImportToast()
    failedStep.current = null
    lastNotice.current = null
    lastReadPage.current = null
    lastImportApp.current = null
    exportedRef.current = null
    setCandidates([])
    setPicked(null)
    setExported(null)
    connection.current = null
    selectedAccounts.current = []
    selectedZcashPath.current = undefined
    selectedZcashPreview.current = undefined
    nearAccountIds.current = undefined
    confirmSelection.current = null
    sharedLedger.current = null
    assignConstraint({ kind: 'free' })
    commitNearBound({ status: 'idle' })
    setStep('connect')
  }
  useEffect(() => {
    return () => {
      abort.current?.abort()
      previewAbort.current?.abort()
      nearBoundAbort.current?.abort()
      dismissImportToast()
      connection.current = null
      selectedAccounts.current = []
      selectedZcashPath.current = undefined
      selectedZcashPreview.current = undefined
      confirmSelection.current = null
    }
  }, [network])
  useEffect(() => {
    const account = picked?.kind === 'public' ? picked.account : undefined
    if (pickerFamily !== 'near' || account?.family !== 'near' || step !== 'accounts') {
      nearBoundAbort.current?.abort()
      nearBoundAbort.current = null
      commitNearBound({ status: 'idle' })
      return
    }
    const selection: LedgerNearBoundSelection = {
      derivationPath: account.derivationPath,
      network,
      publicKey: account.publicKey,
      implicitAccountId: account.address
    }
    nearBoundAbort.current?.abort()
    const controller = new AbortController()
    nearBoundAbort.current = controller
    const opened = openLedgerNearBound(nearBoundRef.current, selection)
    commitNearBound(opened)
    const generation = opened.generation
    const importedAccountIds = ledgerNearImportedAccountIds(existingCredential)
    let disposed = false
    const timer = window.setTimeout(() => {
      if (disposed) return
      void (async () => {
        const apply = (result: Parameters<typeof applyLedgerNearBoundResult>[1]) => {
          if (disposed) return
          commitNearBound(applyLedgerNearBoundResult(nearBoundRef.current, result))
        }
        let rpc: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>
        try {
          rpc = await openNearBoundRpc(network, controller.signal)
        } catch {
          if (controller.signal.aborted) {
            apply({ status: 'aborted', generation })
            return
          }
          rpc = {
            getAccount: () => Promise.reject(new Error('NEAR RPC unavailable')),
            getAccessKey: () => Promise.reject(new Error('NEAR RPC unavailable'))
          }
        }
        apply(
          await loadLedgerNearBoundAccounts({
            selection,
            generation,
            signal: controller.signal,
            rpc,
            importedAccountIds
          })
        )
        invalidateConfirmRetryIfSelectionChanged(picked, nearBoundRef.current)
      })()
    }, LEDGER_NEAR_BOUND_DEBOUNCE_MS)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [picked, pickerFamily, network, existingCredential, nearBoundRetry, step])

  const refreshPreviews = (page: readonly LedgerAccountCandidate[]) => {
    previewAbort.current?.abort()
    const controller = new AbortController()
    previewAbort.current = controller
    setPreviews({})
    const publicRows = page.flatMap(candidate => (candidate.kind === 'public' ? [candidate] : []))
    // Resolve the chain when the request starts. readPage may still close over an older selection.
    const previewNetwork = useWalletStore.getState().currentNetwork
    const previewChainId = resolveLedgerEvmPreviewConfig(
      previewNetwork,
      useSettingsStore.getState().chainEndpointSettings,
      evmPreviewChainIdRef.current
    ).chainId
    const inspect = async () => {
      // Read two addresses at a time; device enumeration stays responsive.
      for (let index = 0; index < publicRows.length; index += 2) {
        await Promise.all(
          publicRows.slice(index, index + 2).map(async candidate => {
            const preview = await readLedgerAccountPreview(
              candidate.account,
              previewNetwork,
              controller.signal,
              candidate.account.family === 'evm' ? previewChainId : undefined
            )
            if (!controller.signal.aborted)
              setPreviews(current => ({
                ...current,
                [candidate.account.derivationPath]: preview
              }))
          })
        )
        controller.signal.throwIfAborted()
      }
    }
    void inspect().catch(() => {})
  }

  const selectEvmPreviewChain = (chainId: string) => {
    if (chainId === evmPreviewChainIdRef.current) return
    evmPreviewChainIdRef.current = chainId
    setEvmPreviewChainId(chainId)
    refreshPreviews(candidates)
  }

  const readPage = async (
    family: LedgerSelectableFamily,
    mode: LedgerDerivationMode,
    page: LedgerPageNumber,
    fixed?: LedgerPathFixed,
    selectIndex?: LedgerDerivationIndex,
    showWaiting = false,
    failureStep: 'accounts' | 'connect' = 'accounts',
    evmPage?: LedgerEvmCandidatePage,
    nearHeldIndex?: LedgerDerivationIndex
  ) => {
    const current = connection.current
    const controller = abort.current
    if (!current || !controller || accountIndex === null || connecting.current) return
    connecting.current = true
    setReadingAccounts(true)
    setError('')
    dismissImportToast()
    setCandidates([])
    setPicked(null)
    previewAbort.current?.abort()
    setPreviews({})
    setPickerFamily(family)
    setPathMode(mode)
    setPageNumber(page)
    setPathFixed(family === 'evm' ? undefined : fixed)
    setEvmHeld(evmPage?.held ?? ledgerIndex(0))
    setPagedIndex(nearHeldIndex ?? selectIndex ?? ledgerPageStart(page))
    lastReadPage.current = {
      family,
      mode,
      page,
      fixed,
      selectIndex,
      showWaiting,
      failureStep,
      evmPage,
      nearHeldIndex
    }
    const app = ledgerAppName(family, network)
    lastImportApp.current = app
    setDevicePrompt({ app })
    if (showWaiting) setStep('waiting')
    try {
      controller.signal.throwIfAborted()
      const pageRows = await loadLedgerAccountCandidates({
        transport: current.transport,
        device: current.device,
        signal: controller.signal,
        family,
        mode,
        start: ledgerPageStart(page),
        network,
        logicalAccountIndex: accountIndex,
        existing: existingCredential,
        fixed,
        evmPage,
        nearPage:
          nearHeldIndex === undefined
            ? undefined
            : { heldIndex: nearHeldIndex, paging: 'follower' },
        onInteraction: interaction => {
          if (!controller.signal.aborted) setDevicePrompt({ app, interaction })
        }
      })
      controller.signal.throwIfAborted()
      setCandidates(pageRows)
      setPicked(
        selectIndex === undefined
          ? null
          : (pageRows.find(candidate => candidate.deviceIndex === selectIndex) ?? null)
      )
      setStep('accounts')
      refreshPreviews(pageRows)
      dismissImportToast()
      failedStep.current = null
    } catch (cause) {
      if (!controller.signal.aborted) {
        const diagnostic = formatHardwareSigningError(cause)
        logger.error(`[Hardware connection] Ledger account discovery failed: ${diagnostic}`)
        await showImportFailureAfterProbe(cause, { kind: 'read-page' }, app)
        setStep(failureStep)
      }
    } finally {
      if (abort.current === controller) {
        connecting.current = false
        if (!controller.signal.aborted) setReadingAccounts(false)
      }
    }
  }

  const importAlignedIndex = (): LedgerDerivationIndex | undefined => {
    const chosen = sharedLedger.current?.sharedIndex
    if (chosen !== undefined) return chosen
    if (!picked) return undefined
    const derivationPath =
      picked.kind === 'zcash' ? picked.preview.derivationPath : picked.account.derivationPath
    return (
      ledgerNewImportAlignedIndex({
        family: pickerFamily,
        derivationPath,
        network,
        ...(pickerFamily === 'evm' && isEvmMode(pathMode) ? { evmMode: pathMode } : {})
      }) ?? undefined
    )
  }

  const confirmAccounts = async () => {
    const current = connection.current
    const controller = abort.current
    if (!current || !controller || accountIndex === null || connecting.current) return
    if (
      !ledgerImportSelectionsComplete({
        families: current.families,
        selectedAccounts: selectedAccounts.current,
        zcashPath: selectedZcashPath.current,
        zcashPreview: selectedZcashPreview.current,
        nearAccountIds: nearAccountIds.current
      })
    ) {
      await restartAccountSelection()
      return
    }
    connecting.current = true
    setReadingAccounts(true)
    setError('')
    dismissImportToast()
    previewAbort.current?.abort()
    const confirmApp = confirmImportApp()
    if (confirmApp) lastImportApp.current = confirmApp
    const confirmSteps = ledgerImportConfirmSteps({
      families: current.families,
      existing: existingCredential,
      accountIndex,
      network
    })
    const initialConfirmProgress = { steps: confirmSteps, index: 1 }
    confirmProgressRef.current = initialConfirmProgress
    setConfirmProgress(initialConfirmProgress)
    setStep('waiting')
    let exportedResult:
      | {
          credential: LedgerHardwareCredential
          anchorProof?: LedgerPublicAccount
        }
      | undefined
    let reselectNotice: LedgerImportNotice | null = null
    try {
      const result = await exportLedgerWalletAccounts({
        transport: current.transport,
        device: current.device,
        network,
        families: current.families,
        deviceAccountIndex: 0,
        accountIndex,
        derivationPaths: {
          ...ledgerSelectedPaths(selectedAccounts.current),
          ...(selectedZcashPath.current === undefined ? {} : { zcash: selectedZcashPath.current })
        },
        expectedAccounts: selectedAccounts.current,
        zcashPreview: selectedZcashPreview.current,
        nearAccountIds: nearAccountIds.current,
        ...(pickerFamily === 'near' || current.families.includes('near')
          ? { nearRpc: await openNearBoundRpc(network, controller.signal) }
          : {}),
        alignedIndex: importAlignedIndex(),
        existing: existingCredential,
        signal: controller.signal,
        onStep: (app, interaction, confirmIndex) => {
          if (controller.signal.aborted) return
          const progress = confirmProgressRef.current
          if (progress && confirmIndex !== undefined && confirmIndex !== progress.index) {
            const advanced = { steps: progress.steps, index: confirmIndex }
            confirmProgressRef.current = advanced
            setConfirmProgress(advanced)
          }
          const active = confirmProgressRef.current
          const activeStep = active?.steps[active.index - 1]
          setDevicePrompt({
            app,
            interaction: interaction === 'none' && activeStep ? activeStep.interaction : interaction
          })
        }
      })
      controller.signal.throwIfAborted()
      setExported(result)
      exportedRef.current = result
      exportedResult = result
      dismissImportToast()
      failedStep.current = null
      confirmSelection.current = null
      confirmProgressRef.current = null
      setConfirmProgress(null)
      if (!scoped) setStep('configure')
    } catch (cause) {
      if (!controller.signal.aborted) {
        const diagnostic = formatHardwareSigningError(cause)
        logger.error(`[Hardware connection] Ledger account confirmation failed: ${diagnostic}`)
        confirmProgressRef.current = null
        setConfirmProgress(null)
        const notice = classifyLedgerImportError(cause)
        if (notice.recovery === 'reselect') {
          reselectNotice = notice
        } else {
          await showImportFailureAfterProbe(
            cause,
            { kind: 'confirm' },
            confirmApp ?? lastImportApp.current ?? ledgerAppName(pickerFamily, network)
          )
          setStep('accounts')
        }
      }
    } finally {
      if (abort.current === controller) {
        connecting.current = false
        if (!controller.signal.aborted) setReadingAccounts(false)
        confirmProgressRef.current = null
        setConfirmProgress(null)
      }
    }
    if (reselectNotice && !controller.signal.aborted) {
      failedStep.current = null
      confirmSelection.current = null
      lastNotice.current = null
      await restartAccountSelection()
      if (!controller.signal.aborted) setError(t(reselectNotice.messageKey, reselectNotice.values))
      return
    }
    if (scoped && exportedResult) await create(exportedResult)
  }

  const openFollower = async (
    family: LedgerSelectableFamily,
    failureStep: 'accounts' | 'connect'
  ) => {
    const shared = sharedLedger.current
    if (!shared) return
    const constraint = ledgerFollowerConstraint({
      family,
      network,
      sharedIndex: shared.sharedIndex,
      sourceFamily: shared.sourceFamily,
      sourcePath: shared.sourcePath,
      sourceOrigin: shared.sourceOrigin,
      otherPaths: shared.otherPaths
    })
    assignConstraint(constraint)
    if (constraint.kind === 'evm-field-locked') {
      const selection = evmFollowerSelection('ledger-live', constraint.sharedIndex)
      const pager = evmPagerValues(selection, 'follower')
      await readPage(
        family,
        selection.mode,
        pager.page,
        undefined,
        pager.paged,
        true,
        failureStep,
        { held: pager.held, paging: 'follower' }
      )
      return
    }
    if (constraint.kind === 'near-field-locked') {
      const account = ledgerIndex(0)
      await readPage(
        family,
        'standard',
        ledgerPage(1),
        { templateId: 'near', account },
        account,
        true,
        failureStep,
        undefined,
        constraint.sharedIndex
      )
      return
    }
    await readPage(
      family,
      constraint.mode,
      constraint.page,
      constraint.fixed,
      constraint.pagedIndex,
      true,
      failureStep
    )
  }

  const openFirstImportFamily = async (
    family: LedgerSelectableFamily,
    failureStep: 'accounts' | 'connect'
  ) => {
    if (sharedLedger.current) {
      await openFollower(family, failureStep)
      return
    }
    const current = connection.current
    const chooser = ledgerChooserConstraint({
      family,
      multiChain: (current?.families.length ?? 0) >= 2
    })
    if (chooser.kind === 'mode-locked') {
      assignConstraint(chooser)
      await readPage(
        family,
        chooser.mode,
        ledgerPage(1),
        chooser.fixed,
        ledgerIndex(0),
        true,
        failureStep
      )
      return
    }
    assignConstraint({ kind: 'free' })
    await readPage(
      family,
      LEDGER_PATH_MODES[family][0].value,
      ledgerPage(1),
      undefined,
      ledgerIndex(0),
      true,
      failureStep
    )
  }

  const restartAccountSelection = async () => {
    const current = connection.current
    const family = current?.families[0]
    if (!current || !family) {
      returnToChainsForRetry(lastTransport.current, {
        messageKey: 'hardware.ledgerSameDeviceMissing',
        recovery: 'retry-step'
      })
      return
    }
    selectedAccounts.current = []
    selectedZcashPath.current = undefined
    selectedZcashPreview.current = undefined
    nearAccountIds.current = undefined
    confirmSelection.current = null
    if (sharedLedger.current?.sourceOrigin === 'picked') {
      sharedLedger.current = null
    }
    await openFirstImportFamily(family, 'accounts')
  }

  const continueAccounts = async () => {
    const current = connection.current
    if (!picked || !current || connecting.current) return
    if (
      selectedDuplicateWallet(
        ledgerImportedLookups(catalog),
        picked,
        nearBoundRef.current,
        targetWalletId
      )
    ) {
      return
    }
    if (picked.kind === 'public' && pickerFamily === 'near') {
      const selected = selectedLedgerNearBoundAccountIds(nearBoundRef.current)
      if (selected.length === 0) return
      nearAccountIds.current = selected
    }
    if (picked.kind === 'zcash') {
      selectedZcashPath.current = picked.preview.derivationPath
      selectedZcashPreview.current = {
        derivationPath: picked.preview.derivationPath,
        displayAddress: picked.preview.displayAddress
      }
    } else {
      selectedAccounts.current = [
        ...selectedAccounts.current.filter(account => account.family !== pickerFamily),
        picked.account
      ]
    }
    const snapshot = visibleConfirmSelection(picked, nearBoundRef.current)
    if (snapshot) confirmSelection.current = snapshot
    const next = current.families[current.families.indexOf(pickerFamily) + 1]
    const expectedApp = next ? ledgerAppName(next, network) : confirmImportApp()
    if (!expectedApp) return
    lastImportApp.current = expectedApp
    connecting.current = true
    setReadingAccounts(true)
    setError('')
    dismissImportToast()
    try {
      const ready = await prepareLedgerImportApp(expectedApp, true)
      if (!ready || abort.current?.signal.aborted) return
      if (ready.status !== 'ready') {
        showImportDeviceNotice(ready, { kind: 'continue' })
        setStep('accounts')
        return
      }
    } catch (cause) {
      if (!abort.current?.signal.aborted) {
        await showImportFailureAfterProbe(cause, { kind: 'continue' }, expectedApp)
        setStep('accounts')
      }
      return
    } finally {
      connecting.current = false
      if (!abort.current?.signal.aborted) setReadingAccounts(false)
    }
    if (!next) {
      await confirmAccounts()
      return
    }
    if (
      pickerConstraintRef.current.kind === 'index-locked' ||
      pickerConstraintRef.current.kind === 'evm-field-locked' ||
      pickerConstraintRef.current.kind === 'near-field-locked'
    ) {
      if (sharedLedger.current) await openFollower(next, 'accounts')
      return
    }
    if (current.families.length >= 2) {
      const sourcePath =
        picked.kind === 'zcash' ? picked.preview.derivationPath : picked.account.derivationPath
      const nearIndex = pickerFamily === 'near' ? nearFirstChainSharedIndex(sourcePath) : null
      const sharedIndex =
        pickerFamily === 'evm' && isEvmMode(pathMode)
          ? evmFirstChainSharedIndex(
              evmSelectionFromPager({
                mode: pathMode,
                paged: pagedIndex,
                held: evmHeld,
                paging: 'free'
              })
            )
          : pickerFamily === 'near'
            ? nearIndex
            : picked.deviceIndex
      if (!isLedgerDerivationIndex(sharedIndex)) return
      sharedLedger.current = {
        sharedIndex,
        sourceFamily: pickerFamily,
        sourcePath,
        otherPaths: [],
        sourceOrigin: 'picked'
      }
      await openFollower(next, 'accounts')
      return
    }
    assignConstraint({ kind: 'free' })
    await readPage(
      next,
      LEDGER_PATH_MODES[next][0].value,
      ledgerPage(1),
      undefined,
      ledgerIndex(0),
      true
    )
  }
  const detect = async (transport: LedgerTransport) => {
    if (!canConnect || connecting.current) return
    sharedLedger.current = null
    assignConstraint({ kind: 'free' })
    if (sharedIndexRead?.status === 'aligned') {
      sharedLedger.current = {
        sharedIndex: sharedIndexRead.sharedIndex,
        sourceFamily: sharedIndexRead.sourceFamily,
        sourcePath: sharedIndexRead.sourcePath,
        otherPaths: sharedIndexRead.otherPaths,
        sourceOrigin: 'existing'
      }
    }
    lastTransport.current = transport
    connecting.current = true
    setSyncStart(undefined)
    const controller = new AbortController()
    abort.current = controller
    selectedAccounts.current = []
    selectedZcashPath.current = undefined
    selectedZcashPreview.current = undefined
    nearAccountIds.current = undefined
    confirmSelection.current = null
    setExported(null)
    setError('')
    dismissImportToast()
    setDevicePrompt('dialog')
    setStep('waiting')
    let deviceSelected = false
    try {
      const device = await discoverLedger(transport, controller.signal)
      deviceSelected = true
      controller.signal.throwIfAborted()
      if (targetWalletId) {
        useSettingsStore.getState().setLedgerSigningTransport(targetWalletId, transport)
      }
      connection.current = { device, transport, families: selectedFamilies }
      if (abort.current === controller) connecting.current = false
      const family = selectedFamilies[0]
      await openFirstImportFamily(family, 'connect')
    } catch (cause) {
      if (!controller.signal.aborted) {
        const diagnostic = formatHardwareSigningError(cause)
        if (!deviceSelected && isHardwareDeviceSelectionCancelled(cause)) {
          logger.info(`[Hardware connection] Ledger device selection cancelled: ${diagnostic}`)
          setError('')
          dismissImportToast()
          setStep('connect')
          return
        }
        logger.error(`[Hardware connection] Ledger connection failed: ${diagnostic}`)
        showImportFailure(cause, { kind: 'detect', transport })
        setStep('connect')
      }
    } finally {
      if (abort.current === controller) connecting.current = false
    }
  }
  const chooseBirthday = async () => {
    const result = await openModal<SyncStart | undefined>({
      title: t('hardware.syncOptions'),
      body: (resolve, close) => (
        <SyncOptionsModal
          initialSelection={syncStart}
          onConfirm={selection => {
            resolve(selection)
            close()
          }}
        />
      )
    })
    if (result) setSyncStart(result)
  }
  const create = async (result: {
    credential: LedgerHardwareCredential
    anchorProof?: LedgerPublicAccount
  }) => {
    if (accountIndex === null || provisioning.current) return
    if (
      !canCreateLedgerWallet({
        creating: creating || provisioning.current,
        walletName,
        firstWallet,
        password,
        confirmPassword
      })
    ) {
      return
    }
    provisioning.current = true
    setCreating(true)
    setError('')
    dismissImportToast()
    try {
      const provisioned = await ledgerHardwareProvisioningClient.provision({
        credential: ledgerProvisioningCredential(
          result.credential,
          birthdayHeight,
          accountIndex,
          network
        ),
        displayName: walletName.trim(),
        ...(targetWalletId
          ? { existingKeyDomainId: targetWalletId, anchorProof: result.anchorProof }
          : {}),
        ...(firstWallet ? { password } : {})
      })
      if (!targetWalletId && provisioned.status === 'already-committed') {
        const wallet = credentialDuplicateWallet(result.credential, ledgerImportedLookups(catalog))
        failedStep.current = { kind: 'create' }
        showImportNotice(
          {
            messageKey: wallet ? 'hardware.alreadyImportedIn' : 'hardware.alreadyImported',
            values: wallet ? { wallet } : undefined,
            recovery: 'none'
          },
          'none'
        )
        return
      }
      useSettingsStore
        .getState()
        .setLedgerSigningTransport(provisioned.keyDomainId, lastTransport.current)
      setPassword('')
      setConfirmPassword('')
      dismissImportToast()
      failedStep.current = null
      setStep('success')
    } catch (cause) {
      const diagnostic = formatHardwareSigningError(cause)
      logger.error(`[Hardware connection] Ledger provisioning failed: ${diagnostic}`)
      const existingWallet =
        diagnostic.includes(EXISTING_LEDGER_WALLET_ERROR) ||
        (cause instanceof Error && cause.message.includes(EXISTING_LEDGER_WALLET_ERROR))
      if (existingWallet) {
        const wallet = credentialDuplicateWallet(result.credential, ledgerImportedLookups(catalog))
        failedStep.current = { kind: 'create' }
        showImportNotice(
          {
            messageKey: wallet ? 'hardware.alreadyImportedIn' : 'hardware.alreadyImported',
            values: wallet ? { wallet } : undefined,
            recovery: 'none'
          },
          'none'
        )
        return
      }
      showImportFailure(cause, { kind: 'create' })
    } finally {
      provisioning.current = false
      setCreating(false)
    }
  }
  const rerunFailedStep = async (step: LedgerImportFailedStep) => {
    switch (step.kind) {
      case 'detect':
        await detect(step.transport)
        return
      case 'read-page': {
        const request = lastReadPage.current
        if (!request) {
          await detect(lastTransport.current)
          return
        }
        await readPage(
          request.family,
          request.mode,
          request.page,
          request.fixed,
          request.selectIndex,
          request.showWaiting,
          request.failureStep,
          request.evmPage,
          request.nearHeldIndex
        )
        return
      }
      case 'confirm': {
        const snapshot = confirmSelection.current
        if (snapshot) {
          if (pickerFamily === 'near' && !nearBoundSelectionSettled(nearBoundRef.current)) {
            setStep('accounts')
            const notice = lastNotice.current
            if (notice) showImportNotice(notice)
            return
          }
          const current = visibleConfirmSelection(picked, nearBoundRef.current)
          if (!current || !ledgerConfirmSelectionMatches(snapshot, current)) {
            invalidateConfirmRetry()
            return
          }
        }
        await confirmAccounts()
        return
      }
      case 'continue':
        await continueAccounts()
        return
      case 'create': {
        const result = exportedRef.current ?? exported
        if (result) await create(result)
        return
      }
      case 'catalog':
        setCatalogLoadAttempt(value => value + 1)
        return
      case 'credential':
        setCredentialLoadAttempt(value => value + 1)
        return
    }
  }
  const returnToChainsForRetry = (transport: LedgerTransport, notice: LedgerImportNotice) => {
    cancelConnection()
    failedStep.current = { kind: 'detect', transport }
    showImportNotice({ ...notice, recovery: 'retry-step' })
  }
  const retryFailedImport = async () => {
    const failed = failedStep.current
    const recovery = lastNotice.current?.recovery ?? 'retry-step'
    if (!failed || connecting.current || provisioning.current) return
    if (recovery === 'none') return
    if (
      failed.kind === 'confirm' &&
      recovery === 'retry-step' &&
      confirmSelection.current &&
      pickerFamily === 'near' &&
      !nearBoundSelectionSettled(nearBoundRef.current)
    ) {
      setStep('accounts')
      const notice = lastNotice.current
      if (notice) showImportNotice(notice)
      return
    }
    dismissImportToast()
    if (failed.kind === 'catalog' || failed.kind === 'credential') {
      await rerunFailedStep(failed)
      return
    }
    if (recovery === 'back-to-chains') {
      returnToChainsForRetry(
        lastTransport.current,
        lastNotice.current ?? {
          messageKey: 'hardware.ledgerSameDeviceMissing',
          recovery: 'back-to-chains'
        }
      )
      return
    }
    if (recovery === 'reselect') {
      await restartAccountSelection()
      return
    }
    if (
      (recovery === 'unlock' || recovery === 'open-app') &&
      connection.current &&
      failed.kind !== 'detect' &&
      failed.kind !== 'create'
    ) {
      const expectedApp =
        lastImportApp.current ??
        (failed.kind === 'read-page' && lastReadPage.current
          ? ledgerAppName(lastReadPage.current.family, network)
          : confirmImportApp())
      if (!expectedApp) {
        await rerunFailedStep(failed)
        return
      }
      const current = connection.current
      const controller = abort.current ?? new AbortController()
      if (!abort.current) abort.current = controller
      connecting.current = true
      setReadingAccounts(true)
      try {
        if (recovery === 'unlock') {
          const locked = await probeLedgerImportDevice({
            transport: current.transport,
            device: current.device,
            expectedApp,
            signal: controller.signal
          })
          if (controller.signal.aborted) return
          if (locked.status === 'locked') {
            showImportDeviceNotice(locked, failed)
            setStep(step === 'connect' ? 'connect' : 'accounts')
            return
          }
        }
        const ready = await prepareLedgerImportApp(expectedApp, true)
        if (!ready || controller.signal.aborted) return
        if (ready.status !== 'ready') {
          showImportDeviceNotice(ready, failed)
          setStep(step === 'connect' ? 'connect' : 'accounts')
          return
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          await showImportFailureAfterProbe(cause, failed, expectedApp)
          setStep(step === 'connect' ? 'connect' : 'accounts')
        }
        return
      } finally {
        if (abort.current === controller) {
          connecting.current = false
          if (!controller.signal.aborted) setReadingAccounts(false)
        }
      }
      dismissImportToast()
      await rerunFailedStep(failed)
      return
    }
    if (failed.kind === 'detect' || step === 'connect') {
      await detect(failed.kind === 'detect' ? failed.transport : lastTransport.current)
      return
    }
    if (recovery === 'reconnect') {
      const transport = connection.current?.transport ?? lastTransport.current
      const controller = abort.current ?? new AbortController()
      if (!abort.current) abort.current = controller
      try {
        const devices = await listPermittedLedgerDevices(transport, controller.signal)
        const device = selectSilentLedgerDevice(devices)
        if (!device || !connection.current) {
          returnToChainsForRetry(transport, {
            messageKey: 'hardware.ledgerSameDeviceMissing',
            recovery: 'retry-step'
          })
          return
        }
        connection.current = { ...connection.current, device }
        if (failed.kind === 'create') {
          await rerunFailedStep(failed)
          return
        }
        dismissImportToast()
        failedStep.current = null
        lastNotice.current = null
        setError('')
        await restartAccountSelection()
        return
      } catch (cause) {
        if (!controller.signal.aborted) showImportFailure(cause, failed)
        return
      }
    }
    await rerunFailedStep(failed)
  }
  retryFailedImportRef.current = retryFailedImport
  const duplicateWallet = selectedDuplicateWallet(
    ledgerImportedLookups(catalog),
    picked,
    nearBound,
    targetWalletId
  )
  const duplicateMessage = duplicateWallet ? ledgerDuplicateImportMessage(t, duplicateWallet) : ''
  const connectError = pathReuseBlocked ? t('hardware.pathReuseBlocked') : error
  const selectedRowAdded =
    picked?.kind === 'public' && picked.account.family !== 'near' && picked.registered
  return (
    <div className="page-container page-container--tab">
      <PageHeader
        title={scoped ? t('hardware.addLedgerNetworks') : t('hardware.connectLedger')}
        showBack={step === 'connect' || step === 'configure' || step === 'accounts'}
        backDisabled={creating}
        onBack={
          step === 'configure' || step === 'accounts'
            ? cancelConnection
            : () => {
                dismissImportToast()
                replace('/hardware/connect')
              }
        }
      />
      {step === 'connect' && (
        <>
          <div className="page-content min-h-0 space-y-4">
            <fieldset>
              <legend className="mb-3 text-sm font-medium">{t('hardware.chains')}</legend>
              <div className="grid grid-cols-3 gap-2">
                {familyChoices.map(({ family, enabled }) => {
                  const registered = registeredFamilies.includes(family)
                  const selected = registered || selectedFamilies.includes(family)
                  return (
                    <button
                      key={family}
                      type="button"
                      disabled={
                        !enabled ||
                        registered ||
                        (family === 'zcash' && !canAddZcash) ||
                        (scoped && !existingCredential)
                      }
                      aria-pressed={selected}
                      className={cn(
                        'relative flex h-16 w-full flex-col items-center justify-center gap-1 rounded-xl border px-2 text-center text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50 disabled:cursor-default',
                        selected
                          ? 'border-primary bg-primary/5 text-foreground'
                          : enabled
                            ? 'border-border bg-card text-muted hover:text-foreground'
                            : 'border-border bg-card text-muted',
                        enabled && !registered && 'disabled:opacity-50'
                      )}
                      onClick={() =>
                        setFamilies(current =>
                          current.includes(family)
                            ? current.filter(item => item !== family)
                            : [...current, family]
                        )
                      }
                    >
                      {registered && (
                        <span className="absolute right-1.5 top-1.5 flex size-4 items-center justify-center rounded-full bg-primary text-background">
                          <Icon icon="lucide:check" width={12} height={12} aria-hidden="true" />
                          <span className="sr-only">{t('hardware.added')}</span>
                        </span>
                      )}
                      <ChainIcon
                        chain={family}
                        showTooltip={false}
                        aria-hidden="true"
                        className="size-6 shrink-0 rounded-full"
                      />
                      <span className="min-w-0">
                        <span className="block font-medium leading-4">{CHAIN_NAMES[family]}</span>
                        {!enabled && (
                          <span className="block text-[10px] leading-3 text-muted">
                            {t('common.comingSoon')}
                          </span>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
            </fieldset>
            {scoped && catalogAvailable && !requestedAccount && (
              <p className="text-sm text-warning">{t('hardware.ledgerAccountUnavailable')}</p>
            )}
            {connectError && <p className="text-sm text-warning">{connectError}</p>}
          </div>
          <div className="page-footer space-y-2">
            <Button
              className="w-full h-[45px]"
              disabled={!canConnect}
              onClick={() => void detect('usb')}
            >
              {t('hardware.connectLedger')}
            </Button>
            <button
              type="button"
              className="w-full py-2 text-sm font-medium text-primary hover:text-primary/80 disabled:opacity-50"
              disabled={!canConnect}
              onClick={() => void detect('bluetooth')}
            >
              {t('hardware.useBluetooth')}
            </button>
          </div>
        </>
      )}
      {step === 'accounts' && (
        <>
          <LedgerAccountPicker
            family={pickerFamily}
            network={network}
            mode={pathMode}
            page={pageNumber}
            pagedIndex={pagedIndex}
            evmHeld={evmHeld}
            evmPaging={evmPaging}
            fixed={pathFixed}
            constraint={pickerConstraint}
            candidates={candidates}
            selectedPath={
              picked?.kind === 'zcash'
                ? picked.preview.derivationPath
                : picked?.account.derivationPath
            }
            previews={previews}
            busy={readingAccounts}
            busyMessage={deviceStatus.message}
            error={error}
            duplicateMessage={duplicateMessage}
            nearBound={nearBound}
            evmChainId={evmPreviewChainId}
            onEvmChain={selectEvmPreviewChain}
            onSelect={candidate => {
              if (pickerConstraintRef.current.kind === 'index-locked') return
              setPicked(candidate)
              invalidateConfirmRetryIfSelectionChanged(candidate, nearBoundRef.current)
              const path =
                candidate.kind === 'zcash'
                  ? candidate.preview.derivationPath
                  : candidate.account.derivationPath
              if (pickerFamily === 'evm' && isEvmMode(pathMode)) {
                const next = evmApplyRow(
                  evmSelectionFromPager({
                    mode: pathMode,
                    paged: pagedIndex,
                    held: evmHeld,
                    paging: evmPaging
                  }),
                  path,
                  evmPaging
                )
                if (!next) return
                const pager = evmPagerValues(next, evmPaging)
                setPagedIndex(pager.paged)
                setEvmHeld(pager.held)
                return
              }
              if (pickerConstraintRef.current.kind === 'near-field-locked') {
                // Rows on this page number the account. The locked index stays put.
                if (isLedgerDerivationIndex(candidate.deviceIndex)) {
                  setPathFixed({ templateId: 'near', account: candidate.deviceIndex })
                }
                return
              }
              if (isLedgerDerivationIndex(candidate.deviceIndex))
                setPagedIndex(candidate.deviceIndex)
            }}
            onMode={mode => {
              const constraint = pickerConstraintRef.current
              if (constraint.kind === 'evm-field-locked') {
                if (!isEvmMode(mode)) return
                const selection = evmFollowerSelection(mode, constraint.sharedIndex)
                const pager = evmPagerValues(selection, 'follower')
                void readPage(
                  pickerFamily,
                  selection.mode,
                  pager.page,
                  undefined,
                  pager.paged,
                  false,
                  'accounts',
                  { held: pager.held, paging: 'follower' }
                )
                return
              }
              if (constraint.kind !== 'free') return
              void readPage(pickerFamily, mode, ledgerPage(1))
            }}
            onPage={page => {
              const constraint = pickerConstraintRef.current
              if (constraint.kind === 'near-field-locked') {
                const account = ledgerPageStart(page)
                void readPage(
                  pickerFamily,
                  'standard',
                  page,
                  { templateId: 'near', account },
                  undefined,
                  false,
                  'accounts',
                  undefined,
                  constraint.sharedIndex
                )
                return
              }
              if (constraint.kind === 'index-locked') {
                void readPage(
                  pickerFamily,
                  constraint.mode,
                  constraint.page,
                  constraint.fixed,
                  constraint.pagedIndex
                )
                return
              }
              void readPage(
                pickerFamily,
                pathMode,
                page,
                pickerFamily === 'evm' ? undefined : pathFixed,
                undefined,
                false,
                'accounts',
                pickerFamily === 'evm' && isEvmMode(pathMode)
                  ? { held: evmHeld, paging: evmPaging }
                  : undefined
              )
            }}
            onPathCommit={commit => {
              const constraint = pickerConstraintRef.current
              if (constraint.kind === 'index-locked') return
              if (constraint.kind === 'near-field-locked') {
                const account =
                  commit.fixed?.templateId === 'near' ? commit.fixed.account : undefined
                if (commit.reread) {
                  void readPage(
                    pickerFamily,
                    'standard',
                    commit.page,
                    commit.fixed,
                    account,
                    false,
                    'accounts',
                    undefined,
                    constraint.sharedIndex
                  )
                  return
                }
                setPathFixed(commit.fixed)
                setPagedIndex(constraint.sharedIndex)
                const nextPicked =
                  account === undefined
                    ? null
                    : (candidates.find(candidate => candidate.deviceIndex === account) ?? null)
                setPicked(nextPicked)
                invalidateConfirmRetryIfSelectionChanged(nextPicked, nearBoundRef.current)
                return
              }
              const evmPage =
                commit.held !== undefined && isLedgerDerivationIndex(commit.held)
                  ? { held: commit.held, paging: commit.paging ?? evmPaging }
                  : undefined
              if (commit.reread) {
                void readPage(
                  pickerFamily,
                  pathMode,
                  commit.page,
                  commit.fixed,
                  commit.paged,
                  false,
                  'accounts',
                  evmPage
                )
                return
              }
              setPathFixed(commit.fixed)
              setPagedIndex(commit.paged)
              if (evmPage) setEvmHeld(evmPage.held)
              const nextPicked =
                candidates.find(candidate => candidate.deviceIndex === commit.paged) ?? null
              setPicked(nextPicked)
              invalidateConfirmRetryIfSelectionChanged(nextPicked, nearBoundRef.current)
            }}
            onRetryPreview={() => refreshPreviews(candidates)}
            onToggleNearAccount={accountId => {
              const next = toggleLedgerNearBoundAccount(nearBoundRef.current, accountId)
              commitNearBound(next)
              invalidateConfirmRetryIfSelectionChanged(picked, next)
            }}
            onRetryNearBound={() => setNearBoundRetry(attempt => attempt + 1)}
          />
          <div className="page-footer space-y-2">
            <Button
              className="w-full"
              disabled={
                readingAccounts ||
                !picked ||
                selectedRowAdded ||
                duplicateMessage !== '' ||
                (pickerFamily === 'near' &&
                  selectedLedgerNearBoundAccountIds(nearBound).length === 0)
              }
              onClick={() => void continueAccounts()}
            >
              {t('common.continue')}
            </Button>
            <Button className="w-full" variant="outline" onClick={cancelConnection}>
              {t('common.cancel')}
            </Button>
          </div>
        </>
      )}
      {step === 'waiting' && (
        <>
          <div
            className="page-content flex flex-col items-center justify-center gap-4 text-center"
            role="status"
            aria-live="polite"
          >
            {creating ? (
              <>
                <Icon icon="lucide:loader-2" width={32} className="animate-spin text-primary" />
                <p>{t('account.adding')}</p>
              </>
            ) : error ? (
              <p className="text-sm text-warning">{error}</p>
            ) : importBlocked && !readingAccounts ? (
              <p className="text-sm">{t('hardware.checkLedger')}</p>
            ) : (
              <>
                <Icon
                  icon={deviceStatus.awaitingDevice ? 'lucide:usb' : 'lucide:loader-2'}
                  width={32}
                  className={
                    deviceStatus.awaitingDevice ? 'text-primary' : 'animate-spin text-primary'
                  }
                />
                <p>{deviceStatus.message}</p>
                {confirmProgress && confirmProgress.steps.length > 1 ? (
                  <p className="text-xs text-muted">
                    {confirmProgress.index} / {confirmProgress.steps.length}{' '}
                    {confirmProgress.steps[confirmProgress.index - 1]?.app}
                  </p>
                ) : null}
              </>
            )}
          </div>
          <div className="page-footer space-y-2">
            <Button
              className="w-full"
              variant="outline"
              disabled={creating}
              onClick={cancelConnection}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </>
      )}
      {step === 'configure' && exported && (
        <>
          <div className="page-content space-y-4 pt-4">
            <div className="flex items-center gap-3">
              <Icon icon="lucide:check-circle-2" width={22} className="text-primary" />
              <span>{exported.credential.deviceName}</span>
            </div>
            <div>
              <label htmlFor="ledger-wallet-name" className="mb-2 block text-sm">
                {t('onboarding.accountName')}
              </label>
              <Input
                id="ledger-wallet-name"
                value={walletName}
                onChange={event => setNewWalletName(event.target.value)}
              />
            </div>
            {selectedFamilies.includes('zcash') && (
              <Button variant="outline" onClick={() => void chooseBirthday()}>
                {birthdayHeight === undefined
                  ? t('hardware.restoreFromDate')
                  : t('hardware.syncFromBlock', { height: birthdayHeight.toLocaleString() })}
              </Button>
            )}
            {firstWallet && (
              <div className="space-y-3">
                <PasswordInput
                  placeholder={t('onboarding.password')}
                  value={password}
                  onChange={setPassword}
                  error={
                    passwordIssue
                      ? t(`onboarding.${passwordIssue}`, {
                          min: PASSWORD_POLICY.MIN_LENGTH,
                          max: PASSWORD_POLICY.MAX_LENGTH
                        })
                      : undefined
                  }
                />
                <PasswordStrength password={password} />
                <PasswordInput
                  placeholder={t('onboarding.confirmPasswordPlaceholder')}
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                  error={
                    confirmPassword && password !== confirmPassword
                      ? t('onboarding.passwordsMismatch')
                      : undefined
                  }
                />
              </div>
            )}
            {error && <p className="text-sm text-warning">{error}</p>}
          </div>
          <div className="page-footer">
            <Button
              className="w-full"
              isLoading={creating}
              disabled={
                !canCreateLedgerWallet({
                  creating,
                  walletName,
                  firstWallet,
                  password,
                  confirmPassword
                })
              }
              onClick={() => void create(exported)}
            >
              {t('account.addWalletButton')}
            </Button>
          </div>
        </>
      )}
      {step === 'success' && (
        <>
          <div className="page-content flex flex-col items-center justify-center gap-4">
            <Icon icon="lucide:check-circle-2" width={40} className="text-primary" />
            <p>{scoped ? t('hardware.ledgerNetworksAdded') : t('hardware.ledgerWalletAdded')}</p>
          </div>
          <div className="page-footer">
            <Button className="h-[45px] w-full" onClick={() => window.close()}>
              {t('common.done')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
