import { isNoirPublicConfidentialTransferReferral } from '@/config/intents'
import { parseZcashAddress } from '@/core/address-book/address-book'
import type {
  PrivateQuotePurpose,
  RheaSwapChainRef
} from '@/core/transactions/rhea-swap/rhea-swap-model'
import {
  parseOneClickDepositMemo,
  parseOneClickViewer,
  type OneClickOrder,
  type OneClickViewer
} from '@/core/transactions/domain/one-click-order'

export const ONE_CLICK_CONFIDENTIAL_BRIDGE = 'noir-1click-confidential'

export function isOneClickConfidentialRoute(
  confidentiality: 'basic' | undefined,
  referral: string | undefined,
  bridge: unknown
): boolean {
  if (confidentiality !== 'basic') return false
  if (isNoirPublicConfidentialTransferReferral(referral)) return true
  return (
    typeof bridge === 'object' &&
    bridge !== null &&
    !Array.isArray(bridge) &&
    'provider' in bridge &&
    bridge.provider === ONE_CLICK_CONFIDENTIAL_BRIDGE
  )
}

export function readPublicConfidentialDepositDetails(
  deposit?: Record<string, unknown>
): Pick<OneClickOrder, 'depositMemo' | 'viewer'> {
  return {
    ...(deposit?.depositMemo == null
      ? {}
      : { depositMemo: parseOneClickDepositMemo(deposit.depositMemo) }),
    ...(deposit?.viewer === undefined ? {} : { viewer: parseOneClickViewer(deposit.viewer) })
  }
}

export function publicConfidentialRefundViewer(
  fromChain: RheaSwapChainRef,
  walletAddress: string,
  purpose?: PrivateQuotePurpose
): OneClickViewer | undefined {
  if (fromChain === 'zcash') {
    return parseZcashAddress(walletAddress, 'mainnet').scheme === 'zcash-transparent-p2pkh'
      ? { chainFamily: 'zcash', walletAddress, signingMode: 'transparent' }
      : undefined
  }
  if (fromChain === 'near') {
    return { chainFamily: 'near', walletAddress }
  }
  if (/^0x[0-9a-f]{40}$/i.test(walletAddress)) {
    const privateRefund =
      purpose === 'private-transfer' ||
      purpose === 'private-cross-chain-send' ||
      purpose === 'private-cross-chain-withdraw' ||
      purpose === 'private-dapp-transfer'
    return {
      chainFamily: 'evm',
      walletAddress: walletAddress.toLowerCase(),
      signingMode: privateRefund ? 'private' : 'public'
    }
  }
}
