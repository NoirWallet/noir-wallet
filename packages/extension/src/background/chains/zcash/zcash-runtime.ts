import { getZcashChainId } from '@/core/chains/registry'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { dappHandler } from '../../dapp/dapp-handler'
import { dispatchDAppChainRequest } from '../../dapp/dapp-network'
import { createDAppSessionScope, ZCASH_SESSION_METHODS } from '../../dapp/dapp-session-capabilities'
import type { FamilyRuntime } from '../runtime-bindings'
import { ZCASH_TRANSACTION_MONITOR_ALARM, zcashTxMonitor } from './zcash-tx-monitor'

export const zcashRuntime: FamilyRuntime = {
  enabled: true,
  monitor: {
    phase: 'startup',
    alarm: ZCASH_TRANSACTION_MONITOR_ALARM,
    current: () => zcashTxMonitor,
    onError: console.warn
  },
  mount: () => () => [
    createDAppSessionScope(
      {
        family: 'zcash',
        chainId: getZcashChainId(DEFAULT_NETWORK),
        chainName: DEFAULT_NETWORK === 'mainnet' ? 'Zcash' : 'Zcash Testnet',
        iconChain: 'zec',
        methods: ZCASH_SESSION_METHODS,
        invoke: dispatchDAppChainRequest.bind(null, 'zcash')
      },
      dappHandler,
      { revalidateAllSelections: true }
    )
  ]
}
