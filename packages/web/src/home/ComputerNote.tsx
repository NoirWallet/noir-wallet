/**
 * What the install links open (walletLinkProps in walletStore.ts) where the wallet can't simply be
 * installed. On a phone or tablet: where it runs, and a button that sends the site's link to a
 * computer. In another browser on a computer: that it's made for Chrome, before the store's own
 * button stalls there, with the site's link to copy and a way to the store all the same.
 */
import './computer-note.css'
import { type MouseEvent, useEffect, useRef, useState } from 'react'
import { SITE_NAME, SITE_URL } from '../seo'
import { MOBILE_APP_PLANNED } from './content'
import { Icon } from './Icon'
import { INSTALL_NEEDS, SHOW_INSTALL_NOTE, WALLET_STORE_URL } from './walletStore'

/** Clicks on the dimmed page around the note close it */
function closeOnBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target === event.currentTarget) event.currentTarget.close()
}

export function ComputerNote() {
  const dialog = useRef<HTMLDialogElement>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const open = () => {
      const note = dialog.current
      if (!note || note.open) return
      setCopied(false)
      note.showModal()
      // Focus on the note itself, so its close button doesn't start out with a focus ring
      note.focus()
    }
    window.addEventListener(SHOW_INSTALL_NOTE, open)
    return () => window.removeEventListener(SHOW_INSTALL_NOTE, open)
  }, [])

  const forChrome = INSTALL_NEEDS === 'chrome'
  const site = <b>{SITE_URL.replace('https://', '')}</b>
  // The link goes to another browser on the same computer, so there it is copied
  const canShare = !forChrome && typeof navigator.share === 'function'

  const sendLink = async () => {
    if (canShare) {
      try {
        await navigator.share({ title: SITE_NAME, url: SITE_URL })
        return
      } catch (error) {
        // Closing the share sheet is a choice; anything else falls back to copying
        if (error instanceof DOMException && error.name === 'AbortError') return
      }
    }
    // Without a clipboard the address in the text is still there to type in
    await navigator.clipboard?.writeText(SITE_URL).then(
      () => setCopied(true),
      () => undefined
    )
  }

  return (
    <dialog
      ref={dialog}
      className="cn"
      tabIndex={-1}
      aria-labelledby="cn-title"
      onClick={closeOnBackdrop}
    >
      <div className="cn-in">
        <h2 id="cn-title">{forChrome ? 'Noir Is Made for Chrome' : 'Noir Runs on a Computer'}</h2>
        <p>
          {forChrome ? (
            <>In other browsers it may not install or work. Open {site} in Google Chrome instead.</>
          ) : (
            <>It’s an extension for desktop Chrome. Open {site} on your computer to install it.</>
          )}
        </p>
        <button type="button" className="btn" onClick={() => void sendLink()}>
          {copied ? 'Link copied' : canShare ? 'Send link to your computer' : 'Copy link'}
        </button>
        <p className="cn-fine">
          {forChrome ? (
            <a href={WALLET_STORE_URL} target="_blank" rel="noopener noreferrer">
              Open the Chrome Web Store anyway
            </a>
          ) : (
            <>
              Phone browsers that run extensions, such as Mises or Kiwi, aren’t supported: your
              balance may not sync there. A mobile app is planned for {MOBILE_APP_PLANNED}.
            </>
          )}
        </p>
        <button
          type="button"
          className="cn-close"
          aria-label="Close"
          onClick={() => dialog.current?.close()}
        >
          <Icon name="close" />
        </button>
      </div>
    </dialog>
  )
}
