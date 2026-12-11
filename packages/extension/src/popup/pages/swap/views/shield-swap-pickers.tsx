import { ShieldSwapTokenDialog } from '../components/shield-swap-token-dialog'
import type { RheaSwapToken } from '@/services/swap/providers/rhea'
import { isZecToken } from '../utils/helper'
import {
  SHIELD_SWAP_ZEC_INTENTS_SELECTION_ID,
  SHIELD_SWAP_ZEC_NATIVE_SELECTION_ID,
  SHIELD_SWAP_ZEC_TRANSPARENT_SELECTION_ID
} from '@/popup/pages/shield/model/swap-zec-sources'
import { useNavigate } from '../../../provider/Router'
import { readSwapPageRefs, setSwapPageState, useSwapPageView } from '../swap-page-store'
import type { SwapPageSources } from '../types'

export function ShieldSwapPickers({ actions, session }: SwapPageSources) {
  const { navigate } = useNavigate()
  const { shieldNativeZecSwap, swap } = useSwapPageView()
  const { activateShieldNearIntentsZecSwap, activateShieldNativeZecSwap, selectNativeZecSource } =
    actions
  const {
    nativeConfidentialDestinationTokens,
    setShieldDestinationPickerOpen,
    setShieldZecPickerOpen,
    setShieldZecSource,
    shieldDestinationPickerOpen,
    shieldPickerNetwork,
    shieldSourceInitialized,
    shieldZecPickerOpen,
    shieldZecSource
  } = session
  const { reviewAfterQuoteRefresh } = readSwapPageRefs()
  const picker = shieldZecPickerOpen
    ? 'source'
    : shieldDestinationPickerOpen && shieldNativeZecSwap && swap.isZecSource
      ? 'destination'
      : null
  return (
    <ShieldSwapTokenDialog
      resetKey={picker ?? 'closed'}
      open={picker !== null}
      onOpenChange={open => {
        if (open) return
        if (picker === 'source') setShieldZecPickerOpen(false)
        else setShieldDestinationPickerOpen(false)
      }}
      purpose={picker === 'destination' ? 'swap-destination' : 'swap-source'}
      initialNetwork={picker === 'source' ? shieldPickerNetwork : undefined}
      selectedKey={
        picker === 'destination'
          ? swap.tokenOut?.assetId
          : shieldZecSource === 'native-shielded'
            ? SHIELD_SWAP_ZEC_NATIVE_SELECTION_ID
            : shieldZecSource === 'native-transparent'
              ? SHIELD_SWAP_ZEC_TRANSPARENT_SELECTION_ID
              : SHIELD_SWAP_ZEC_INTENTS_SELECTION_ID
      }
      onSelect={selection => {
        if (picker === 'destination') {
          if (selection.kind === 'native-zec' && selection.fundingSource) {
            const zec =
              swap.tokens.find((token: RheaSwapToken) => isZecToken(token)) ??
              nativeConfidentialDestinationTokens.find((token: RheaSwapToken) => isZecToken(token))
            if (!zec) return
            reviewAfterQuoteRefresh.current = null
            setSwapPageState({ maxSelected: false })
            swap.setAddressType(selection.fundingSource)
            swap.selectTokenOut(zec)
            setShieldDestinationPickerOpen(false)
            return
          }
          const token = nativeConfidentialDestinationTokens.find(
            (item: RheaSwapToken) =>
              item.assetId === selection.assetId || item.assetId === selection.key
          )
          if (!token) return
          reviewAfterQuoteRefresh.current = null
          setSwapPageState({ maxSelected: false })
          swap.selectTokenOut(token)
          setShieldDestinationPickerOpen(false)
          return
        }
        if (picker !== 'source') return
        const selectionId = selection.key
        if (selectionId === SHIELD_SWAP_ZEC_TRANSPARENT_SELECTION_ID)
          selectNativeZecSource('transparent')
        else if (selectionId === SHIELD_SWAP_ZEC_NATIVE_SELECTION_ID) activateShieldNativeZecSwap()
        else if (selectionId === SHIELD_SWAP_ZEC_INTENTS_SELECTION_ID)
          activateShieldNearIntentsZecSwap()
        else {
          setShieldZecSource('intents')
          shieldSourceInitialized.current = true
          const params = new URLSearchParams({
            source: selectionId,
            balanceDomain: 'shield',
            shieldZecSource: 'intents'
          })
          navigate(`/swap?${params}`, { replace: true })
        }
        setShieldZecPickerOpen(false)
      }}
    />
  )
}
