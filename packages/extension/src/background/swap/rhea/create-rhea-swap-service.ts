import type { Network } from '@/types'
import { resolvePrivateWithdrawViewer } from '../swap-runtime'
import { createBackgroundRheaSwapService } from './rhea-swap'
import type { RheaSwapService } from './rhea-swap-service'

export function createRheaSwapService(network: Network): RheaSwapService | null {
  return network === 'mainnet'
    ? createBackgroundRheaSwapService(resolvePrivateWithdrawViewer)
    : null
}
