import type {
  ZcashProvider,
  ZcashAddress,
  ZcashAccount,
  ZcashAccountBalance,
  ZcashConnectResult,
  ZcashBalanceResult,
  Balance,
  ShieldFundsParams,
  SendTransactionParams,
  MaxTransferParams,
  MaxTransferEstimate,
  SignMessageOptions,
  SignMessageResult,
  BonsaiSignMessageResult,
  MessageSigningMode,
  SigningMode,
  LendingMcaStatus,
  Network
} from './types'

function normalizeAddresses({ transparent, shielded, bonsai }: ZcashAddress): ZcashAddress {
  const addresses: ZcashAddress = { transparent, shielded }
  if (typeof bonsai === 'string' && bonsai.trim()) addresses.bonsai = bonsai
  return addresses
}

function assertBonsaiTransfer({ to, fundingSource, memo, feeTier }: MaxTransferParams) {
  const fromBonsai = fundingSource === 'bonsai'
  if (memo && (fromBonsai || /^tu(?:test)?1/i.test(to.trim()))) {
    throw new Error('Bonsai transfers do not support memos')
  }
  if (fromBonsai && feeTier === 'fast') {
    throw new Error('Bonsai funding uses a fixed wallet quote')
  }
  if (fromBonsai && /^tex(?:test)?1/i.test(to.trim())) {
    throw new Error('TEX recipients require transparent funding')
  }
}

function assertTransparentMode(mode: unknown): asserts mode is SigningMode {
  if (mode !== 'current' && mode !== 'derived' && mode !== 'legacy_index0') {
    throw new Error('Unsupported transparent signing mode')
  }
}

function parseBonsaiSignature(response: unknown): BonsaiSignMessageResult {
  if (!response || typeof response !== 'object' || 'originAddress' in response) {
    throw new Error('Invalid Bonsai signing response')
  }
  const { signingMode, algorithm, signatureEncoding, network, address, pubkey, signature } =
    response as Partial<BonsaiSignMessageResult>
  if (
    signingMode !== 'bonsai' ||
    algorithm !== 'bonsai' ||
    signatureEncoding !== 'base64' ||
    (network !== 'mainnet' && network !== 'testnet') ||
    typeof address !== 'string' ||
    !address.startsWith(network === 'mainnet' ? 'tu1' : 'tutest1') ||
    !/^tu(?:test)?1[023456789acdefghjklmnpqrstuvwxyz]{88}$/.test(address) ||
    typeof pubkey !== 'string' ||
    !/^[0-9a-fA-F]{80}$/.test(pubkey) ||
    typeof signature !== 'string' ||
    !/^[A-Za-z0-9+/]{10416}$/.test(signature)
  ) {
    throw new Error('Invalid Bonsai signing response')
  }
  return { signingMode, algorithm, signatureEncoding, network, address, pubkey, signature }
}

/** High-level Zcash SDK client built on top of the injected request provider. */
export class ZcashClient {
  private provider: ZcashProvider

  constructor(provider: ZcashProvider) {
    this.provider = provider
  }

  /**
   * Wrap single-account responses from older extensions in an `accounts` array.
   */
  private normalizeConnect(
    res: (ZcashAddress & { accounts?: ZcashAccount[] }) | null
  ): ZcashConnectResult | null {
    if (!res) return null
    const primary = normalizeAddresses(res)
    if (Array.isArray(res.accounts)) {
      return {
        ...primary,
        accounts: res.accounts.map(({ id, label, walletId, accountId, addresses }) => ({
          id,
          label,
          walletId,
          accountId,
          addresses: normalizeAddresses(addresses)
        }))
      }
    }
    return {
      ...primary,
      accounts: [
        {
          id: 'current',
          label: 'Current Account',
          walletId: '',
          accountId: '',
          addresses: primary
        }
      ]
    }
  }

  /** Same forward-compat normalization as {@link normalizeConnect} for balances. */
  private normalizeBalance(res: Balance): ZcashBalanceResult {
    const r = res as Balance & { accounts?: ZcashAccountBalance[] }
    if (Array.isArray(r.accounts)) return r as ZcashBalanceResult
    return {
      ...r,
      accounts: [{ id: 'current', walletId: '', accountId: '', balance: r, synced: true }]
    }
  }

  /**
   * Request wallet connection. Shows an approval screen where the user can
   * authorize one or several independent wallets (MetaMask-style: the current
   * account is selected by default, more can be added). Top-level addresses
   * belong to the primary account; `accounts` lists every
   * authorized wallet's addresses.
   */
  async connect(): Promise<ZcashConnectResult> {
    const res = await this.provider.request({ method: 'zcash_requestAccounts' })
    return this.normalizeConnect(res) as ZcashConnectResult
  }

  /** Silently query the connected accounts (no popup). `null` when not connected. */
  async getAccounts(): Promise<ZcashConnectResult | null> {
    const res = await this.provider.request({ method: 'zcash_getAccounts' })
    return this.normalizeConnect(res)
  }

  /**
   * Get wallet balance. With no argument returns the primary account's balance;
   * pass an account `id` (the `${walletId}:${accountId}` key from `accounts`) to
   * read a specific authorized account. The `accounts` field always carries the
   * balance of every authorized account.
   */
  async getBalance(accountId?: string): Promise<ZcashBalanceResult> {
    const res = await this.provider.request({
      method: 'zcash_getBalance',
      params: accountId ? [{ accountId }] : []
    })
    return this.normalizeBalance(res)
  }

  /** Get the exact send-max amount and fee for a destination and fee tier. */
  async getMaxTransfer(params: MaxTransferParams): Promise<MaxTransferEstimate> {
    assertBonsaiTransfer(params)
    return this.provider.request({
      method: 'zcash_getMaxTransfer',
      params: [params]
    })
  }

  /** Get the primary account's addresses, including its default Bonsai address when available. */
  async getAddresses(): Promise<ZcashAddress> {
    return normalizeAddresses(await this.provider.request({ method: 'zcash_getAddresses' }))
  }

  async exportViewingKey(): Promise<string> {
    return this.provider.request({ method: 'zcash_exportViewingKey' })
  }

  async getPublicKey(options?: SignMessageOptions): Promise<{
    pubkey: string
    address: string
    signingMode: SigningMode
    originAddress?: string
  } | null> {
    const signingMode = options?.signingMode ?? 'current'
    assertTransparentMode(signingMode)
    return this.provider.request({
      method: 'zcash_getPublicKey',
      params: [{ signingMode }]
    })
  }

  async sendTransaction(params: SendTransactionParams): Promise<string> {
    assertBonsaiTransfer(params)
    return this.provider.request({
      method: 'zcash_sendTransaction',
      params: [params]
    })
  }

  signMessage<Mode extends MessageSigningMode>(
    message: string,
    options: { signingMode: Mode }
  ): Promise<Mode extends 'bonsai' ? BonsaiSignMessageResult : SignMessageResult>
  signMessage(message: string, options?: SignMessageOptions): Promise<SignMessageResult>
  async signMessage(
    message: string,
    options?: { signingMode?: MessageSigningMode }
  ): Promise<SignMessageResult | BonsaiSignMessageResult> {
    const signingMode = options?.signingMode ?? 'current'
    if (signingMode === 'bonsai') {
      const response = await this.provider.request({
        method: 'zcash_signBonsaiMessage',
        params: [message]
      })
      return parseBonsaiSignature(response)
    }
    assertTransparentMode(signingMode)
    return this.provider.request({
      method: 'zcash_signMessage',
      params: [message, { signingMode }]
    })
  }

  /** Shield all eligible funds to the active account's own shielded address. */
  async shieldFunds(params: ShieldFundsParams = { fundingSource: 'transparent' }): Promise<string> {
    if (
      !params ||
      typeof params !== 'object' ||
      Object.keys(params).some(key => key !== 'fundingSource')
    ) {
      throw new Error('shieldFunds accepts only a fundingSource')
    }
    switch (params.fundingSource) {
      case 'bonsai':
        return this.provider.request({ method: 'zcash_shieldBonsaiFunds' })
      case 'transparent':
        return this.provider.request({ method: 'zcash_shieldFunds' })
      default:
        throw new Error('Unsupported shielding source')
    }
  }

  /** @deprecated Global network mode is controlled in Noir Wallet settings. */
  async switchNetwork(_network: Network): Promise<never> {
    throw new Error(
      'switchNetwork() is deprecated. Change global network mode in Noir Wallet settings; the extension will restart before using the selected mode.'
    )
  }

  async checkLendingMcaAccount(): Promise<LendingMcaStatus | null> {
    return this.provider.request({ method: 'zcash_checkLendingMcaAccount' })
  }

  async disconnect(): Promise<void> {
    await this.provider.request({ method: 'zcash_disconnect' })
  }

  on(event: string, handler: (...args: any[]) => void): void {
    this.provider.on(event, handler)
  }

  removeListener(event: string, handler: (...args: any[]) => void): void {
    this.provider.removeListener?.(event, handler)
  }
}

/** @deprecated Use {@link ZcashClient}. */
export type ZcashAPI = ZcashClient

/** @deprecated Use {@link ZcashClient}. */
export const ZcashAPI = ZcashClient
