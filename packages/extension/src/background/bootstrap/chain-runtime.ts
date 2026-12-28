import { ADAPTER_FAMILIES, type AdapterFamily } from '@/config/multichain-feature-flags'
import type { ChainMonitorPhase, ChainMountBoundary } from '@/core/chains/contracts/lifecycle'
import { defineChainCapabilities } from '@/core/chains/registry/operations'
import { bitcoinRuntime } from '../chains/bitcoin/bitcoin-runtime'
import { evmRuntime } from '../chains/evm/evm-runtime'
import { nearRuntime } from '../chains/near/near-runtime'
import type { FamilyRuntime, RuntimeContext, SessionBindings } from '../chains/runtime-bindings'
import { solanaRuntime } from '../chains/solana/solana-runtime'
import { zcashRuntime } from '../chains/zcash/zcash-runtime'

type RegisteredRuntimes = {
  readonly [Family in AdapterFamily]: FamilyRuntime<Family> & { readonly family: Family }
}

export const chainRuntimes: RegisteredRuntimes = defineChainCapabilities('runtime', {
  zcash: zcashRuntime,
  evm: evmRuntime,
  bitcoin: bitcoinRuntime,
  solana: solanaRuntime,
  near: nearRuntime
})

export const registeredRuntimes = Object.freeze(
  ADAPTER_FAMILIES.map(family => chainRuntimes[family])
)

export function initializeChainMonitors(phase: ChainMonitorPhase) {
  return registeredRuntimes.flatMap(({ monitor }) => {
    const current = monitor.phase === phase ? monitor.current() : null
    return current ? [current.init()] : []
  })
}

function configureChainMonitors(phase: ChainMonitorPhase, context: RuntimeContext) {
  for (const { monitor } of registeredRuntimes) {
    if (monitor.phase === phase) monitor.configure?.(context)
  }
}

export async function reloadChainRuntimes(context: RuntimeContext, cancel: boolean) {
  if (cancel) {
    for (const runtime of registeredRuntimes) {
      if (!runtime.reload) await runtime.controller?.()?.cancelAllAwaitingApprovals()
    }
  }
  for (const runtime of registeredRuntimes) {
    if (runtime.reload) await runtime.reload(context, cancel)
  }
  configureChainMonitors('reload', context)
}

export function mountChainRuntimes(
  context: RuntimeContext,
  hooks: { shield: () => void; swap: () => void; tasks: () => void }
): SessionBindings {
  const session: Partial<SessionBindings> = {}
  const bindings: (() => Partial<SessionBindings>)[] = []
  const taskBindings: (() => Partial<SessionBindings>)[] = []
  function mount(boundary: ChainMountBoundary) {
    for (const runtime of registeredRuntimes) {
      if ((runtime.mountBefore ?? 'shield') !== boundary) continue
      const queue = runtime.bindAfterTasks ? taskBindings : bindings
      queue.push(runtime.mount(context))
    }
  }

  mount('shield')
  hooks.shield()
  mount('swap')
  hooks.swap()
  configureChainMonitors('startup', context)
  mount('session')
  for (const bind of bindings) Object.assign(session, bind())
  hooks.tasks()
  for (const bind of taskBindings) Object.assign(session, bind())
  if (registeredRuntimes.some(({ family }) => session[family] === undefined)) {
    throw new Error('Incomplete chain session registration')
  }
  return session as SessionBindings
}
