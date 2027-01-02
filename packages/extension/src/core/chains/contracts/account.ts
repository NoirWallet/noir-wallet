import type { KeyDomainSource } from '@/core/keyring/domain'
import type { Network } from '@/types'

export interface ChainAccountScope {
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
  readonly chainId: string
}

export interface ChainOperationAccount extends ChainAccountScope {
  readonly source: KeyDomainSource
  readonly enabled: boolean
}

export interface Rotation<Result> {
  readonly prepare: (walletId: string, accountId: string) => Promise<unknown>
  readonly rotate: (walletId: string, accountId: string) => Promise<Result>
}

export interface Recovery {
  readonly walletId: string
  readonly accountId: string
  readonly network: Network
  readonly assertCurrent: () => Promise<void>
}

export interface Resync<Scope extends Recovery> {
  readonly recovery: Scope
  readonly birthdayHeight: number
  readonly schedule: (walletId: string, run: () => Promise<void>) => Promise<void>
  readonly resync: (scope: Scope, birthdayHeight: number) => Promise<void>
}
