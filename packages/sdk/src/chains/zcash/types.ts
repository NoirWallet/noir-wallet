export interface ZcashProvider {
  request(args: RequestArguments): Promise<any>
  on(event: string, handler: (...args: any[]) => void): void
  removeListener?(event: string, handler: (...args: any[]) => void): void
  disconnect(): Promise<void>
}

export interface RequestArguments {
  method: string
  params?: any[]
}

export interface ZcashAddress {
  transparent: string
  shielded: string
  bonsai?: string
}

/**
 * When the user does not share their shielded balance with this site, `shieldedHidden` is `true`
 * and `shielded`, `total`, `spendable`, and `available` are absent. Do not read them as zero.
 */
export interface Balance {
  transparent: string
  shielded?: string
  shieldedHidden?: true
  bonsai?: string
  total?: string
  spendable?: string
  available?: string
}

/**
 * A single account authorized through a batch (multi-wallet) connection.
 * `id` is the stable `${walletId}:${accountId}` key returned by the batch APIs;
 * `label` is the human-readable wallet name shown in the wallet UI.
 */
export interface ZcashAccount {
  id: string
  label: string
  walletId: string
  accountId: string
  addresses: ZcashAddress
}

/**
 * Balance for one authorized account. `synced` is `false` for a zero fallback
 * when current balance data is unavailable. `getBalance()` rejects while locked.
 */
export interface ZcashAccountBalance {
  id: string
  walletId: string
  accountId: string
  balance: Balance
  synced: boolean
}

/**
 * Result of `connect()` / `getAccounts()`. Top-level addresses belong to the
 * primary account; `accounts` lists all accounts authorized for read access.
 */
export interface ZcashConnectResult extends ZcashAddress {
  accounts: ZcashAccount[]
}

/**
 * Result of `getBalance()`. Backward compatible: top-level fields are the
 * primary (or requested) account's balance; `accounts` carries the balance of
 * every authorized account, each flagged with `synced`.
 */
export interface ZcashBalanceResult extends Balance {
  accounts: ZcashAccountBalance[]
}

export type FundingSource = 'shielded' | 'transparent' | 'bonsai'

export interface ShieldFundsParams {
  fundingSource: 'transparent' | 'bonsai'
}

export interface SendTransactionParams {
  to: string
  amount: string
  /** Shielded recipients only, without Bonsai funding (max 512 bytes UTF-8). */
  memo?: string
  /**
   * Balance used to fund the transaction. Transparent funding reveals and may link
   * the selected transparent UTXOs. Keystone does not support transparent funding.
   */
  fundingSource?: FundingSource
}

export type FeeTier = 'standard' | 'fast'

export interface MaxTransferParams {
  to: string
  /** Shielded recipients only, without Bonsai funding (max 512 bytes UTF-8). */
  memo?: string
  /** Defaults to standard. Bonsai funding uses a fixed wallet quote and excludes fast. */
  feeTier?: FeeTier
  /**
   * Balance used for the exact Max estimate. Transparent funding reveals and may link
   * the selected transparent UTXOs, and is not supported by Keystone. This must match
   * the source passed to sendTransaction().
   */
  fundingSource?: FundingSource
}

export interface MaxTransferEstimate {
  /** Exact spendable payment for this destination and fee tier, in ZEC. */
  maxAmount: string
  /** Fee of the exact send-max proposal, in ZEC. */
  fee: string
}

export interface TransactionReceipt {
  txid: string
  from: string
  to: string
  amount: string
  type: 'transparent' | 'shielded'
  timestamp: number
}

export type SigningMode = 'derived' | 'current' | 'legacy_index0'

export type MessageSigningMode = SigningMode | 'bonsai'

export interface SignMessageOptions {
  /**
   * Signing mode for message signing.
   * - `'current'` (default): Signs with the main transparent address key.
   * - `'derived'`: Signs with a privacy-preserving derived key (m/44'/133'/2147483647'/0/0),
   *   cryptographically unlinkable to the main address. Recommended for identity binding.
   * - `'legacy_index0'`: Signs with BIP-44 index 0 key via pure JS (for legacy MCA accounts)
   *   (e.g. MCA creation) to prevent on-chain linkage.
   */
  signingMode?: SigningMode
}

export interface SignMessageResult {
  signature: string
  pubkey: string
  address: string
  signingMode: SigningMode
  /** Only present in 'derived' mode — the user's main transparent address. */
  originAddress?: string
}

export interface BonsaiSignMessageResult {
  signingMode: 'bonsai'
  algorithm: 'bonsai'
  signatureEncoding: 'base64'
  network: Network
  address: string
  pubkey: string
  signature: string
}

export type LendingSigningMode = 'derived' | 'legacy' | 'legacy_index0'

export interface LendingMcaStatus {
  mcaId: string | null
  publicKey: string | null
  signingMode: LendingSigningMode
}

export type Network = 'mainnet' | 'testnet'

export interface VerifyMessageParams {
  message: string
  signature: string
  pubkey?: string
  address?: string
  network?: Network
}

export interface VerifyMessageResult {
  valid: boolean
  recoveredPubkey: string
  recoveredAddress: string
  pubkeyMatch?: boolean
  addressMatch?: boolean
  error?: string
}
