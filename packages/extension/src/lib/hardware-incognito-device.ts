import type { KeystoneMultiAccountsExport } from '@/core/wallet/hardware-wallet-data'

export const INCOGNITO_DEVICE_ROUTE = '/hardware/incognito'
export const INCOGNITO_DEVICE_PORT = 'hardware-incognito:'

export type IncognitoDeviceRequest =
  | Readonly<{
      kind: 'ledger'
      chain: 'near'
      nonce: string
      chainId: 'near:mainnet' | 'near:testnet'
      publicPath: string
      publicAddress: string
      publicKey: string
      accountIndex: number
    }>
  | Readonly<{ kind: 'keystone' }>

export type IncognitoDeviceView = IncognitoDeviceRequest & { readonly expiresAt: number }

export interface LedgerConfirmedAccount {
  readonly address: string
  readonly publicKey: string
}

export interface NearDeviceProof extends LedgerConfirmedAccount {
  readonly signatures: readonly string[]
}
export type IncognitoDeviceResponse =
  | { kind: 'ledger'; verified: NearDeviceProof }
  | { kind: 'keystone'; accountExport: KeystoneMultiAccountsExport }
