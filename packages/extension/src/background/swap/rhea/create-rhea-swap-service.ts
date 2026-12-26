import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { resolvePrivateWithdrawViewer } from '../swap-runtime'
import { createBackgroundRheaSwapService } from './rhea-swap'
import type { RheaSwapService } from './rhea-swap-service'

export function createRheaSwapService(): RheaSwapService | null {
  return DEFAULT_NETWORK === 'mainnet'
    ? createBackgroundRheaSwapService(resolvePrivateWithdrawViewer)
    : null
}
