import { InlineError } from '@/popup/components/common/InlineError'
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
} from '../../services/account-networks-client'
import { ledgerHardwareProvisioningClient } from '../../services/hardware-provisioning-client'
import { exportLedgerWalletAccounts } from '../../services/ledger-account-export'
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
import { setActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near'
import type { NearReadRpc } from '@/infrastructure/chains/near/near-rpc-types'
import { ledgerNearImportedAccountIds } from '@/core/wallet/ledger-hardware-credential'
import type { Network } from '@/types'
import {
  loadLedgerAccountCandidates,
  LEDGER_PATH_MODES,
  type LedgerAccountCandidate,
  type LedgerEvmCandidatePage,
  type LedgerSelectableFamily
} from '../../services/ledger-account-discovery'
import {
  readLedgerAccountPreview,
  resolveLedgerEvmPreviewConfig,
  type LedgerAccountPreview
} from '../../services/ledger-account-preview'
import { chainEndpointSettingsClient } from '../../services/chain-endpoint-settings-client'
import {
  applyLedgerNearBoundResult,
  LEDGER_NEAR_BOUND_DEBOUNCE_MS,
  loadLedgerNearBoundAccounts,
  openLedgerNearBound,
  selectedLedgerNearBoundAccountIds,
  toggleLedgerNearBoundAccount,
  type LedgerNearBoundSelection,
  type LedgerNearBoundState
} from '../../services/ledger-near-bound-accounts'
import { LedgerAccountPicker } from './LedgerAccountPicker'
import {
  ledgerAppName,
  ledgerDeviceStatus,
  type LedgerDeviceStatus
} from '../../services/ledger-device-status'
import { cn } from '@/lib/utils'
import { getNewPasswordIssue, isNewPasswordValid } from '@/core/wallet/password-policy'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { nextHardwareWalletName } from '@/lib/hardware-connect-options'
import {
  formatHardwareSigningError,
  isHardwareDeviceSelectionCancelled
} from '@/lib/hardware-signing-error'
import { LEDGER_DEVICE_BUSY_MESSAGE, ledgerUserErrorMessage } from '@/lib/ledger/user-error'
import { logger } from '@/lib/logger'
import {
  ledgerCatalogWallets,
  ledgerProvisioningCredential,
  ledgerAccountChoiceLabel,
  ledgerLogicalAccountIndex,
  ledgerRegisteredFamilies,
  ledgerCanAddZcashAccount,
  ledgerAvailableFamilies,
  ledgerFamilyChoices,
  ledgerPickerFamilies,
  ledgerSelectedPaths
} from '@/popup/services/ledger-connect-model'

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

const EXISTING_LEDGER_WALLET_ERROR = 'Ledger Wallet already exists; select it to add accounts'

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
  const wallets = new Map<string, LedgerImportedAccountLookup>()
  for (const account of catalog?.accounts ?? []) {
    if (
      account.walletSource.kind !== 'hardware' ||
      account.walletSource.hardware.vendor !== 'ledger'
    ) {
      continue
    }
    const chains = account.networks.flatMap(network =>
      isLedgerChainFamily(network.chain.family)
        ? [
            {
              family: network.chain.family,
              addresses: network.addresses.map(item => item.value)
            }
          ]
        : []
    )
    const existing = wallets.get(account.walletId)
    wallets.set(account.walletId, {
      walletId: account.walletId,
      walletDisplayName: existing?.walletDisplayName ?? account.walletDisplayName,
      chains: [...(existing?.chains ?? []), ...chains]
    })
  }
  return [...wallets.values()]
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
  const [catalogReadError, setCatalogReadError] = useState<string | true>('')
  const [credentialReadError, setCredentialReadError] = useState('')
  const [catalogLoadAttempt, setCatalogLoadAttempt] = useState(0)
  const [credentialLoadAttempt, setCredentialLoadAttempt] = useState(0)
  const loading = catalogLoading || credentialLoading
  const [catalogAvailable, setCatalogAvailable] = useState(false)
  const [step, setStep] = useState<'connect' | 'waiting' | 'accounts' | 'configure' | 'success'>(
    'connect'
  )
  const [selectedWalletId, setTargetWalletId] = useState('')
  const [selectedAccount, setTargetAccount] = useState('0')
  const [existingCredential, setExistingCredential] = useState<
    LedgerHardwareCredential | undefined
  >()
  const [families, setFamilies] = useState<readonly LedgerChainFamily[]>(scoped ? [] : ['zcash'])
  const [exported, setExported] = useState<{
    credential: LedgerHardwareCredential
    anchorProof?: LedgerPublicAccount
  } | null>(null)
  const [walletName, setWalletName] = useState('Ledger Wallet 1')
  const walletNameEdited = useRef(false)
  const newWalletName = useRef('Ledger Wallet 1')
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
  const abort = useRef<AbortController | null>(null)
  const previewAbort = useRef<AbortController | null>(null)
  const selectedAccounts = useRef<readonly LedgerPublicAccount[]>([])
  const selectedZcashPath = useRef<string | undefined>(undefined)
  const nearAccountIds = useRef<readonly string[] | undefined>(undefined)
  const nearBoundRef = useRef<LedgerNearBoundState>({ status: 'idle' })
  const nearBoundAbort = useRef<AbortController | null>(null)
  const connection = useRef<{
    device: NonNullable<LedgerSessionOptions['device']>
    transport: LedgerTransport
    families: readonly LedgerChainFamily[]
    pickers: readonly LedgerSelectableFamily[]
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
  const wallets = ledgerCatalogWallets(catalog)
  const requestedAccount = scoped
    ? catalog?.accounts.find(
        account =>
          account.walletId === requestedWalletId &&
          account.accountId === requestedAccountId &&
          account.walletSource.kind === 'hardware' &&
          account.walletSource.hardware.vendor === 'ledger'
      )
    : undefined
  const targetWalletId = scoped ? (requestedAccount?.walletId ?? '') : selectedWalletId
  const targetAccount = scoped ? String(requestedAccount?.accountIndex ?? '') : selectedAccount
  const target = wallets.find(wallet => wallet.id === targetWalletId)
  const accountIndex = ledgerLogicalAccountIndex(targetAccount, target?.accounts ?? [])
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
  const canAddZcash =
    (!targetWalletId || targetAccount !== 'new') &&
    ledgerCanAddZcashAccount(existingCredential, accountIndex, network)
  const availableFamilies = ledgerAvailableFamilies(network)
  const selectedFamilies = families.filter(
    family => availableFamilies.includes(family) && (family !== 'zcash' || canAddZcash)
  )
  const firstWallet = !loading && !catalog?.accounts.length && retainedWalletCount === 0
  const familyChoices = ledgerFamilyChoices(availableFamilies)
  useEffect(() => {
    if (catalog && !targetWalletId && !walletNameEdited.current) {
      const suggested = nextHardwareWalletName('ledger', catalog.accounts)
      newWalletName.current = suggested
      setWalletName(suggested)
    }
  }, [catalog, targetWalletId])
  useEffect(() => {
    let disposed = false
    setCatalogLoading(true)
    setCatalogAvailable(false)
    setCatalogReadError('')
    void accountNetworksClient
      .getCatalog()
      .then(result => {
        if (!disposed) {
          setCatalog(result)
          setCatalogAvailable(true)
        }
      })
      .catch(cause => {
        if (!disposed) setCatalogReadError(cause instanceof Error ? cause.message : true)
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
    let disposed = false
    setExistingCredential(undefined)
    setCredentialReadError('')
    if (!targetWalletId) {
      setCredentialLoading(false)
      return
    }
    setCredentialLoading(true)
    void ledgerHardwareProvisioningClient
      .getCredential(targetWalletId)
      .then(credential => {
        if (!disposed) setExistingCredential(credential)
      })
      .catch(cause => {
        if (!disposed) {
          const diagnostic = formatHardwareSigningError(cause)
          logger.error(`[Hardware connection] Ledger credential loading failed: ${diagnostic}`)
          setCredentialReadError(ledgerUserErrorMessage(cause) ?? diagnostic)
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
  const assignConstraint = (constraint: LedgerPickerConstraint) => {
    pickerConstraintRef.current = constraint
    setPickerConstraint(constraint)
  }
  const cancelConnection = () => {
    if (provisioning.current) return
    abort.current?.abort()
    previewAbort.current?.abort()
    abort.current = null
    connecting.current = false
    setReadingAccounts(false)
    setError('')
    setCandidates([])
    setPicked(null)
    setExported(null)
    connection.current = null
    selectedAccounts.current = []
    selectedZcashPath.current = undefined
    nearAccountIds.current = undefined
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
      connection.current = null
      selectedAccounts.current = []
      selectedZcashPath.current = undefined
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
    const app = ledgerAppName(family, network)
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
    } catch (cause) {
      if (!controller.signal.aborted) {
        const diagnostic = formatHardwareSigningError(cause)
        logger.error(`[Hardware connection] Ledger account discovery failed: ${diagnostic}`)
        setError(ledgerUserErrorMessage(cause) ?? diagnostic)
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
    if (
      !current ||
      !controller ||
      accountIndex === null ||
      connecting.current ||
      (current.families.includes('zcash') &&
        !registeredFamilies.includes('zcash') &&
        selectedZcashPath.current === undefined)
    )
      return
    connecting.current = true
    setReadingAccounts(true)
    setError('')
    previewAbort.current?.abort()
    setStep('waiting')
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
        nearAccountIds: nearAccountIds.current,
        alignedIndex: importAlignedIndex(),
        existing: existingCredential,
        signal: controller.signal,
        onStep: (app, interaction) => {
          if (!controller.signal.aborted) setDevicePrompt({ app, interaction })
        }
      })
      controller.signal.throwIfAborted()
      setExported(result)
      setStep('configure')
    } catch (cause) {
      if (!controller.signal.aborted) {
        const diagnostic = formatHardwareSigningError(cause)
        logger.error(`[Hardware connection] Ledger account confirmation failed: ${diagnostic}`)
        setError(ledgerUserErrorMessage(cause) ?? diagnostic)
        setStep(current.pickers.length ? 'accounts' : 'connect')
      }
    } finally {
      if (abort.current === controller) {
        connecting.current = false
        if (!controller.signal.aborted) setReadingAccounts(false)
      }
    }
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
    } else {
      selectedAccounts.current = [
        ...selectedAccounts.current.filter(account => account.family !== pickerFamily),
        picked.account
      ]
    }
    const next = current.pickers[current.pickers.indexOf(pickerFamily) + 1]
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
    if (
      accountIndex === null ||
      !catalogAvailable ||
      loading ||
      connecting.current ||
      selectedFamilies.length === 0 ||
      (!!targetWalletId && !existingCredential) ||
      pathReuseBlocked
    )
      return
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
    nearAccountIds.current = undefined
    setExported(null)
    setError('')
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
      const pickers = ledgerPickerFamilies(selectedFamilies, registeredFamilies)
      connection.current = { device, transport, families: selectedFamilies, pickers }
      if (abort.current === controller) connecting.current = false
      if (pickers[0]) {
        const family = pickers[0]
        if (sharedLedger.current) {
          await openFollower(family, 'connect')
        } else {
          const chooser = ledgerChooserConstraint({
            family,
            multiChain: selectedFamilies.length >= 2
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
              'connect'
            )
          } else {
            assignConstraint({ kind: 'free' })
            await readPage(
              family,
              LEDGER_PATH_MODES[family][0].value,
              ledgerPage(1),
              undefined,
              ledgerIndex(0),
              true,
              'connect'
            )
          }
        }
      } else await confirmAccounts()
    } catch (cause) {
      if (!controller.signal.aborted) {
        const diagnostic = formatHardwareSigningError(cause)
        if (!deviceSelected && isHardwareDeviceSelectionCancelled(cause)) {
          logger.info(`[Hardware connection] Ledger device selection cancelled: ${diagnostic}`)
          setError('')
          setStep('connect')
          return
        }
        logger.error(`[Hardware connection] Ledger connection failed: ${diagnostic}`)
        setError(ledgerUserErrorMessage(cause) ?? diagnostic)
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
  const create = async () => {
    if (!exported || accountIndex === null || provisioning.current) return
    provisioning.current = true
    setCreating(true)
    setError('')
    try {
      const provisioned = await ledgerHardwareProvisioningClient.provision({
        credential: ledgerProvisioningCredential(
          exported.credential,
          birthdayHeight,
          accountIndex,
          network
        ),
        displayName: walletName.trim(),
        ...(targetWalletId
          ? { existingKeyDomainId: targetWalletId, anchorProof: exported.anchorProof }
          : {}),
        ...(firstWallet ? { password } : {})
      })
      if (!targetWalletId && provisioned.status === 'already-committed') {
        setError(
          ledgerDuplicateImportMessage(
            t,
            credentialDuplicateWallet(exported.credential, ledgerImportedLookups(catalog))
          )
        )
        return
      }
      useSettingsStore
        .getState()
        .setLedgerSigningTransport(provisioned.keyDomainId, lastTransport.current)
      setPassword('')
      setConfirmPassword('')
      setStep('success')
    } catch (cause) {
      const diagnostic = formatHardwareSigningError(cause)
      logger.error(`[Hardware connection] Ledger provisioning failed: ${diagnostic}`)
      const existingWallet =
        diagnostic.includes(EXISTING_LEDGER_WALLET_ERROR) ||
        (cause instanceof Error && cause.message.includes(EXISTING_LEDGER_WALLET_ERROR))
      setError(
        existingWallet
          ? ledgerDuplicateImportMessage(
              t,
              credentialDuplicateWallet(exported.credential, ledgerImportedLookups(catalog))
            )
          : (ledgerUserErrorMessage(cause) ?? diagnostic)
      )
    } finally {
      provisioning.current = false
      setCreating(false)
    }
  }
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
        title={
          scoped
            ? t('hardware.addLedgerNetworks')
            : targetWalletId
              ? t('hardware.addLedgerAccounts')
              : t('hardware.connectLedger')
        }
        showBack={step === 'connect' || step === 'configure' || step === 'accounts'}
        backDisabled={creating}
        onBack={
          step === 'configure' || step === 'accounts'
            ? cancelConnection
            : () => replace('/hardware/connect')
        }
      />
      {step === 'connect' && (
        <>
          <div className="page-content min-h-0 space-y-4">
            {wallets.length > 0 && (
              <div className={cn('grid gap-3', target && 'grid-cols-2')}>
                <div className="min-w-0">
                  <label htmlFor="ledger-wallet" className="mb-2 block text-sm text-muted">
                    {t('onboarding.wallet')}
                  </label>
                  <select
                    id="ledger-wallet"
                    disabled={scoped}
                    className="h-[45px] w-full min-w-0 rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
                    value={targetWalletId}
                    onChange={event => {
                      const wallet = wallets.find(item => item.id === event.target.value)
                      setTargetWalletId(event.target.value)
                      setTargetAccount(String(wallet?.accounts[0]?.index ?? 0))
                      setFamilies([])
                      setError('')
                      if (wallet) setWalletName(wallet.name)
                      else setWalletName(newWalletName.current)
                    }}
                  >
                    <option value="">{t('hardware.newLedgerWallet')}</option>
                    {wallets.map(wallet => (
                      <option key={wallet.id} value={wallet.id}>
                        {wallet.name}
                      </option>
                    ))}
                  </select>
                </div>
                {target && (
                  <div className="min-w-0">
                    <label
                      htmlFor="ledger-logical-account"
                      className="mb-2 block text-sm text-muted"
                    >
                      {t('portfolio.account')}
                    </label>
                    <select
                      id="ledger-logical-account"
                      disabled={scoped}
                      className="h-[45px] w-full min-w-0 rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
                      value={targetAccount}
                      onChange={event => {
                        setTargetAccount(event.target.value)
                        setError('')
                      }}
                    >
                      {target.accounts.map(account => (
                        <option key={account.index} value={account.index}>
                          {ledgerAccountChoiceLabel(target.name, account)}
                        </option>
                      ))}
                      <option value="new">{t('account.addAccountMenu')}</option>
                    </select>
                  </div>
                )}
              </div>
            )}
            <fieldset>
              <legend className="mb-3 text-sm font-medium">{t('hardware.chains')}</legend>
              <div
                className={cn(
                  'grid grid-cols-3 gap-2 overflow-y-auto',
                  wallets.length > 0 ? 'max-h-40' : 'max-h-56'
                )}
              >
                {familyChoices.map(({ family, enabled }) => {
                  const registered = registeredFamilies.includes(family)
                  const selected = enabled && (!!registered || selectedFamilies.includes(family))
                  return (
                    <button
                      key={family}
                      type="button"
                      disabled={!enabled || !!registered || (family === 'zcash' && !canAddZcash)}
                      aria-pressed={selected}
                      className={cn(
                        'flex h-16 w-full flex-col items-center justify-center gap-1 rounded-xl border px-2 text-center text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50 disabled:cursor-default',
                        selected
                          ? 'border-primary bg-primary/5 text-foreground'
                          : enabled
                            ? 'border-border bg-card text-muted hover:text-foreground'
                            : 'border-border bg-card text-muted',
                        enabled ? 'disabled:opacity-50' : 'disabled:opacity-100'
                      )}
                      onClick={() =>
                        setFamilies(current =>
                          current.includes(family)
                            ? current.filter(item => item !== family)
                            : [...current, family]
                        )
                      }
                    >
                      <ChainIcon
                        chain={family}
                        showTooltip={false}
                        aria-hidden="true"
                        className="size-6 shrink-0 rounded-full"
                      />
                      <span className="min-w-0">
                        <span className="block font-medium leading-4">{CHAIN_NAMES[family]}</span>
                        {!enabled ? (
                          <span className="block text-[10px] leading-3 text-muted">
                            {t('common.comingSoon')}
                          </span>
                        ) : (
                          registered && (
                            <span className="block text-[10px] leading-3 text-muted">
                              {t('hardware.added')}
                            </span>
                          )
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
            </fieldset>
            {catalogReadError && (
              <InlineError
                message={
                  catalogReadError === true
                    ? t('hardware.walletCheckFailed')
                    : t('hardware.walletCheck', { error: catalogReadError })
                }
                retrying={loading}
                onRetry={() => setCatalogLoadAttempt(value => value + 1)}
              />
            )}
            {credentialReadError && (
              <InlineError
                message={t('hardware.ledgerWalletError', { error: credentialReadError })}
                retrying={loading}
                onRetry={() => setCredentialLoadAttempt(value => value + 1)}
              />
            )}
            {scoped && catalogAvailable && !requestedAccount && (
              <p className="text-sm text-danger">{t('hardware.ledgerAccountUnavailable')}</p>
            )}
            {connectError === LEDGER_DEVICE_BUSY_MESSAGE ? (
              <InlineError
                message={t('hardware.ledgerBusy')}
                onRetry={() => void detect(lastTransport.current)}
              />
            ) : (
              connectError && <p className="text-sm text-danger">{connectError}</p>
            )}
          </div>
          <div className="page-footer space-y-2">
            <Button
              className="w-full h-[45px]"
              disabled={
                !catalogAvailable ||
                loading ||
                accountIndex === null ||
                !selectedFamilies.length ||
                (!!targetWalletId && !existingCredential) ||
                pathReuseBlocked
              }
              onClick={() => void detect('usb')}
            >
              {t('hardware.connectLedger')}
            </Button>
            <button
              type="button"
              className="w-full py-2 text-sm font-medium text-primary hover:text-primary/80 disabled:opacity-50"
              disabled={
                !catalogAvailable ||
                loading ||
                accountIndex === null ||
                !selectedFamilies.length ||
                (!!targetWalletId && !existingCredential) ||
                pathReuseBlocked
              }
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
                setPicked(
                  account === undefined
                    ? null
                    : (candidates.find(candidate => candidate.deviceIndex === account) ?? null)
                )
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
              setPicked(
                candidates.find(candidate => candidate.deviceIndex === commit.paged) ?? null
              )
            }}
            onRetryPreview={() => refreshPreviews(candidates)}
            onToggleNearAccount={accountId =>
              commitNearBound(toggleLedgerNearBoundAccount(nearBoundRef.current, accountId))
            }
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
            <Icon
              icon={deviceStatus.awaitingDevice ? 'lucide:usb' : 'lucide:loader-2'}
              width={32}
              className={deviceStatus.awaitingDevice ? 'text-primary' : 'animate-spin text-primary'}
            />
            <p>{deviceStatus.message}</p>
          </div>
          <div className="page-footer space-y-2">
            <Button className="w-full" variant="outline" onClick={cancelConnection}>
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
                {t('account.walletName')}
              </label>
              {targetWalletId ? (
                <Input id="ledger-wallet-name" value={target?.name ?? ''} readOnly />
              ) : (
                <Input
                  id="ledger-wallet-name"
                  value={walletName}
                  onChange={event => {
                    walletNameEdited.current = true
                    newWalletName.current = event.target.value
                    setWalletName(event.target.value)
                  }}
                />
              )}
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
            {error && <p className="text-sm text-danger">{error}</p>}
          </div>
          <div className="page-footer">
            <Button
              className="w-full"
              isLoading={creating}
              disabled={
                creating ||
                !walletName.trim() ||
                (firstWallet && (!isNewPasswordValid(password) || password !== confirmPassword))
              }
              onClick={() => void create()}
            >
              {targetWalletId ? t('hardware.addAccounts') : t('account.addWalletButton')}
            </Button>
          </div>
        </>
      )}
      {step === 'success' && (
        <>
          <div className="page-content flex flex-col items-center justify-center gap-4">
            <Icon icon="lucide:check-circle-2" width={40} className="text-primary" />
            <p>{t('hardware.ledgerAccountsAdded')}</p>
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
