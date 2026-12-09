import { useEffect, useRef } from 'react'
import { useSwapSession } from './hooks/use-swap-session'
import { useSwapQuote } from './hooks/use-swap-quote'
import { useSwapPageActions } from './hooks/use-swap-page-actions'
import type { CrossChainSendOptions } from './types'
import { ACTIONS_EXCLUSIVE_KEYS, QUOTE_EXCLUSIVE_KEYS } from './utils/swap-page-keys'
import { pickSwapFields, publishSwapPageFields, resetSwapPageStore } from './swap-page-store'
import { SwapPageShell } from './views/swap-page-shell'

export function Swap() {
  return <SwapWorkflow />
}

export function CrossChainSendAdapter(options: CrossChainSendOptions) {
  return <SwapWorkflow crossChainSend={options} />
}

function SwapWorkflow({ crossChainSend }: { crossChainSend?: CrossChainSendOptions }) {
  return <SwapPage crossChainSend={crossChainSend} />
}

function SwapPage({ crossChainSend }: { crossChainSend?: CrossChainSendOptions }) {
  const storeReady = useRef(false)
  if (!storeReady.current) {
    resetSwapPageStore()
    storeReady.current = true
  }
  useEffect(() => () => resetSwapPageStore(), [])

  publishSwapPageFields({ crossChainSend: crossChainSend ?? null }, ['crossChainSend'])
  const session = useSwapSession()
  const quote = useSwapQuote(pickSwapFields(session, QUOTE_EXCLUSIVE_KEYS))
  const actions = useSwapPageActions(pickSwapFields(session, ACTIONS_EXCLUSIVE_KEYS))

  return <SwapPageShell actions={actions} quote={quote} session={session} />
}
