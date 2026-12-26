import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { toast } from '@/store/toast-store'

export function useRename(walletId: string | null, accountId: string | null) {
  const { t } = useTranslation()
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [renaming, setRenaming] = useState(false)

  const openRename = (currentName: string) => {
    setRenameDraft(currentName)
    setRenameOpen(true)
  }

  const saveRename = async () => {
    if (!walletId || !accountId) return
    setRenaming(true)
    try {
      await zcashWalletRuntimeClient.renameAccount(walletId, accountId, renameDraft.trim())
      setRenameOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('account.renameAccountFailed'))
    } finally {
      setRenaming(false)
    }
  }

  return {
    renameOpen,
    setRenameOpen,
    renameDraft,
    setRenameDraft,
    renaming,
    openRename,
    saveRename
  }
}
