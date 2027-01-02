import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'

import {
  filterEnabledDAppContext,
  isDAppNetworkEnabled,
  listDAppChainAccounts
} from '../../dapp/dapp-chain-account-catalog'
import type { NativeAccountRepository } from './active-native-account'
import type { ActiveNativeTransferContext } from './native-transfer-controller'

export function createNativeDAppAccountAccess<Context extends ActiveNativeTransferContext>(
  chainId: string,
  family: 'near' | 'solana',
  loadActiveContext: (
    repository: NativeAccountRepository,
    chainId: string
  ) => Promise<Context | null>,
  parseAddress: (value: string) => string
) {
  const repository = new IndexedDbStorageV2Repository()
  return {
    loadActiveContext: async () =>
      filterEnabledDAppContext(await loadActiveContext(repository, chainId), family),
    listAccounts: () =>
      listDAppChainAccounts({
        repository,
        chainId,
        family,
        isNetworkEnabled: isDAppNetworkEnabled,
        resolveAddress: ({ chainAccount }) =>
          chainAccount.identity.kind === 'account-identifier'
            ? parseAddress(chainAccount.identity.value)
            : null
      }),
    parseAddress
  }
}
