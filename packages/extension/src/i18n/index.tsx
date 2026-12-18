import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import {
  LOCALE_STORAGE_KEY,
  parseLocalePreference,
  readLocalePreference,
  writeLocalePreference,
  type LocalePreference,
  type WalletLocale
} from './locale'
import { createTranslator, english, type Translator } from './translator'

export type { MessageKey, Translator } from './translator'

const PreferenceContext = createContext<LocalePreference>('browser')
const TranslationContext = createContext<{ locale: WalletLocale; t: Translator }>({
  locale: 'en',
  t: english
})

export function LocaleProvider({
  initialPreference,
  browserLocale,
  children
}: {
  initialPreference: LocalePreference
  browserLocale: WalletLocale
  children: ReactNode
}) {
  const [preference, setPreference] = useState(initialPreference)
  const locale = preference === 'browser' ? browserLocale : preference
  const translation = useMemo(() => ({ locale, t: createTranslator(locale) }), [locale])

  useLayoutEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  useEffect(() => {
    let active = true
    let storageChanged = false
    const onStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      const change = changes[LOCALE_STORAGE_KEY]
      if (area === 'local' && change) {
        storageChanged = true
        setPreference(parseLocalePreference(change.newValue))
      }
    }

    chrome.storage.onChanged.addListener(onStorageChanged)
    void readLocalePreference()
      .then(stored => {
        if (active && !storageChanged) setPreference(stored)
      })
      .catch(() => {})

    return () => {
      active = false
      chrome.storage.onChanged.removeListener(onStorageChanged)
    }
  }, [])

  return (
    <PreferenceContext.Provider value={preference}>
      <TranslationContext.Provider value={translation}>{children}</TranslationContext.Provider>
    </PreferenceContext.Provider>
  )
}

export function useLocalePreference() {
  return { preference: useContext(PreferenceContext), setPreference: writeLocalePreference }
}

export function useTranslation() {
  return useContext(TranslationContext)
}
