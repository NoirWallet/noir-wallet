import type { Caip25CreateSessionRequest, NoirWalletProvider } from '@noir-wallet/sdk'
import { getEvmNetworkExample, getEvmNetworkExamples } from './evm-network-catalog'

export function sessionResultSummary(method: string, response: unknown): string {
  if (Array.isArray(response)) {
    const noun = method === 'getTokenList' ? 'token' : 'account'
    return `${response.length} ${noun}${response.length === 1 ? '' : 's'}`
  }
  if (method === 'eth_chainId' && typeof response === 'string' && /^0x[0-9a-f]+$/i.test(response)) {
    return `Chain ID: ${BigInt(response)} (${response})`
  }
  if (method === 'getSession') return response ? 'Session permissions' : 'No active session'
  return 'Query complete'
}

export function sessionReadLabel(scope: string, method: string): string {
  const [family, id] = scope.split(':')
  if (family === 'eip155') {
    const network = getEvmNetworkExample(`0x${Number(id).toString(16)}`)?.label ?? `EVM ${id}`
    return `${network} · ${method === 'eth_chainId' ? 'Chain ID' : 'Accounts'}`
  }
  if (method === 'zcash_getAccounts') return 'Zcash · Accounts'
  if (family === 'bip122') return 'Bitcoin · Accounts'
  if (family === 'solana') return 'Solana · Accounts'
  if (family === 'near') return 'NEAR · Accounts'
  return `${scope} · Accounts`
}

export function buildExampleMultichainSessionRequest(
  wallet: NoirWalletProvider,
  networkMode: 'mainnet' | 'testnet',
  evmChainIdHex: string
): Caip25CreateSessionRequest {
  const zcashChainId =
    networkMode === 'mainnet'
      ? 'bip122:00040fe8ec8471911baa1db1266ea15d'
      : 'bip122:05a60a92d99d85997cce3b87616c089f'
  const bitcoinChainId =
    networkMode === 'mainnet'
      ? 'bip122:000000000019d6689c085ae165831e93'
      : 'bip122:000000000933ea01ad0ee984209779ba'
  const solanaChainId =
    networkMode === 'mainnet'
      ? 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
      : 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'
  const nearChainId = networkMode === 'mainnet' ? 'near:mainnet' : 'near:testnet'
  const evmChainIds = new Set(
    [
      evmChainIdHex,
      ...getEvmNetworkExamples(networkMode).map(network => network.request.chainId)
    ].map(chainId => `eip155:${Number.parseInt(chainId, 16)}`)
  )

  return {
    scopes: {
      [zcashChainId]: {
        methods: [
          'zcash_getAccounts',
          'zcash_getAddresses',
          'zcash_getBalance',
          'zcash_sendTransaction',
          'zcash_signMessage'
        ],
        notifications: ['wallet_sessionChanged', 'accountsChanged']
      },
      ...(wallet.ethereum
        ? Object.fromEntries(
            [...evmChainIds].map(chainId => [
              chainId,
              {
                methods: [
                  'eth_chainId',
                  'eth_accounts',
                  'eth_getBalance',
                  'eth_sendTransaction',
                  'personal_sign',
                  'eth_signTypedData_v4'
                ],
                notifications: ['wallet_sessionChanged', 'accountsChanged', 'chainChanged']
              }
            ])
          )
        : {}),
      ...(wallet.bitcoin
        ? {
            [bitcoinChainId]: {
              methods: ['getAccounts', 'getBalance', 'sendBitcoin', 'signMessage', 'signPsbt'],
              notifications: ['wallet_sessionChanged', 'accountsChanged', 'networkChanged']
            }
          }
        : {}),
      ...(wallet.solana
        ? {
            [solanaChainId]: {
              methods: [
                'getAccounts',
                'signTransaction',
                'signAllTransactions',
                'signAndSendTransaction',
                'signMessage'
              ],
              notifications: ['wallet_sessionChanged', 'accountsChanged']
            }
          }
        : {}),
      ...(wallet.near
        ? {
            [nearChainId]: {
              methods: [
                'getAccounts',
                'getNetwork',
                'signTransaction',
                'requestSignTransactions',
                'signAndSendTransaction',
                'signMessage'
              ],
              notifications: ['wallet_sessionChanged', 'accountsChanged']
            }
          }
        : {})
    },
    properties: { application: 'Noir Wallet SDK Example V2' }
  }
}
