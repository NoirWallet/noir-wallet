import { cancelNearAccessKeyWork } from '@/background/network/near/access-key-lifecycle'
import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import type { TransactionAccountScope } from '@/core/transactions/domain'
import { matchesWalletAccount, type WalletAccountContext } from '@/core/wallet/account-scope'

interface TransferApprovalController {
  cancelAwaitingApprovalsForScope(scope: TransactionAccountScope): Promise<number>
  cancelAwaitingApprovalsExceptScope(scope: TransactionAccountScope): Promise<number>
}

interface AccountSwitchOperation<T> {
  readonly readCurrent: () => WalletAccountContext | null
  readonly validateTarget: () => void
  readonly commit: () => Promise<T>
}

export class AccountContextTransitionCoordinator {
  private operation: Promise<void> = Promise.resolve()
  private readonly transferControllers: (() => TransferApprovalController | null)[] = []

  registerTransferControllers(...controllers: (() => TransferApprovalController | null)[]): void {
    this.transferControllers.push(...controllers)
  }

  runActiveOperation<T>(operation: () => Promise<T>): Promise<T> {
    return this.enqueue(operation)
  }

  runActiveOperationWhenReady<T>(
    withReadiness: (whenReady: () => Promise<T>) => Promise<T>,
    operation: () => Promise<T>
  ): Promise<T> {
    return withReadiness(() => this.runActiveOperation(operation))
  }

  runAccountSwitch<T>(
    target: WalletAccountContext,
    operation: AccountSwitchOperation<T>
  ): Promise<T> {
    return this.enqueue(async () => {
      operation.validateTarget()
      const previous = operation.readCurrent()
      if (previous && !matchesWalletAccount(previous, target)) {
        cancelNearAccessKeyWork()
        await this.invalidate('scope', previous)
      }
      return operation.commit()
    })
  }

  runScopedMutation<T>(
    scopes: readonly WalletAccountContext[],
    operation: () => Promise<T>
  ): Promise<T> {
    return this.enqueue(async () => {
      const unique = new Map(
        scopes.map(scope => [`${scope.walletId}\u0000${scope.accountId}`, scope])
      )
      for (const scope of unique.values()) {
        await this.invalidate('scope', scope)
      }
      return operation()
    })
  }

  invalidateExcept(scope: WalletAccountContext): Promise<void> {
    return this.enqueue(() => this.invalidate('except', scope))
  }

  private async invalidate(mode: 'scope' | 'except', account: WalletAccountContext): Promise<void> {
    const scope = {
      keyDomainId: parseKeyDomainId(account.walletId),
      accountId: parseAccountId(account.accountId)
    }
    for (const readController of this.transferControllers) {
      const controller = readController()
      if (!controller) continue
      if (mode === 'scope') await controller.cancelAwaitingApprovalsForScope(scope)
      else await controller.cancelAwaitingApprovalsExceptScope(scope)
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operation.catch(() => {}).then(operation)
    this.operation = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }
}

export const accountContextTransition = new AccountContextTransitionCoordinator()
