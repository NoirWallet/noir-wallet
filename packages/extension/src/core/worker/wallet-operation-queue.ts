import { waitForSharedPromise } from '@/lib/async-utils'
import type { RPCMethod } from './types'

export const CONCURRENT_WALLET_READS: ReadonlySet<RPCMethod> = new Set<RPCMethod>([
  'credential.getBonsaiReceiveAddresses',
  'wallet.getAccountHdIndex',
  'wallet.getAccountBirthday',
  'wallet.getUnifiedAddresses',
  'wallet.getLatestBlock'
])

interface WalletOperations {
  reads: Set<Promise<unknown>>
  write?: Promise<unknown>
  lifecycle?: Promise<unknown>
}

export class WalletOperationQueue {
  private readonly operations = new Map<string, WalletOperations>()
  private globalLifecycle?: Promise<unknown>

  walletIds(): IterableIterator<string> {
    return this.operations.keys()
  }

  runRead<T>(walletId: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.enqueue(walletId, operation, 'read', signal)
  }

  run<T>(walletId: string, operation: () => Promise<T>): Promise<T> {
    return this.enqueue(walletId, operation, 'write')
  }

  runLifecycle<T>(walletId: string, operation: () => Promise<T>): Promise<T> {
    return this.enqueue(walletId, operation, 'lifecycle')
  }

  async runGlobalLifecycle<T>(operation: () => Promise<T>): Promise<T> {
    const pending = [this.globalLifecycle]
    for (const wallet of this.operations.values()) {
      pending.push(wallet.write, ...wallet.reads)
    }
    const result = Promise.allSettled(pending).then(() => operation())
    this.globalLifecycle = result
    try {
      return await result
    } finally {
      if (this.globalLifecycle === result) this.globalLifecycle = undefined
    }
  }

  private async enqueue<T>(
    walletId: string,
    operation: () => Promise<T>,
    mode: 'read' | 'write' | 'lifecycle',
    signal?: AbortSignal
  ): Promise<T> {
    let wallet = this.operations.get(walletId)
    if (!wallet) {
      wallet = { reads: new Set() }
      this.operations.set(walletId, wallet)
    }
    const pending = [this.globalLifecycle, mode === 'read' ? wallet.lifecycle : wallet.write]
    if (mode === 'lifecycle') pending.push(...wallet.reads)
    const ready = Promise.allSettled(pending)
    const result = (signal ? waitForSharedPromise(ready, signal) : ready).then(() => {
      signal?.throwIfAborted()
      return operation()
    })
    if (mode === 'read') wallet.reads.add(result)
    else wallet.write = result
    if (mode === 'lifecycle') wallet.lifecycle = result

    try {
      return await result
    } finally {
      wallet.reads.delete(result)
      if (wallet.write === result) wallet.write = undefined
      if (wallet.lifecycle === result) wallet.lifecycle = undefined
      if (!wallet.write && !wallet.reads.size) this.operations.delete(walletId)
    }
  }

  async runWithWalletIdentity<T>(walletId: string, operation: () => T): Promise<T> {
    let pending = this.globalLifecycle ?? this.operations.get(walletId)?.lifecycle
    while (pending) {
      await pending.catch(() => {})
      pending = this.globalLifecycle ?? this.operations.get(walletId)?.lifecycle
    }
    return operation()
  }
}
