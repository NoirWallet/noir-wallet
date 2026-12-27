import type { GasStationChain } from './api/endpoints'

export interface GasStationDepositTarget {
  readonly recipient: string
  readonly protocolId: string
}

const implicitNearAccount = /^[0-9a-f]{64}$/

/** Validate the advertised route once when chain configuration is loaded. */
export function parseGasStationDepositTarget(
  chains: readonly GasStationChain[]
): GasStationDepositTarget | null {
  const near = chains.filter(chain => chain.chain === 'near')
  if (near.length !== 1) return null
  const chain = near[0]
  const tokens = chain.tokens.filter(token => token.symbol === 'USDC')
  if (
    chain.chain_family !== 'near' ||
    ![0, 900001].includes(chain.chain_id) ||
    !chain.enabled ||
    !chain.deposit_enabled ||
    !implicitNearAccount.test(chain.deposit_address) ||
    tokens.length !== 1 ||
    tokens[0].chain !== 'near' ||
    tokens[0].decimals !== 6 ||
    !tokens[0].deposit_enabled ||
    !implicitNearAccount.test(tokens[0].contract)
  )
    return null
  return { recipient: chain.deposit_address, protocolId: `nep141:${tokens[0].contract}` }
}
