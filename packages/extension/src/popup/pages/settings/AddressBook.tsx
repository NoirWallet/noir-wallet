import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { InlineError } from '@/popup/components/common/InlineError'
import { Button } from '@/popup/components/ui/button'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { Input } from '@/popup/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/popup/components/ui/dropdown-menu'
import {
  CopyFeedbackIcon,
  CopyToast,
  useCopyToClipboard
} from '@/popup/components/common/CopyToast'
import { accountNetworksClient } from '@/popup/services/account-networks-client'
import { AddAddressDialog } from '@/popup/components/address-book/AddAddressDialog'
import {
  getAddressBookContactIconChain,
  getAddressBookNetworkChoices,
  type AddressBookNetworkChoice
} from '@/popup/services/address-book-network'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'
import { initializeAddressBook, useAddressBookStore } from '@/store/address-book-store'
import { toast } from '@/store/toast-store'
import {
  ALL_EVM_NETWORKS_CHAIN_ID,
  type AddressBookContact
} from '@/core/address-book/address-book'
import { ChainIcon } from '@/popup/components/common/ChainIcon'

export function AddressBook() {
  const { locale, t } = useTranslation()
  const contacts = useAddressBookStore(state => state.contacts)
  const renameContact = useAddressBookStore(state => state.renameContact)
  const removeContact = useAddressBookStore(state => state.removeContact)
  const { copyToClipboard, showToast, isCopied } = useCopyToClipboard()
  const [editing, setEditing] = useState<AddressBookContact | null>(null)
  const [deleting, setDeleting] = useState<AddressBookContact | null>(null)
  const [adding, setAdding] = useState(false)
  const [availableNetworks, setAvailableNetworks] = useState<readonly AddressBookNetworkChoice[]>(
    []
  )
  const [name, setName] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const loadRevision = useRef(0)

  const loadContacts = useCallback(async () => {
    const revision = ++loadRevision.current
    setLoading(true)
    setLoadError(false)
    try {
      await initializeAddressBook()
    } catch {
      if (revision === loadRevision.current) setLoadError(true)
    } finally {
      if (revision === loadRevision.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadContacts()
    return () => {
      loadRevision.current += 1
    }
  }, [loadContacts])

  useEffect(() => {
    let cancelled = false
    void accountNetworksClient
      .getCatalog()
      .then(catalog => {
        if (cancelled) return
        setAvailableNetworks(
          getAddressBookNetworkChoices(catalog).filter(choice => choice.family !== 'bitcoin')
        )
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const sortedContacts = useMemo(
    () =>
      [...contacts].sort(
        (left, right) =>
          left.name.localeCompare(right.name) || left.networkName.localeCompare(right.networkName)
      ),
    [contacts]
  )

  const beginEdit = (contact: AddressBookContact) => {
    setEditing(contact)
    setName(contact.name)
  }

  const saveEdit = async () => {
    if (!editing || !name.trim()) return
    try {
      await renameContact(editing.id, name)
      setEditing(null)
    } catch {
      toast.error(t('settings.contactSaveFailed'))
    }
  }

  return (
    <div className="page-container">
      <CopyToast show={showToast} errorMessage={t('common.copyFailed')} />
      <PageHeader title={t('settings.addressBook')} showBack />
      <div className="page-content min-h-0 !px-0 !pt-3">
        {sortedContacts.length === 0 && loading ? (
          <ListSkeleton rows={4} label={t('settings.loadingRecipients')} />
        ) : sortedContacts.length === 0 && loadError ? (
          <InlineError
            message={t('settings.recipientsLoadFailed')}
            retryLabel={t('common.retry')}
            onRetry={() => void loadContacts()}
            className="mt-4"
          />
        ) : sortedContacts.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-5 pb-12 text-center">
            <div className="flex size-14 items-center justify-center rounded-full bg-card text-muted">
              <Icon icon="lucide:book-user" width={25} height={25} />
            </div>
            <h2 className="mt-4 text-base font-semibold text-muted">
              {t('send.noSavedRecipients')}
            </h2>
          </div>
        ) : (
          <div className="pb-4">
            {sortedContacts.map(contact => (
              <div
                key={contact.id}
                className="flex h-[85px] items-start gap-3 px-4 pt-[15px] hover:bg-wallet-surface"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <p className="min-w-0 flex-1 truncate text-sm font-normal leading-[18px]">
                      {contact.name}
                    </p>
                    <ChainIcon
                      chain={getAddressBookContactIconChain(contact)}
                      width={20}
                      height={20}
                      alt={
                        contact.chainId === ALL_EVM_NETWORKS_CHAIN_ID && locale !== 'en'
                          ? t('settings.allEvmNetworks')
                          : t('settings.contactNetwork', { network: contact.networkName })
                      }
                      className="size-5 shrink-0"
                    />
                  </div>
                  <p
                    className="mt-[9px] truncate text-sm leading-[18px] text-muted"
                    title={contact.address}
                  >
                    {contact.address}
                  </p>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={t('settings.contactActions', { name: contact.name })}
                      className="flex size-6 shrink-0 items-center justify-center text-wallet-secondary hover:text-foreground"
                    >
                      <Icon icon="lucide:ellipsis" width={18} height={18} />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="w-[182px] rounded-md border-0 bg-wallet-selected p-1 shadow-xl"
                  >
                    <DropdownMenuItem
                      onSelect={event => event.preventDefault()}
                      onClick={() => void copyToClipboard(contact.address, `contact-${contact.id}`)}
                    >
                      <CopyFeedbackIcon
                        copied={isCopied(`contact-${contact.id}`)}
                        className="mr-2 size-4"
                      />
                      {t(
                        isCopied(`contact-${contact.id}`) ? 'common.copied' : 'common.copyAddress'
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => beginEdit(contact)}>
                      <Icon icon="lucide:pencil" className="mr-2 size-4" />
                      {t('common.rename')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-danger focus:text-danger"
                      onClick={() => setDeleting(contact)}
                    >
                      <Icon icon="lucide:trash-2" className="mr-2 size-4" />
                      {t('settings.deleteAddress')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="page-footer bg-background !px-4">
        <Button
          variant="secondary"
          size="wallet"
          className="w-full rounded-[10px] border border-white/10 bg-wallet-surface font-medium text-foreground hover:bg-wallet-selected"
          onClick={() => setAdding(true)}
        >
          {t('settings.addAddress')}
        </Button>
      </div>

      <AddAddressDialog open={adding} onOpenChange={setAdding} networks={availableNetworks} />

      <Dialog open={editing !== null} onOpenChange={open => !open && setEditing(null)}>
        <DialogContent position="bottom" className="gap-0 p-0">
          <DialogHeader className="px-5 pb-4 pt-5">
            <DialogTitle className="text-center">{t('settings.renameContact')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('settings.renameContactDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5">
            <Input
              aria-label={t('settings.contactName')}
              value={name}
              onChange={event => setName(event.target.value)}
              maxLength={64}
              autoFocus
              className="h-[45px] rounded-xl bg-card"
              onKeyDown={event => event.key === 'Enter' && saveEdit()}
            />
          </div>
          <DialogFooter className="gap-3 p-5">
            <Button variant="outline" onClick={() => setEditing(null)}>
              {t('common.cancel')}
            </Button>
            <Button disabled={!name.trim()} onClick={saveEdit}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleting !== null} onOpenChange={open => !open && setDeleting(null)}>
        <DialogContent position="bottom" className="gap-0 p-0">
          <DialogHeader className="px-5 pb-2 pt-5">
            <DialogTitle className="text-center">{t('settings.deleteContact')}</DialogTitle>
            <DialogDescription className="pt-2 text-center text-sm leading-5 text-muted">
              {deleting ? t('settings.deleteContactDescription', { name: deleting.name }) : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-3 p-5">
            <Button variant="outline" onClick={() => setDeleting(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                try {
                  if (deleting) await removeContact(deleting.id)
                  setDeleting(null)
                } catch {
                  toast.error(t('settings.requestFailed'))
                }
              }}
            >
              {t('common.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
