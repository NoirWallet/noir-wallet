import { useEffect, useState } from 'react'
import { defaultProvider } from '@/config/private-transport'
import { readTransportRoutingFromBackground } from '@/infrastructure/transport/preferences'
import { useTranslation } from '@/i18n'
import { useNavigate } from '../../provider/Router'
import { isExtensionPromptOpen } from '@/services/dapp/extension-prompt-surface'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'

const INTRO_SHOWN = 'transport_intro_notice_shown'

export function TransportIntroSheet() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const [pending, setPending] = useState(false)

  useEffect(() => {
    let active = true
    void navigator.locks
      .request(INTRO_SHOWN, async () => {
        const stored = await chrome.storage.local.get(INTRO_SHOWN)
        if (!active || stored[INTRO_SHOWN] === true || isExtensionPromptOpen()) return
        const routing = await readTransportRoutingFromBackground()
        if (!active || routing.enabled || isExtensionPromptOpen()) return
        setPending(true)
        await chrome.storage.local.set({ [INTRO_SHOWN]: true })
      })
      .catch(() => console.warn('[TransportIntro] Could not access notice state'))
    return () => {
      active = false
    }
  }, [])

  if (!defaultProvider) return null
  const provider = defaultProvider.name
  const dismiss = () => setPending(false)
  const openSettings = () => {
    if (isExtensionPromptOpen()) return
    dismiss()
    navigate('/security-privacy')
  }

  return (
    <Dialog
      open={pending && !isExtensionPromptOpen()}
      onOpenChange={nextOpen => {
        if (!nextOpen) dismiss()
      }}
    >
      <DialogContent
        position="bottom"
        closeLabel={t('common.close')}
        onOpenAutoFocus={event => event.preventDefault()}
        className="gap-4 bg-card p-5"
      >
        <DialogHeader className="gap-3 text-left">
          <DialogTitle className="pr-10 text-lg font-medium leading-7">
            {t('transport.introTitle')}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-5 text-foreground/90">
            {t('transport.introDescription', { provider })}
          </DialogDescription>
        </DialogHeader>

        {defaultProvider.introImage && (
          <img
            src={defaultProvider.introImage}
            alt=""
            crossOrigin="anonymous"
            referrerPolicy="no-referrer"
            className="pointer-events-none block aspect-[335/144] w-full select-none rounded-xl border border-white/10 bg-black/40 object-cover"
          />
        )}

        <DialogFooter className="gap-3">
          <Button
            variant="secondary"
            className="border border-white/10 bg-white/5 hover:bg-white/10"
            onClick={dismiss}
          >
            {t('transport.later')}
          </Button>
          <Button onClick={openSettings}>{t('transport.setNow')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
