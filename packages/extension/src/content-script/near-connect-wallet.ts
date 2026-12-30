import { NOIR_WALLET_PROVIDER_ICON, NOIR_WALLET_PROVIDER_NAME } from './provider-brand'

interface NearConnectAccount {
  readonly accountId: string
  readonly publicKey?: string
}

interface NearConnectSignedMessage {
  readonly accountId: string
  readonly publicKey: string
  readonly signature: string
  readonly state?: string
}

interface RegisterNearConnectWalletOptions {
  readonly network: 'mainnet' | 'testnet'
  readonly version: string
  readonly connect: () => Promise<NearConnectAccount>
  readonly disconnect: () => Promise<void>
  readonly getAccounts: () => Promise<readonly string[]>
  readonly signMessage: (input: {
    readonly message: string
    readonly recipient: string
    readonly nonce: Uint8Array
    readonly signerId?: string
  }) => Promise<NearConnectSignedMessage>
  readonly signAndSendTransaction: (
    input: Readonly<Record<string, unknown>>
  ) => Promise<Readonly<Record<string, unknown>>>
  readonly signAndSendTransactions: (
    input: Readonly<Record<string, unknown>>
  ) => Promise<readonly Readonly<Record<string, unknown>>[]>
  readonly signDelegateActions: (
    input: Readonly<Record<string, unknown>>
  ) => Promise<Readonly<{ signedDelegateActions: readonly string[] }>>
  readonly supportsDelegateActions: () => boolean
  readonly subscribeAccountsChanged: (listener: (accounts: unknown) => void) => void
}

type NearConnectEventName = 'accountsChanged' | 'signedOut'
type NearConnectEventListener = (data: unknown) => void

const NEAR_CONNECT_EVENT_NAMES = new Set<string>(['accountsChanged', 'signedOut'])

interface NearConnectNetworkInput {
  readonly network?: 'mainnet' | 'testnet'
}

interface NearConnectSignInInput extends NearConnectNetworkInput {
  readonly addFunctionCallKey?: unknown
}

interface NearConnectMessageInput extends NearConnectNetworkInput {
  readonly message: string
  readonly recipient: string
  readonly nonce: Uint8Array
  readonly signerId?: string
}

function normalizeNearConnectValue(value: unknown, depth = 0): unknown {
  if (depth > 20) throw new TypeError('NEAR transaction parameters are too deeply nested.')
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Uint8Array) return Object.freeze(Array.from(value))
  if (Array.isArray(value)) {
    return Object.freeze(value.map(item => normalizeNearConnectValue(item, depth + 1)))
  }
  if (value && typeof value === 'object') {
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          normalizeNearConnectValue(item, depth + 1)
        ])
      )
    )
  }
  return value
}

function normalizeNearConnectRequest(
  value: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normalizeNearConnectValue(item, 1)])
    )
  )
}

function assertNetwork(
  requested: 'mainnet' | 'testnet' | undefined,
  active: 'mainnet' | 'testnet'
): void {
  if (requested !== undefined && requested !== active) {
    throw new Error(`Noir Wallet is currently using NEAR ${active}.`)
  }
}

function readNearConnectAccounts(value: unknown): readonly NearConnectAccount[] | null {
  if (!Array.isArray(value)) return null
  return Object.freeze(
    value.flatMap(item => (typeof item === 'string' ? [Object.freeze({ accountId: item })] : []))
  )
}

function createNearConnectWallet(options: RegisterNearConnectWalletOptions) {
  const listeners = new Map<NearConnectEventName, Set<NearConnectEventListener>>()
  const emit = (event: NearConnectEventName, data: unknown) => {
    const handlers = listeners.get(event)
    if (!handlers) return
    for (const handler of [...handlers]) {
      try {
        handler(data)
      } catch (error) {
        console.error('[Noir Wallet Provider - near] event handler failed:', error)
      }
    }
  }
  options.subscribeAccountsChanged(value => {
    const accounts = readNearConnectAccounts(value)
    if (!accounts) return
    emit('accountsChanged', Object.freeze({ accounts }))
    if (accounts.length === 0) emit('signedOut', null)
  })

  const signIn = async (input: NearConnectSignInInput = {}) => {
    assertNetwork(input.network, options.network)
    if (input.addFunctionCallKey !== undefined) {
      throw new Error('Noir Wallet does not add a function-call key during NEAR connection.')
    }
    return Object.freeze([Object.freeze(await options.connect())])
  }

  const wallet = Object.freeze({
    manifest: Object.freeze({
      id: 'noir-wallet',
      platform: Object.freeze(['chrome']),
      name: NOIR_WALLET_PROVIDER_NAME,
      icon: NOIR_WALLET_PROVIDER_ICON,
      description: 'Privacy-first multichain wallet with native NEAR account support.',
      website: 'https://zknoir.com',
      version: options.version,
      executor: '',
      type: 'injected',
      permissions: Object.freeze({}),
      features: Object.freeze({
        signMessage: true,
        signTransaction: false,
        signAndSendTransaction: true,
        signAndSendTransactions: true,
        signInWithoutAddKey: true,
        signInAndSignMessage: true,
        signInWithFunctionCallKey: false,
        get signDelegateActions() {
          return options.supportsDelegateActions()
        },
        mainnet: options.network === 'mainnet',
        testnet: options.network === 'testnet'
      })
    }),
    signIn,
    async signInAndSignMessage(input: {
      readonly network?: 'mainnet' | 'testnet'
      readonly addFunctionCallKey?: unknown
      readonly messageParams: Omit<NearConnectMessageInput, 'network' | 'signerId'>
    }) {
      const [account] = await signIn(input)
      const signedMessage = await options.signMessage({
        ...input.messageParams,
        signerId: account.accountId
      })
      return Object.freeze([Object.freeze({ ...account, signedMessage })])
    },
    async signOut(input: NearConnectNetworkInput = {}) {
      assertNetwork(input.network, options.network)
      await options.disconnect()
    },
    async getAccounts(input: NearConnectNetworkInput = {}) {
      assertNetwork(input.network, options.network)
      const accounts = await options.getAccounts()
      return Object.freeze(accounts.map(accountId => Object.freeze({ accountId })))
    },
    async signAndSendTransaction(input: NearConnectNetworkInput & Record<string, unknown>) {
      assertNetwork(input.network, options.network)
      const { network: _network, ...transaction } = input
      return options.signAndSendTransaction(normalizeNearConnectRequest(transaction))
    },
    async signAndSendTransactions(input: NearConnectNetworkInput & Record<string, unknown>) {
      assertNetwork(input.network, options.network)
      const { network: _network, ...request } = input
      return options.signAndSendTransactions(normalizeNearConnectRequest(request))
    },
    async signDelegateActions(input: NearConnectNetworkInput & Record<string, unknown>) {
      assertNetwork(input.network, options.network)
      const accounts = await options.getAccounts()
      if (typeof input.signerId === 'string' && !accounts.includes(input.signerId)) {
        throw new Error('The requested NEAR signer is not authorized.')
      }
      const { network, ...request } = input
      return options.signDelegateActions(
        normalizeNearConnectRequest({
          ...request,
          ...(network === undefined ? {} : { network })
        })
      )
    },
    async signMessage(input: NearConnectMessageInput) {
      assertNetwork(input.network, options.network)
      if (!(input.nonce instanceof Uint8Array)) {
        throw new TypeError('NEAR message nonce must be a Uint8Array.')
      }
      const accounts = await options.getAccounts()
      if (input.signerId !== undefined && !accounts.includes(input.signerId)) {
        throw new Error('The requested NEAR signer is not authorized.')
      }
      return options.signMessage(input)
    },
    on(event: string, handler: NearConnectEventListener) {
      if (typeof event !== 'string' || event.length === 0 || typeof handler !== 'function') {
        throw new TypeError('Provider event and handler are required.')
      }
      if (NEAR_CONNECT_EVENT_NAMES.has(event)) {
        const eventName = event as NearConnectEventName
        const handlers = listeners.get(eventName) ?? new Set<NearConnectEventListener>()
        handlers.add(handler)
        listeners.set(eventName, handlers)
      }
      return wallet
    },
    removeListener(event: string, handler: NearConnectEventListener) {
      if (typeof event !== 'string' || event.length === 0 || typeof handler !== 'function') {
        throw new TypeError('Provider event and handler are required.')
      }
      if (NEAR_CONNECT_EVENT_NAMES.has(event)) {
        const eventName = event as NearConnectEventName
        const handlers = listeners.get(eventName)
        handlers?.delete(handler)
        if (handlers?.size === 0) listeners.delete(eventName)
      }
      return wallet
    }
  })
  return wallet
}

export function registerNearConnectWallet(
  runtimeNetwork: Promise<RegisterNearConnectWalletOptions['network'] | null>,
  options: Omit<RegisterNearConnectWalletOptions, 'network'>
): void {
  let wallet: ReturnType<typeof createNearConnectWallet> | undefined
  let selectorReady = false
  const announce = () => {
    if (wallet) window.dispatchEvent(new CustomEvent('near-wallet-injected', { detail: wallet }))
  }
  window.addEventListener('near-selector-ready', () => {
    selectorReady = true
    announce()
  })
  void runtimeNetwork.then(network => {
    if (network === null) return
    wallet = createNearConnectWallet({ ...options, network })
    if (selectorReady) announce()
  })
}
