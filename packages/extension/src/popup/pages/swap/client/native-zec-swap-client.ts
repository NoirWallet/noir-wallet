import { readRuntimeResult } from '@/background/runtime/response'
import { request as sendRuntimeRequest } from '@/lib/runtime-request'
import type {
  NativeZecNearIntentsSwapReview,
  PrepareNativeZecNearIntentsSwapInput
} from '@/services/clients/near-intents/native-zec-swap'
import type { SwapStatus } from '@/services/clients/near-intents/types'

async function readSwap<T>(message: object): Promise<T> {
  return readRuntimeResult(await sendRuntimeRequest(message), 'Intents Swap is unavailable') as T
}

export function prepareNativeZecNearIntentsSwap(
  input: PrepareNativeZecNearIntentsSwapInput
): Promise<NativeZecNearIntentsSwapReview> {
  return readSwap({ type: 'shield/native-zec', action: 'prepare', request: input })
}

export function getNativeZecNearIntentsSwap(
  quoteId: string
): Promise<NativeZecNearIntentsSwapReview> {
  return readSwap({ type: 'shield/native-zec', action: 'get', quoteId })
}

export function getNativeZecNearIntentsSwapStatus(quoteId: string): Promise<SwapStatus | null> {
  return readSwap({ type: 'shield/native-zec', action: 'status', quoteId })
}

export function cancelNativeZecNearIntentsSwap(quoteId: string): Promise<boolean> {
  return readSwap({ type: 'shield/native-zec', action: 'cancel', quoteId })
}

export type { NativeZecNearIntentsSwapReview, PrepareNativeZecNearIntentsSwapInput }
