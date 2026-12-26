import { useCallback } from 'react'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import { getSwapPageActions } from '@/popup/pages/swap/swap-page-actions'

export function useSwapTokenPickers() {
  const picker = useSwapPageStore(state => state.picker)
  const pickerKind = useSwapPageStore(state => state.pickerKind)
  const patch = useSwapPageStore(state => state.patch)
  const close = useCallback(() => patch({ picker: null }), [patch])
  const selectCatalog = useCallback(
    (token: Parameters<ReturnType<typeof getSwapPageActions>['applyCatalogToken']>[1]) => {
      const side = useSwapPageStore.getState().picker
      if (side) getSwapPageActions().applyCatalogToken(side, token)
    },
    []
  )
  const selectShield = useCallback((key: string) => {
    const side = useSwapPageStore.getState().picker
    if (side) getSwapPageActions().applyShieldPickerKey(side, key)
  }, [])
  return { picker, pickerKind, close, selectCatalog, selectShield }
}
