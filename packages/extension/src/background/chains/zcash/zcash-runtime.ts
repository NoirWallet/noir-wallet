import { dappHandler } from '../../dapp/dapp-handler'
import type { FamilyRuntime } from '../runtime-bindings'
import { ZCASH_TRANSACTION_MONITOR_ALARM, zcashTxMonitor } from './zcash-tx-monitor'

export const zcashRuntime: FamilyRuntime<'zcash'> = {
  enabled: true,
  monitor: {
    phase: 'startup',
    alarm: ZCASH_TRANSACTION_MONITOR_ALARM,
    current: () => zcashTxMonitor,
    onError: console.warn
  },
  mount: () => () => ({ zcash: dappHandler })
}
