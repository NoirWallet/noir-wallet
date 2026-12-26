import { useEffect } from 'react'
import { swapApprovalContinuationClient } from '@/popup/services/swap-approval-continuation-client'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'

export function useSwapCombinedApproval(onBroadcast: (swapHash: string, swapId: string) => void) {
  const combinedProgress = useSwapPageStore(state => state.combinedProgress)
  const patch = useSwapPageStore(state => state.patch)
  const approvalId = combinedProgress?.approvalId
  const pending =
    combinedProgress?.status === 'approving' || combinedProgress?.status === 'submitting'

  useEffect(() => {
    if (!approvalId || !pending) return
    let active = true
    let timer: number | undefined
    const read = async () => {
      const progress = await swapApprovalContinuationClient.getCombined(approvalId).catch(error => {
        if (active) console.error(error)
        return null
      })
      if (!active) return
      if (progress) patch({ combinedProgress: progress })
      if (!progress || progress.status === 'approving' || progress.status === 'submitting') {
        timer = window.setTimeout(read, 1_000)
      }
    }
    void read()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [approvalId, patch, pending])

  useEffect(() => {
    if (combinedProgress?.status !== 'approval-failed') return
    if (combinedProgress.message) console.error(combinedProgress.message)
  }, [combinedProgress])

  useEffect(() => {
    if (combinedProgress?.status !== 'broadcast') return
    onBroadcast(combinedProgress.swapHash, combinedProgress.swapId)
    patch({ combinedProgress: null, combinedNetworkName: null })
  }, [combinedProgress, onBroadcast, patch])
}
