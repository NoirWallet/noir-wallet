import { WALLET_LOCALES, type WalletLocale } from './locale'
import { accountMessages } from './messages/account'
import { activityMessages } from './messages/activity'
import { dappMessages } from './messages/dapp'
import { networksMessages } from './messages/networks'
import { swapMessages } from './messages/swap'
import { transportMessages } from './messages/transport'
import { onboardingMessages } from './messages/onboarding'
import { portfolioMessages } from './messages/portfolio'
import { recoveryMessages } from './messages/recovery'
import { sendMessages } from './messages/send'
import { settingsMessages } from './messages/settings'
import { commonMessages } from './messages/common'

export type MessageCatalog = Readonly<Record<string, readonly [string, string, string]>>
type MessageValues = Readonly<Record<string, string | number>>

const catalogs = {
  account: accountMessages,
  activity: activityMessages,
  dapp: dappMessages,
  networks: networksMessages,
  swap: swapMessages,
  common: commonMessages,
  transport: transportMessages,
  onboarding: onboardingMessages,
  portfolio: portfolioMessages,
  recovery: recoveryMessages,
  send: sendMessages,
  settings: settingsMessages
}

type Catalogs = typeof catalogs
export type MessageKey = {
  [Namespace in keyof Catalogs]: `${Namespace}.${keyof Catalogs[Namespace] & string}`
}[keyof Catalogs]
export type Translator = (key: MessageKey, values?: MessageValues) => string

const messages: MessageCatalog = Object.fromEntries(
  Object.entries(catalogs).flatMap(([namespace, catalog]) =>
    Object.entries(catalog).map(
      ([key, translations]) => [`${namespace}.${key}`, translations] as const
    )
  )
)

export function createTranslator(locale: WalletLocale): Translator {
  const index = WALLET_LOCALES.indexOf(locale)
  return (key, values) => {
    const text = messages[key][index] || messages[key][0]
    if (!values) return text
    return text.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
      Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : placeholder
    )
  }
}

export const english = createTranslator('en')
