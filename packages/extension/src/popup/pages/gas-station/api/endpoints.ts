import { isGasStationNearProof } from '@/lib/gas-station-near-proof'
import { GasStationClient, type GasStationClientOptions } from './client'

export type ChainFamily = 'evm' | 'solana' | 'near' | 'zec'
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
export interface Binding {
  chain_family: string
  address: string
  bound: boolean
}
export interface Bindings {
  supported_families: string[]
  items: Binding[]
}
export interface BindItem {
  chain_family: ChainFamily
  address: string
  time: number
  signature: string
  public_key?: string
  nonce?: string
  signature_encoding?: 'base64'
}
export interface BindRequest {
  time: number
  base_signature: string
  items: BindItem[]
  signer_family?: ChainFamily
  signer_address?: string
  base_public_key?: string
  base_nonce?: string
}
export interface BindResult {
  bound: Array<{ chain_family: string; address: string }>
}
export interface DepositReportRequest {
  deposit_address: string
}
export interface DepositReport {
  id: number | string
  status: 'REPORTED' | 'CREDITED'
}
export interface GasQuote {
  price: string
  price_time: number
  amount_usd: string
  freeze_buffer_rate: string
  service_fee_rate: string
  estimated_freeze_usd: string
}
export interface CreateGasRequest {
  idempotency_key: string
  chain: string
  recipient: string
  amount: string
  time: number
  signature: string
  signer_family?: ChainFamily
  signer_address?: string
  public_key?: string
  nonce?: string
}
export interface GasRequest {
  id: string
  chain: string
  recipient: string
  amount: string
  status: string
  error: string | null
  freeze_usd: string
  charge_usd: string
  actual_fee: string
  tx_hash: string | null
  created_at: number
  frozen_at: number | null
  settled_at: number | null
}
interface WithdrawalProof {
  idempotency_key: string
  recipient: string
  amount: string
  time: number
  signature: string
  signer_family?: ChainFamily
  signer_address?: string
  public_key?: string
  nonce?: string
}
export interface StablecoinWithdrawalRequest extends WithdrawalProof {
  chain: string
  token: 'USDC' | 'USDT'
  asset_id?: never
}
export interface AssetWithdrawalRequest extends WithdrawalProof {
  asset_id: string
  chain?: never
  token?: never
}
export type CreateWithdrawalRequest = StablecoinWithdrawalRequest | AssetWithdrawalRequest
export interface Withdrawal {
  id: string
  chain: string
  token: string
  recipient: string
  amount: string
  fee_usd: string
  charge_usd: string
  actual_fee: string
  payout_amount: string
  status: string
  error: string | null
  tx_hash: string | null
  created_at: number
  settled_at: number | null
  asset_id?: string | null
  decimals?: number | null
}
export interface Submission {
  id: string
  status: string
}
export interface MergePartyProof {
  family: ChainFamily
  address: string
  signature: string
  signature_encoding?: 'base64'
  public_key?: string
  nonce?: string
}
export interface CreateMergeRequest {
  idempotency_key: string
  time: number
  target: MergePartyProof
  sources: MergePartyProof[]
}
export interface MergeSourceResult {
  chain_family: string
  address: string
  amount_usd: string
}
export interface MergeRecord {
  id: string
  status: string
  error: string | null
  total_usd: string
  sources: MergeSourceResult[]
}
export type HistoryType = 'deposit' | 'gas_request' | 'withdraw' | 'merge_in' | 'merge_out'
export interface HistoryQuery {
  type?: HistoryType
  status?: string
  page_size?: number
  page_number?: number
}
export interface HistoryItem {
  id: number | string
  type: HistoryType
  ref_id: number | string | null
  direction: 'in' | 'out'
  status: string
  chain: string | null
  symbol: string | null
  origin_chain?: string | null
  origin_symbol?: string | null
  asset: string | null
  amount: string
  amount_usd: string
  counterparty: string | null
  tx_hash: string | null
  error: string | null
  created_at: number
  updated_at: number
}
export interface HistoryPage {
  list: HistoryItem[]
  page_size: number
  page_number: number
  has_next_page: boolean
}

const obj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'
const num = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)
const bool = (v: unknown): v is boolean => typeof v === 'boolean'
const decimal = (v: unknown): v is string => str(v) && /^-?\d+(?:\.\d+)?$/.test(v)
const nullable = (v: unknown, check: (value: unknown) => boolean): boolean => v === null || check(v)
const array = (v: unknown, check: (value: unknown) => boolean): boolean =>
  Array.isArray(v) && v.every(check)
const fields = (v: unknown, schema: Record<string, (value: unknown) => boolean>): boolean =>
  obj(v) && Object.entries(schema).every(([field, check]) => check(v[field]))
const token = (v: unknown): v is ChainToken =>
  fields(v, {
    chain: str,
    symbol: str,
    contract: str,
    decimals: num,
    deposit_enabled: bool,
    withdraw_enabled: bool
  })
const chain = (v: unknown): v is GasStationChain =>
  fields(v, {
    chain: str,
    chain_family: str,
    chain_id: value => num(value) && (value as number) >= 0,
    native_symbol: str,
    native_decimals: num,
    deposit_address: str,
    enabled: bool,
    deposit_enabled: bool,
    gas_enabled: bool,
    withdraw_enabled: bool,
    gas_min_amount: decimal,
    gas_max_amount: decimal,
    withdraw_max_usd: decimal,
    freeze_buffer_rate: decimal,
    service_fee_rate: decimal,
    tokens: value => array(value, token)
  })
const chainList = (v: unknown): v is GasStationChain[] => array(v, chain)
const balance = (v: unknown): v is GasStationBalance =>
  fields(v, {
    balance: decimal,
    frozen: decimal,
    available: decimal,
    debt: decimal
  })
const binding = (v: unknown): v is Binding =>
  fields(v, { chain_family: str, address: str, bound: bool })
const bindings = (v: unknown): v is Bindings =>
  fields(v, {
    supported_families: value => array(value, str),
    items: value => array(value, binding)
  })
const boundAddress = (v: unknown): boolean => fields(v, { chain_family: str, address: str })
const bindResult = (v: unknown): v is BindResult =>
  fields(v, { bound: value => array(value, boundAddress) })
const deposit = (v: unknown): v is Omit<DepositReport, 'id'> & { id: string | number } =>
  fields(v, {
    id: value => str(value) || (num(value) && (value as number) >= 0),
    status: value => value === 'REPORTED' || value === 'CREDITED'
  })
const quoteResult = (v: unknown): v is GasQuote =>
  fields(v, {
    price: decimal,
    price_time: num,
    amount_usd: decimal,
    freeze_buffer_rate: decimal,
    service_fee_rate: decimal,
    estimated_freeze_usd: decimal
  })
const submission = (v: unknown): v is { id: string | number; status: string } =>
  fields(v, { id: value => str(value) || (num(value) && (value as number) >= 0), status: str })
const gas = (v: unknown): v is Omit<GasRequest, 'id'> & { id: string | number } =>
  fields(v, {
    id: value => str(value) || (num(value) && (value as number) >= 0),
    chain: str,
    recipient: str,
    amount: decimal,
    status: str,
    error: value => nullable(value, str),
    freeze_usd: decimal,
    charge_usd: decimal,
    actual_fee: decimal,
    tx_hash: value => nullable(value, str),
    created_at: num,
    frozen_at: value => nullable(value, num),
    settled_at: value => nullable(value, num)
  })
const withdrawalResult = (v: unknown): v is Omit<Withdrawal, 'id'> & { id: string | number } =>
  fields(v, {
    id: value => str(value) || (num(value) && (value as number) >= 0),
    chain: str,
    token: str,
    recipient: str,
    amount: decimal,
    fee_usd: decimal,
    charge_usd: decimal,
    actual_fee: decimal,
    payout_amount: decimal,
    status: str,
    error: value => nullable(value, str),
    tx_hash: value => nullable(value, str),
    created_at: num,
    settled_at: value => nullable(value, num)
  }) &&
  obj(v) &&
  (v.asset_id === undefined || nullable(v.asset_id, str)) &&
  (v.decimals === undefined ||
    v.decimals === null ||
    (num(v.decimals) && v.decimals >= 0 && v.decimals <= 255))
const mergeFamily = (v: unknown): v is ChainFamily =>
  v === 'evm' || v === 'solana' || v === 'near' || v === 'zec'
const mergeProof = (v: unknown): v is MergePartyProof =>
  obj(v) &&
  mergeFamily(v.family) &&
  str(v.address) &&
  !!v.address &&
  str(v.signature) &&
  !!v.signature &&
  (v.signature_encoding === undefined || v.signature_encoding === 'base64') &&
  (v.family !== 'near' || (str(v.public_key) && str(v.nonce)))
const mergeSource = (v: unknown): v is MergeSourceResult =>
  fields(v, { chain_family: str, address: str, amount_usd: decimal })
const mergeRecord = (v: unknown): v is Omit<MergeRecord, 'id'> & { id: string | number } =>
  fields(v, {
    id: value => str(value) || (num(value) && (value as number) >= 0),
    status: str,
    error: value => nullable(value, str),
    total_usd: decimal,
    sources: value => array(value, mergeSource)
  })
const historyId = (v: unknown): v is number | string => str(v) || (num(v) && v >= 0)
const item = (v: unknown): v is HistoryItem =>
  fields(v, {
    id: historyId,
    type: value =>
      value === 'deposit' ||
      value === 'gas_request' ||
      value === 'withdraw' ||
      value === 'merge_in' ||
      value === 'merge_out',
    ref_id: value => nullable(value, historyId),
    direction: value => value === 'in' || value === 'out',
    status: str,
    chain: value => nullable(value, str),
    symbol: value => nullable(value, str),
    origin_chain: value => value === undefined || nullable(value, str),
    origin_symbol: value => value === undefined || nullable(value, str),
    asset: value => nullable(value, str),
    amount: decimal,
    amount_usd: decimal,
    counterparty: value => nullable(value, str),
    tx_hash: value => nullable(value, str),
    error: value => nullable(value, str),
    created_at: num,
    updated_at: num
  })
const page = (v: unknown): v is HistoryPage =>
  fields(v, {
    list: value => array(value, item),
    page_size: num,
    page_number: num,
    has_next_page: bool
  })

function required(value: string): string {
  if (!str(value) || !value.trim()) throw new TypeError('Missing Gas Station parameter')
  return value
}
function key(value: string): void {
  if (!str(value) || !value || value.length > 64) throw new TypeError('Invalid idempotency key')
}
function positive(value: string): void {
  if (!str(value) || !/^\d+$/.test(value) || BigInt(value) <= 0n)
    throw new TypeError('Invalid amount')
}
function time(value: number): void {
  if (!num(value) || value < 0) throw new TypeError('Invalid timestamp')
}

function optionalSigner(body: { signer_family?: unknown; signer_address?: unknown }): void {
  const hasFamily = body.signer_family !== undefined
  const hasAddress = body.signer_address !== undefined
  if (hasFamily !== hasAddress) throw new TypeError('Invalid Gas Station signer')
  if (!hasFamily) return
  if (
    !['evm', 'solana', 'near', 'zec'].includes(String(body.signer_family)) ||
    !str(body.signer_address) ||
    !body.signer_address
  ) {
    throw new TypeError('Invalid Gas Station signer')
  }
}

function requireNearProof(publicKey: unknown, nonce: unknown, signature?: unknown): void {
  if (!isGasStationNearProof(publicKey, nonce, signature)) {
    throw new TypeError('Invalid NEAR Gas Station proof')
  }
}

/** Transport only: callers obtain credentials, review amounts and sign externally. */
export class GasStationApi extends GasStationClient {
  constructor(options: GasStationClientOptions = {}) {
    super(options)
  }

  chains(signal?: AbortSignal): Promise<GasStationChain[]> {
    return this.get('/v1/gas-station/chains', chainList, undefined, signal)
  }
  balance(signal?: AbortSignal): Promise<GasStationBalance> {
    return this.get('/v1/gas-station/balance', balance, undefined, signal)
  }
  history(query: HistoryQuery = {}, signal?: AbortSignal): Promise<HistoryPage> {
    for (const [value, max] of [
      [query.page_size, 100],
      [query.page_number, 10000]
    ] as const) {
      if (value !== undefined && (!num(value) || value < 1 || value > max))
        throw new TypeError('Invalid history pagination')
    }
    return this.get('/v1/gas-station/history', page, { ...query }, signal)
  }
  bindings(addresses: string[], signal?: AbortSignal): Promise<Bindings> {
    if (
      !Array.isArray(addresses) ||
      addresses.length > 50 ||
      addresses.some(
        value =>
          !str(value) ||
          !value.trim() ||
          (value.startsWith('zec:') && !/^zec:[0-9a-fA-F]{66}$/.test(value))
      )
    ) {
      throw new TypeError('Invalid binding addresses')
    }
    return this.get('/v1/account/bindings', bindings, { address: addresses }, signal)
  }
  bind(body: BindRequest, signal?: AbortSignal): Promise<BindResult> {
    if (obj(body)) optionalSigner(body)
    if (
      !obj(body) ||
      !Array.isArray(body.items) ||
      body.items.length < 1 ||
      body.items.length > 20 ||
      !str(body.base_signature) ||
      !body.base_signature ||
      !num(body.time) ||
      !body.items.every(
        value =>
          obj(value) &&
          ['evm', 'solana', 'near', 'zec'].includes(String(value.chain_family)) &&
          str(value.address) &&
          !!value.address &&
          str(value.signature) &&
          !!value.signature &&
          num(value.time) &&
          (value.chain_family !== 'near' || (str(value.public_key) && str(value.nonce))) &&
          (value.chain_family !== 'zec' ||
            (/^[0-9a-fA-F]{66}$/.test(String(value.address)) &&
              /^[A-Za-z0-9+/]{86}==$/.test(String(value.signature))))
      )
    ) {
      throw new TypeError('Invalid binding request')
    }
    if (body.signer_family === 'near')
      requireNearProof(body.base_public_key, body.base_nonce, body.base_signature)
    for (const item of body.items) {
      if (obj(item) && item.chain_family === 'near')
        requireNearProof(item.public_key, item.nonce, item.signature)
    }
    return this.post('/v1/account/bindings', body, bindResult, signal)
  }
  reportDeposit(body: DepositReportRequest, signal?: AbortSignal): Promise<DepositReport> {
    if (!obj(body) || Object.keys(body).length !== 1) throw new TypeError('Invalid deposit request')
    const deposit_address = required(body.deposit_address)
    return this.post('/v1/gas-station/deposits', { deposit_address }, deposit, signal)
  }
  quote(chainName: string, amount: string, signal?: AbortSignal): Promise<GasQuote> {
    positive(amount)
    return this.get(
      '/v1/gas-station/quote',
      quoteResult,
      { chain: required(chainName), amount },
      signal
    )
  }
  createGasRequest(body: CreateGasRequest, signal?: AbortSignal): Promise<Submission> {
    if (!obj(body)) throw new TypeError('Invalid gas request')
    key(body.idempotency_key)
    required(body.chain)
    required(body.recipient)
    positive(body.amount)
    required(body.signature)
    time(body.time)
    optionalSigner(body)
    if (body.signer_family === 'near') requireNearProof(body.public_key, body.nonce, body.signature)
    return this.post('/v1/gas-station/gas-requests', body, submission, signal).then(data => ({
      ...data,
      id: String(data.id)
    }))
  }
  gasRequest(id: string, signal?: AbortSignal): Promise<GasRequest> {
    return this.get(
      GasStationClient.path('gas-station', 'gas-requests', required(id)),
      gas,
      undefined,
      signal
    ).then(data => ({ ...data, id: String(data.id) }))
  }
  createWithdrawal(body: CreateWithdrawalRequest, signal?: AbortSignal): Promise<Submission> {
    if (!obj(body)) throw new TypeError('Invalid withdrawal request')
    key(body.idempotency_key)
    required(body.recipient)
    required(body.signature)
    time(body.time)
    optionalSigner(body)
    if (body.signer_family === 'near') requireNearProof(body.public_key, body.nonce, body.signature)
    if (
      !str(body.amount) ||
      !/^\d+(?:\.\d{1,6})?$/.test(body.amount) ||
      !/[1-9]/.test(body.amount)
    ) {
      throw new TypeError('Invalid withdrawal amount')
    }
    const assetId = 'asset_id' in body ? body.asset_id : undefined
    if (assetId !== undefined) {
      if (body.chain !== undefined || body.token !== undefined)
        throw new TypeError('Invalid withdrawal request')
      required(assetId)
      if (assetId.length > 512 || /[\s,]/.test(assetId) || /[\s,]/.test(body.recipient))
        throw new TypeError('Invalid withdrawal request')
      if (body.recipient.length > 128) throw new TypeError('Invalid withdrawal recipient')
    } else {
      if (typeof body.chain !== 'string' || (body.token !== 'USDC' && body.token !== 'USDT'))
        throw new TypeError('Invalid token')
      required(body.chain)
    }
    return this.post('/v1/gas-station/withdrawals', body, submission, signal).then(data => ({
      ...data,
      id: String(data.id)
    }))
  }
  withdrawal(id: string, signal?: AbortSignal): Promise<Withdrawal> {
    return this.get(
      GasStationClient.path('gas-station', 'withdrawals', required(id)),
      withdrawalResult,
      undefined,
      signal
    ).then(data => ({ ...data, id: String(data.id) }))
  }
  createMerge(body: CreateMergeRequest, signal?: AbortSignal): Promise<Submission> {
    if (!obj(body)) throw new TypeError('Invalid merge request')
    key(body.idempotency_key)
    time(body.time)
    if (
      !mergeProof(body.target) ||
      !Array.isArray(body.sources) ||
      body.sources.length < 1 ||
      body.sources.length > 10 ||
      !body.sources.every(mergeProof)
    ) {
      throw new TypeError('Invalid merge request')
    }
    if (body.target.family === 'near')
      requireNearProof(body.target.public_key, body.target.nonce, body.target.signature)
    for (const source of body.sources) {
      if (source.family === 'near')
        requireNearProof(source.public_key, source.nonce, source.signature)
    }
    return this.post('/v1/gas-station/merges', body, submission, signal).then(data => ({
      ...data,
      id: String(data.id)
    }))
  }
  merge(id: string, signal?: AbortSignal): Promise<MergeRecord> {
    return this.get(
      GasStationClient.path('gas-station', 'merges', required(id)),
      mergeRecord,
      undefined,
      signal
    ).then(data => ({ ...data, id: String(data.id) }))
  }
}
