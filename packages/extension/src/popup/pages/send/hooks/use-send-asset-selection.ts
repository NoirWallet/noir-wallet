import { useEffect, useMemo, useRef, useState } from 'react'
import { resolveSendAssetSelection, type SendAsset } from '@/popup/services/send-asset-order'
import type { FundingSource } from '@/types'
import type { SendDomainSession } from '../types'
import { listSelectableSendAssets } from '../utils/send-assets'
import type { SendEntry } from './use-send-entry'

interface SelectionSnapshot {
  scopeKey: string
  entryKey: string
  requestedAssetId: string | null
  value: SendAsset | null
}

export function useSendAssetSelection(
  entry: SendEntry,
  domain: {
    readonly shieldActive: boolean
    readonly selectZcash: (source: FundingSource) => void
    readonly currentSession: SendDomainSession
    readonly assetsRef: { current: readonly SendAsset[] }
    readonly setSelectionRef: { current: (value: SendAsset | null) => void }
    readonly selectionRef: { current: SendAsset | null }
  }
) {
  const [selectionSnapshot, setSelectionSnapshot] = useState<SelectionSnapshot | null>(null)
  const appliedRequestedAssetRef = useRef<string | null>(null)
  const { model, loadStatus, requestedAssetId, scopeKey, routeKey, sendEntryKey } = entry
  const assets = useMemo(() => listSelectableSendAssets(model), [model])
  const setSelection = (value: SendAsset | null) =>
    setSelectionSnapshot({ scopeKey, entryKey: routeKey, requestedAssetId, value })
  const selectedSnapshot =
    selectionSnapshot?.scopeKey === scopeKey &&
    selectionSnapshot.entryKey === routeKey &&
    selectionSnapshot.requestedAssetId === requestedAssetId
      ? selectionSnapshot
      : null
  const selectedAssetId = selectedSnapshot
    ? (selectedSnapshot.value?.asset.asset.id ?? null)
    : requestedAssetId
  const selection = resolveSendAssetSelection(
    assets,
    selectedAssetId,
    selectedSnapshot?.value ?? null
  )
  domain.assetsRef.current = assets
  domain.setSelectionRef.current = setSelection
  domain.selectionRef.current = selection

  useEffect(() => {
    setSelectionSnapshot(null)
  }, [entry.effectiveWalletId, entry.effectiveAccountId, entry.chainEndpointRuntimeKey])

  useEffect(() => {
    if (selection?.chain.chain.family !== 'evm' || entry.requestedSourceMode !== 'private') return
    entry.replace(
      `/transfer?${new URLSearchParams({
        assetId: selection.asset.asset.id,
        from: 'private',
        to: 'shield',
        mode: 'private',
        intent: 'withdraw'
      })}`
    )
  }, [entry.replace, entry.requestedSourceMode, selection])

  useEffect(() => {
    // Match the previous dependency list so this request still closes over that render's session.
    if (
      domain.shieldActive ||
      !selectedAssetId ||
      !model ||
      appliedRequestedAssetRef.current === `${sendEntryKey}:${selectedAssetId}`
    ) {
      return
    }
    const requested = model.assets.find(asset => asset.asset.id === selectedAssetId)
    if (!requested) {
      if (loadStatus !== 'loading')
        appliedRequestedAssetRef.current = `${sendEntryKey}:${selectedAssetId}`
      return
    }
    const chain = model.chains.find(item => item.chain.id === requested.asset.chainId)
    appliedRequestedAssetRef.current = `${sendEntryKey}:${selectedAssetId}`
    if (chain?.chain.family === 'zcash') {
      domain.selectZcash(domain.currentSession.zcashInitialFundingSource)
    }
  }, [loadStatus, model, selectedAssetId, domain.shieldActive, sendEntryKey])

  return { assets, selection, setSelection, selectedAssetId }
}

export type SendAssetSelectionState = ReturnType<typeof useSendAssetSelection>
