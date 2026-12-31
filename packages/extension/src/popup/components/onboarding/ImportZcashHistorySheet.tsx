import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import { InlineError } from '../common/InlineError'
import { ZcashHistoryFields } from '../zcash/ZcashHistoryFields'
import { useNavigate } from '../../provider/Router'
import { nearMnemonicImportOpensAccountPage } from '@/core/chains/near/mnemonic-import'
import { NEAR_NAMED_ACCOUNT_PATH } from '@/core/chains/near/mnemonic-create'
import { useOnboardingStore } from '@/store/onboarding-store'
import { importOnboardingWallet } from '@/services/wallet/onboarding'
import { useTranslation } from '@/i18n'
import { useZcashHistorySelection } from '@/popup/hooks/useZcashHistorySelection'

export function ImportZcashHistorySheet({ onClose }: { readonly onClose: () => void }) {
  const { t, locale } = useTranslation()
  const { navigate, replace } = useNavigate()
  const {
    flowMode,
    importedSeedPhrase,
    importZcashHistorySelection,
    setImportZcashHistorySelection,
    setNearImportIntent
  } = useOnboardingStore()
  const { fields, recoveryFloor, submitting, error, submit } = useZcashHistorySelection(
    {
      kind: 'import',
      mnemonic: importedSeedPhrase,
      selection: importZcashHistorySelection
    },
    async (selection, isCurrent) => {
      setImportZcashHistorySelection(selection)

      const state = useOnboardingStore.getState()
      const nearSelected = state.selectedNetworkFamilies?.includes('near') ?? false
      if (!nearSelected) setNearImportIntent(null)
      const opensNearPage = nearMnemonicImportOpensAccountPage({
        nearSelected,
        intent: nearSelected ? state.nearImportIntent : null
      })
      if (flowMode === 'addWallet') {
        if (opensNearPage) {
          navigate(NEAR_NAMED_ACCOUNT_PATH)
          return
        }
        const path = await importOnboardingWallet('addWallet', t)
        if (!isCurrent()) return
        if (path) replace(path)
        else return useOnboardingStore.getState().error ?? undefined
        return
      }
      navigate('/onboarding/import-password')
    }
  )

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open && !(flowMode === 'addWallet' && submitting)) onClose()
      }}
    >
      <DialogContent
        position="bottom"
        scroll="body"
        className="gap-0 p-0"
        closeLabel={t('common.close')}
      >
        <DialogHeader className="shrink-0 px-5 pb-4 pt-5">
          <DialogTitle className="sr-only">{t('onboarding.zcashSetup')}</DialogTitle>
          <DialogDescription className="pr-8">
            {t('onboarding.zcashReceivedBefore')}
          </DialogDescription>
        </DialogHeader>

        <fieldset
          disabled={flowMode === 'addWallet' && submitting}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4"
        >
          <ZcashHistoryFields {...fields} />
        </fieldset>

        <DialogFooter className="grid-flow-row px-5 pb-5 pt-2">
          {error && (
            <InlineError
              message={
                'key' in error
                  ? t(`onboarding.${error.key}`, {
                      height: recoveryFloor.toLocaleString(locale)
                    })
                  : error.message
              }
              onRetry={error.retryable ? () => void submit() : undefined}
              retryLabel={t('common.retry')}
              retrying={submitting}
              className="mb-3"
            />
          )}
          <Button onClick={submit} disabled={submitting} isLoading={submitting}>
            {t('onboarding.continue')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
