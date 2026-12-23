import { MOBILE_APP_PLANNED } from './content'
import { Icon } from './Icon'

/**
 * The mobile and desktop apps, which are not out yet: two greyed-out buttons beside Install,
 * tagged with their date, or Soon like the upcoming privacy providers.
 */
export function AppsComingSoon() {
  return (
    <>
      <button type="button" className="btn btn-ghost btn-soon" disabled>
        <Icon name="mobile" />
        Mobile
        <em>{MOBILE_APP_PLANNED}</em>
      </button>
      <button type="button" className="btn btn-ghost btn-soon" disabled>
        <Icon name="desktop" />
        Desktop
        <em>Soon</em>
      </button>
    </>
  )
}
