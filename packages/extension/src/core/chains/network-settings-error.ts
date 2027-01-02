import type { MessageKey } from '@/i18n/translator'

export type NetworkErrorKey = Extract<MessageKey, `networks.${string}`>

export class NetworkSettingsError extends Error {
  constructor(
    readonly key: NetworkErrorKey,
    message: string,
    readonly field: 'name' | 'currencyName' | 'currencySymbol' | 'rpcUrl' | 'explorerUrl' = 'name'
  ) {
    super(message)
  }
}
