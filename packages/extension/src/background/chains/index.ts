import type { AdapterFamily } from '@/config/multichain-feature-flags'
import { bitcoinTransactionNetworkAdapter } from '@/infrastructure/chains/bitcoin/bitcoin-transaction-network-adapter'
import { evmTransactionNetworkAdapter } from '@/infrastructure/chains/evm/evm-transaction-network-adapter'
import { nearTransactionNetworkAdapter } from '@/infrastructure/chains/near/near-transaction-network-adapter'
import { solanaTransactionNetworkAdapter } from '@/infrastructure/chains/solana/solana-transaction-network-adapter'
import { zcashTransactionNetworkAdapter } from '@/infrastructure/zcash/transaction-network-adapter'
import { dappSigningAdapters } from '../dapp/signing-adapters'
import type { BackgroundBitcoinTransferController } from './bitcoin/bitcoin-transfer-controller'
import type { BackgroundEvmTransferController } from './evm/evm-transfer-controller'
import type { BackgroundEvmTransferRouter } from './evm/evm-transfer-router'
import type { NativeTransferRecoveryResult } from './native/native-transfer-controller'
import type { BackgroundNearTransferController } from './near/near-transfer-controller'
import type { BackgroundSolanaTransferController } from './solana/solana-transfer-controller'
import type { ZcashTxMonitor } from './zcash/zcash-tx-monitor'

type SigningTable = typeof dappSigningAdapters
type SigningFamily = keyof SigningTable
type Operation = (...args: never[]) => unknown
type SigningScope<Methods> =
  Extract<Methods[keyof Methods], Operation> extends (
    scope: infer Scope,
    ...args: never[]
  ) => unknown
    ? Scope
    : never
type SigningScopes = { [Family in SigningFamily]: SigningScope<SigningTable[Family]> }
export type TrustedSigningScope<Family extends SigningFamily> = SigningScopes[Family]
type BoundSigning<Methods> = {
  [Method in keyof Methods as Methods[Method] extends (...args: never[]) => unknown
    ? Method
    : never]: Methods[Method] extends (scope: never, ...args: infer Args) => infer Result
    ? (...args: Args) => Result
    : never
}

function bindSigning<Family extends SigningFamily>(
  family: Family,
  scope: TrustedSigningScope<Family>
): BoundSigning<SigningTable[Family]> {
  if (!Object.prototype.hasOwnProperty.call(dappSigningAdapters, family)) {
    throw new Error('Unsupported trusted signing family')
  }
  if (typeof scope !== 'object' || scope === null) {
    throw new Error('Invalid trusted signing scope')
  }
  const methods = Object.entries(dappSigningAdapters[family]).flatMap(([name, operation]) =>
    typeof operation === 'function' ? [[name, operation.bind(undefined, scope)]] : []
  )
  return Object.fromEntries(methods) as BoundSigning<SigningTable[Family]>
}

function bindTransfer<ApprovalArgs extends unknown[], Submission>(controller: {
  approve(...args: ApprovalArgs): Promise<Submission>
  resumeBroadcast(transactionId: string): Promise<Submission>
}) {
  return {
    approve: controller.approve.bind(controller),
    resume: controller.resumeBroadcast.bind(controller)
  }
}

function bindNativeRecovery(controller: {
  recoverSignedTransfers(): Promise<NativeTransferRecoveryResult>
}) {
  return { recoverSignedTransfers: controller.recoverSignedTransfers.bind(controller) }
}

const trustedRuntimeCapabilities = {
  bitcoin: {
    monitor: { getStatus: bitcoinTransactionNetworkAdapter.getTransactionStatus },
    transaction: (controller: BackgroundBitcoinTransferController) => bindTransfer(controller),
    dappTransaction: (controller: BackgroundBitcoinTransferController) => ({
      approve: controller.approveForDApp.bind(controller)
    })
  },
  evm: {
    monitor: { getStatus: evmTransactionNetworkAdapter.getTransactionStatus },
    transaction: (controller: BackgroundEvmTransferRouter) => bindTransfer(controller),
    dappTransaction: (controller: BackgroundEvmTransferController) => ({
      approve: controller.approveForDApp.bind(controller)
    })
  },
  near: {
    monitor: { getStatus: nearTransactionNetworkAdapter.getTransactionStatus },
    transaction: (controller: BackgroundNearTransferController) => bindTransfer(controller),
    recovery: bindNativeRecovery
  },
  solana: {
    monitor: { getStatus: solanaTransactionNetworkAdapter.getTransactionStatus },
    transaction: (controller: BackgroundSolanaTransferController) => bindTransfer(controller),
    recovery: bindNativeRecovery
  },
  zcash: {
    monitor: { getStatus: zcashTransactionNetworkAdapter.getTransactionStatus },
    recovery: (monitor: ZcashTxMonitor) => ({
      recoverUncertainSend: monitor.recoverUncertainSend.bind(monitor),
      restoreStuckWithdrawals: monitor.restoreStuckWithdrawals.bind(monitor)
    })
  }
} satisfies Partial<Record<AdapterFamily, RuntimeCapabilities>>

type RuntimeCapabilities = {
  monitor?: { getStatus: Operation }
  transaction?: ScopedFactory
  dappTransaction?: ScopedFactory
  recovery?: ScopedFactory
}

type ScopedFactory = (scope: never) => unknown
type RuntimeTable = typeof trustedRuntimeCapabilities
type RuntimeFamily = keyof RuntimeTable
type RuntimeContext = {
  [Family in RuntimeFamily]: {
    [Kind in keyof RuntimeTable[Family]]: {
      readonly family: Family
      readonly capability: Kind
    } & (RuntimeTable[Family][Kind] extends ScopedFactory
      ? { readonly scope: Parameters<RuntimeTable[Family][Kind]>[0] }
      : { readonly scope?: never })
  }[keyof RuntimeTable[Family]]
}[RuntimeFamily]

type ExposedCapability<Kind> = Kind extends 'dappTransaction' ? 'transaction' : Kind

type RuntimeResult<Context extends RuntimeContext> = Context extends {
  family: infer Family extends RuntimeFamily
  capability: infer Kind
}
  ? Kind extends keyof RuntimeTable[Family]
    ? {
        [Key in Kind as ExposedCapability<Key>]: RuntimeTable[Family][Key] extends ScopedFactory
          ? ReturnType<RuntimeTable[Family][Key]>
          : RuntimeTable[Family][Key]
      }
    : never
  : never

type SigningContext<Family extends SigningFamily> = {
  [Name in Family]: { readonly family: Name; readonly scope: TrustedSigningScope<Name> }
}[Family] & { readonly capability: 'signing' }
export function getTrustedChainAdapter<Family extends SigningFamily>(
  context: SigningContext<Family>
): { signing: BoundSigning<SigningTable[Family]> }
export function getTrustedChainAdapter<Context extends RuntimeContext>(
  context: Context
): RuntimeResult<Context>
export function getTrustedChainAdapter(
  context: SigningContext<SigningFamily> | RuntimeContext
): unknown {
  const { family, capability, scope } = context
  if (capability === 'signing') return { signing: bindSigning(family, scope) }

  const registered: RuntimeCapabilities | undefined = Object.prototype.hasOwnProperty.call(
    trustedRuntimeCapabilities,
    family
  )
    ? trustedRuntimeCapabilities[family]
    : undefined
  if (!registered || !Object.prototype.hasOwnProperty.call(registered, capability)) {
    throw new Error('Unsupported trusted runtime capability')
  }
  if (capability === 'monitor') {
    if (scope !== undefined) throw new Error('Unexpected trusted monitor scope')
    return { monitor: registered.monitor }
  }
  const bind = registered[capability]
  if (!bind || typeof scope !== 'object' || scope === null) {
    throw new Error('Invalid trusted runtime scope')
  }
  return { [capability === 'dappTransaction' ? 'transaction' : capability]: bind(scope as never) }
}
