import { evmPathFields } from '@/core/chains/evm/derivation-path'

export const HARDWARE_INCOGNITO_SCHEME = 'hardware-incognito-v2'
export type HardwareIncognitoScheme = 'hardware-incognito-v1' | typeof HARDWARE_INCOGNITO_SCHEME
const ACCOUNT_OFFSET = 1_000_000

function publicFields(path: string) {
  const fields = evmPathFields(path)
  if (!fields) throw new Error('Invalid EVM derivation path')
  return fields
}

export function assertDiscoverableEvmPath(path: string): void {
  const { account } = publicFields(path)
  if (account >= ACCOUNT_OFFSET && account < 2 * ACCOUNT_OFFSET) {
    throw new Error('This EVM account index is reserved for Incognito')
  }
}

export function hardwareIncognitoPath(
  publicPath: string,
  scheme: HardwareIncognitoScheme = HARDWARE_INCOGNITO_SCHEME
): string {
  const { account, addressIndex, legacy } = publicFields(publicPath)
  if (scheme === 'hardware-incognito-v1') {
    return `m/44'/60'/${account}'/${legacy ? 2 : 1}/${addressIndex}`
  }
  if (account >= ACCOUNT_OFFSET) throw new Error('EVM account exceeds the Incognito index range')
  return `m/44'/60'/${account + ACCOUNT_OFFSET}'/${legacy ? '' : '0/'}${addressIndex}`
}

export function isIncognitoLegacyPath(path: string): boolean {
  const fields = evmPathFields(path)
  return !!fields?.legacy && fields.account >= ACCOUNT_OFFSET && fields.account < 2 * ACCOUNT_OFFSET
}
