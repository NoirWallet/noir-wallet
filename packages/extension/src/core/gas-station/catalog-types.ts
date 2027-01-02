export interface ChainToken {
  chain: string
  symbol: string
  contract: string
  decimals: number
  deposit_enabled: boolean
  withdraw_enabled: boolean
}

export interface GasStationChain {
  chain: string
  chain_family: string
  chain_id: number
  native_symbol: string
  native_decimals: number
  deposit_address: string
  enabled: boolean
  deposit_enabled: boolean
  gas_enabled: boolean
  withdraw_enabled: boolean
  gas_min_amount: string
  gas_max_amount: string
  withdraw_max_usd: string
  freeze_buffer_rate: string
  service_fee_rate: string
  tokens: ChainToken[]
}

export interface GasStationBalance {
  balance: string
  frozen: string
  available: string
  debt: string
}
