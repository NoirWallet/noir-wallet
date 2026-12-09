import { useCallback, useEffect, useRef, useState } from 'react'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import type { ShieldWithdrawSourcePickerState } from '@/popup/components/transaction/ConfidentialSendForm'
import type { ShieldProvider } from '@/popup/services/asset-domains'
import type { SendAsset } from '@/popup/services/send-asset-order'
import { ZEC_ZCASH_ASSET } from '@/services/clients/near-intents/assets'
import type { FundingSource } from '@/types'
import type { SendAssetPickerState, SendDomainSession, SendSourcePicker } from '../types'
import { resolveSendDomainSession } from '../utils/send-domain-session'
import type { SendEntry } from './use-send-entry'

export function useSendDomainSession(entry: SendEntry) {
  const assetsRef = useRef<readonly SendAsset[]>([])
  const setSelectionRef = useRef<(value: SendAsset | null) => void>(() => {})
  const selectionRef = useRef<SendAsset | null>(null)
  const [domainSession, setDomainSession] = useState<SendDomainSession | null>(null)
  const [assetPickerState, setAssetPickerState] = useState<SendAssetPickerState | null>(null)
  const [sourcePickerState, setSourcePickerState] = useState<{
    key: string
    value: SendSourcePicker | null
  } | null>(null)
  const [nearSourceOptions, setNearSourceOptions] = useState<{
    key: string
    value: ShieldWithdrawSourcePickerState
  } | null>(null)
  const [zcashFundingSelection, setZcashFundingSelection] = useState<{
    key: string
    source: FundingSource
    revision: number
    resetDraft: boolean
  } | null>(null)
  const [publicModeRequest, requestPublicMode] = useState(0)
  const [shieldModeRequest, requestShieldMode] = useState(0)
  const { sendEntryKey } = entry
  const setAssetPickerOpen = (open: boolean) => setAssetPickerState({ key: sendEntryKey, open })
  const currentAssetPicker = assetPickerState?.key === sendEntryKey ? assetPickerState : null
  const assetPickerOpen = currentAssetPicker?.open ?? false

  useEffect(() => {
    setNearSourceOptions(null)
    setZcashFundingSelection(null)
  }, [sendEntryKey])

  useEffect(() => {
    setAssetPickerState(null)
  }, [entry.effectiveWalletId, entry.effectiveAccountId, entry.chainEndpointRuntimeKey])

  const currentSession = resolveSendDomainSession({
    domainSession,
    sendEntryKey,
    routeKey: entry.routeKey,
    entryScopeValid: entry.entryScopeValid,
    zcashEnabled: entry.zcashEnabled,
    provider: entry.searchParams.get('provider'),
    requestedSourceMode: entry.requestedSourceMode,
    initialZcashSource: entry.searchParams.get('from'),
    zcashKeySource: entry.zcashKeySource,
    confidentialEnabled: entry.confidentialEnabled,
    accountLoading: entry.accountLoading,
    contextChanging: entry.contextChanging,
    shieldedZcashAvailable: entry.shieldedZcashAvailable,
    defaultZcashFundingSource: entry.defaultZcashFundingSource,
    requestedAssetId: entry.requestedAssetId,
    requestedNetworkId: entry.requestedNetworkId,
    requestedRecipient: entry.requestedRecipient,
    requestedAmount: entry.requestedAmount
  })
  const shieldActive = currentSession.source === 'shield'
  const initialShieldPicker =
    shieldActive &&
    entry.requestedSourceMode === 'shield' &&
    !entry.requestedAssetId &&
    !entry.searchParams.has('provider')
  const sourcePicker: SendSourcePicker | null =
    sourcePickerState?.key === sendEntryKey
      ? sourcePickerState.value
      : initialShieldPicker
        ? { mode: 'shield', initial: true }
        : null
  const setSourcePicker = (value: SendSourcePicker | null) =>
    setSourcePickerState({ key: sendEntryKey, value })
  const zcashActive =
    ((shieldActive && currentSession.shieldProvider === 'zcash-shield') ||
      (!shieldActive && currentSession.publicZcash)) &&
    !sourcePicker
  const nearActive =
    shieldActive && currentSession.shieldProvider === 'near-confidential' && !sourcePicker
  const availableShieldProviders: ShieldProvider[] = [
    ...(entry.confidentialEnabled ? (['near-confidential'] as const) : []),
    ...(entry.shieldedZcashAvailable ? (['zcash-shield'] as const) : [])
  ]
  const selectZcash = (source: FundingSource) => {
    if (!entry.zcashEnabled || getFundingSourceUnavailableReason(entry.zcashKeySource, source))
      return
    setAssetPickerOpen(false)
    setZcashFundingSelection(previous => ({
      key: sendEntryKey,
      source,
      revision: (previous?.revision ?? 0) + 1,
      resetDraft: source === 'transparent' && !shieldActive && !currentSession.publicZcash
    }))
    setDomainSession({
      ...currentSession,
      source: source === 'shielded' ? 'shield' : 'main',
      shieldProvider: 'zcash-shield',
      zcashVisited: true,
      publicVisited: currentSession.publicVisited || source === 'transparent',
      publicZcash: currentSession.publicZcash || source === 'transparent',
      zcashInitialFundingSource: currentSession.zcashVisited
        ? currentSession.zcashInitialFundingSource
        : source,
      shieldEntry: currentSession.shieldEntry ?? {
        assetId: ZEC_ZCASH_ASSET,
        networkId: null,
        recipient: '',
        provider: 'near-confidential'
      }
    })
  }
  const openSourcePicker = (mode: 'shield' | 'zcash-public') => {
    if (mode === 'shield' && !currentSession.shieldEntry) {
      setDomainSession({
        ...currentSession,
        shieldEntry: {
          assetId: ZEC_ZCASH_ASSET,
          networkId: null,
          recipient: '',
          provider: 'near-confidential'
        }
      })
    }
    setSourcePicker({ mode })
  }
  const [{ reviewing: shieldReviewing, busy: shieldBusy }, setShieldState] = useState({
    reviewing: false,
    busy: false
  })
  const handleShieldStateChange = useCallback(
    (next: { readonly reviewing: boolean; readonly busy: boolean }) => {
      setShieldState(previous =>
        previous.reviewing === next.reviewing && previous.busy === next.busy ? previous : next
      )
    },
    []
  )
  const [{ reviewing: zcashReviewing, busy: zcashBusy }, setZcashState] = useState({
    reviewing: false,
    busy: false
  })
  const handleZcashStateChange = useCallback(
    (next: { readonly reviewing: boolean; readonly busy: boolean }) => {
      setZcashState(previous =>
        previous.reviewing === next.reviewing && previous.busy === next.busy ? previous : next
      )
    },
    []
  )
  const handleNearSourceOptions = useCallback(
    (value: ShieldWithdrawSourcePickerState) => {
      setNearSourceOptions({ key: sendEntryKey, value })
    },
    [sendEntryKey]
  )
  const nearPicker = nearSourceOptions?.key === sendEntryKey ? nearSourceOptions.value : null
  const activeZcashFundingSelection =
    zcashFundingSelection?.key === sendEntryKey ? zcashFundingSelection : null
  const switchSource = (
    sourceMode: 'main' | 'shield',
    assetId: string | null,
    recipient: string,
    networkId?: string,
    amount = '',
    selectedAsset?: SendAsset
  ) => {
    const setSelection = setSelectionRef.current
    const assets = assetsRef.current
    setAssetPickerOpen(false)
    if (selectedAsset) setSelection(selectedAsset)
    else if (sourceMode === 'main' && assetId)
      setSelection(assets.find(item => item.asset.asset.id === assetId) ?? null)
    setDomainSession({
      ...currentSession,
      source: sourceMode,
      publicVisited: currentSession.publicVisited || sourceMode === 'main',
      publicZcash:
        sourceMode === 'main' && assetId && assetId !== ZEC_ZCASH_ASSET
          ? false
          : currentSession.publicZcash,
      shieldProvider:
        sourceMode === 'shield' && currentSession.source === 'main'
          ? (availableShieldProviders[0] ?? currentSession.shieldProvider)
          : currentSession.shieldProvider,
      publicRecipient:
        sourceMode === 'main' && !currentSession.publicVisited
          ? recipient
          : currentSession.publicRecipient,
      publicAmount:
        sourceMode === 'main' && !currentSession.publicVisited
          ? amount
          : currentSession.publicAmount,
      shieldEntry:
        currentSession.shieldEntry ??
        (sourceMode === 'shield'
          ? {
              assetId,
              recipient,
              amount,
              networkId: networkId ?? null,
              provider: 'near-confidential'
            }
          : null)
    })
  }
  const switchMode = (mode: 'public' | 'private' | 'shield') => {
    const selected = selectionRef.current
    if (mode === 'private' || (mode === 'shield') === shieldActive) return
    if (mode === 'shield') {
      if ((zcashActive || !entry.confidentialEnabled) && entry.shieldedZcashAvailable) {
        selectZcash('shielded')
      } else if (selected?.chain.chain.family === 'evm' && !currentSession.publicZcash) {
        requestShieldMode(value => value + 1)
      } else {
        switchSource('shield', selected?.asset.asset.id ?? null, '', undefined, '')
      }
    } else if (
      zcashActive &&
      entry.zcashSources.some(source => source.type === 'transparent' && !source.disabledReason)
    ) {
      selectZcash('transparent')
    } else if (nearActive) {
      requestPublicMode(value => value + 1)
    } else if (zcashActive) {
      setDomainSession({
        ...currentSession,
        source: 'main',
        publicVisited: true,
        publicZcash: false
      })
    } else {
      switchSource('main', null, '', undefined, '')
    }
  }

  return {
    assetsRef,
    setSelectionRef,
    selectionRef,
    setDomainSession,
    setAssetPickerState,
    setAssetPickerOpen,
    currentAssetPicker,
    assetPickerOpen,
    currentSession,
    shieldActive,
    sourcePicker,
    setSourcePicker,
    zcashActive,
    nearActive,
    availableShieldProviders,
    selectZcash,
    openSourcePicker,
    shieldReviewing,
    shieldBusy,
    handleShieldStateChange,
    zcashReviewing,
    zcashBusy,
    handleZcashStateChange,
    handleNearSourceOptions,
    nearPicker,
    activeZcashFundingSelection,
    publicModeRequest,
    shieldModeRequest,
    switchSource,
    switchMode
  }
}

export type SendDomainSessionState = ReturnType<typeof useSendDomainSession>
