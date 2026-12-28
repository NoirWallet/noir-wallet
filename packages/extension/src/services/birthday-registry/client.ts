import {
  getFullZcashRecoveryBirthdayHeight,
  isValidZcashBirthdayHeight
} from '@/core/wallet/birthday-height'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { withTimeout } from '@/lib/async-utils'

export type ZcashBirthdayBackupAccount = Readonly<{ walletId: string; accountId: string }>
export type ZcashBirthdayBackupPreference = Readonly<{ enabled: boolean; notified: boolean }>
type RecoverySource =
  | Readonly<{ mnemonic: string }>
  | Readonly<{ walletId: string; derivationIndex: number }>

function recoveryRequest(source: RecoverySource) {
  return 'mnemonic' in source
    ? ({ type: 'RECOVER_ZCASH_BIRTHDAY', mnemonic: source.mnemonic } as const)
    : ({
        type: 'RECOVER_ZCASH_ACCOUNT_BIRTHDAY',
        walletId: source.walletId,
        derivationIndex: source.derivationIndex
      } as const)
}

type PreferenceMessage = ZcashBirthdayBackupAccount &
  (
    | { type: 'GET_ZCASH_BIRTHDAY_BACKUP' | 'ACK_ZCASH_BIRTHDAY_BACKUP' }
    | { type: 'SET_ZCASH_BIRTHDAY_BACKUP'; enabled: boolean }
  )

export type BirthdayMessage = ReturnType<typeof recoveryRequest> | PreferenceMessage

function requireResponse(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || 'error' in value) {
    throw new Error('Zcash birthday service is unavailable')
  }
  return value as Record<string, unknown>
}

export async function recoverZcashBirthday(source: RecoverySource) {
  const { height, timestamp } = requireResponse(
    await withTimeout(chrome.runtime.sendMessage(recoveryRequest(source)), 10_000)
  )
  const minimumHeight = getFullZcashRecoveryBirthdayHeight(DEFAULT_NETWORK)
  if (!isValidZcashBirthdayHeight(height) || height < minimumHeight) return null
  return {
    height,
    timestamp:
      typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0
        ? timestamp
        : null
  }
}

export function readZcashBirthdayBackup(account: ZcashBirthdayBackupAccount) {
  return readPreference({ type: 'GET_ZCASH_BIRTHDAY_BACKUP', ...account })
}

export function setZcashBirthdayBackup(account: ZcashBirthdayBackupAccount, enabled: boolean) {
  return readPreference({ type: 'SET_ZCASH_BIRTHDAY_BACKUP', ...account, enabled })
}

export function acknowledgeZcashBirthdayBackup(account: ZcashBirthdayBackupAccount) {
  return readPreference({ type: 'ACK_ZCASH_BIRTHDAY_BACKUP', ...account })
}

async function readPreference(message: PreferenceMessage): Promise<ZcashBirthdayBackupPreference> {
  const { enabled, notified } = requireResponse(await chrome.runtime.sendMessage(message))
  if (typeof enabled !== 'boolean' || typeof notified !== 'boolean') {
    throw new Error('Zcash birthday backup preference is unavailable')
  }
  return { enabled, notified }
}
