import { Icon } from '@iconify/react'
import { PageHeader } from '../../components/common/PageHeader'
import {
  useSettingsStore,
  AUTO_LOCK_OPTIONS,
  TASK_PAUSE_AFTER_OPTIONS
} from '@/store/settings-store'
import { useEffect, useState } from 'react'
import { useLocalePreference, useTranslation } from '@/i18n'
import { parseLocalePreference, type LocalePreference } from '@/i18n/locale'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/popup/components/ui/dropdown-menu'
import { taskWalletsEnabled } from '@/popup/hooks/useTaskWallets'
import { useHasTasks } from '@/popup/hooks/useHasTasks'

export function General() {
  const { autoLockMs, setAutoLockMs, taskPauseAfterMs, setTaskPauseAfterMs, loadSettings } =
    useSettingsStore()
  // Like the other task settings, this shows only for an account that has had a task.
  const hasTasks = useHasTasks(taskWalletsEnabled)
  const { locale, t } = useTranslation()
  const { preference, setPreference } = useLocalePreference()
  const [savingLanguage, setSavingLanguage] = useState(false)
  const [languageSaveFailed, setLanguageSaveFailed] = useState(false)

  useEffect(() => {
    loadSettings()
  }, [loadSettings])

  const themes = ['light', 'dark', 'system'] as const
  const languageLabels: Record<LocalePreference, string> = {
    browser: t('settings.followBrowser'),
    en: 'English',
    ko: '한국어',
    'zh-TW': '繁體中文'
  }
  const minutes = new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: 'minute',
    unitDisplay: 'long'
  })
  const hours = new Intl.NumberFormat(locale, { style: 'unit', unit: 'hour', unitDisplay: 'long' })
  const formatDuration = (durationMs: number) =>
    durationMs >= 3_600_000
      ? hours.format(durationMs / 3_600_000)
      : minutes.format(durationMs / 60_000)

  const changeLanguage = async (value: string) => {
    const nextPreference = parseLocalePreference(value)
    if (savingLanguage || nextPreference === preference) return
    setSavingLanguage(true)
    setLanguageSaveFailed(false)
    try {
      await setPreference(nextPreference)
    } catch {
      setLanguageSaveFailed(true)
    } finally {
      setSavingLanguage(false)
    }
  }

  return (
    <div className="page-container">
      <PageHeader title={t('settings.general')} showBack />

      <div className="page-content space-y-6">
        <div>
          <label className="block text-sm text-muted mb-3">{t('settings.autoLock')}</label>
          <div className="grid grid-cols-3 gap-2">
            {AUTO_LOCK_OPTIONS.map(option => (
              <button
                key={option.value}
                onClick={() => setAutoLockMs(option.value)}
                className={`px-3 py-3 rounded-xl border transition-colors ${
                  autoLockMs === option.value
                    ? 'border-primary bg-primary/10 text-white'
                    : 'border-white/10 bg-card text-muted hover:bg-white/5'
                }`}
              >
                <span className="text-sm">{formatDuration(option.value)}</span>
              </button>
            ))}
          </div>
        </div>

        {hasTasks && (
          <div>
            <label className="block text-sm text-muted mb-3">{t('settings.taskPauseAfter')}</label>
            <div className="grid grid-cols-3 gap-2">
              {TASK_PAUSE_AFTER_OPTIONS.map(option => (
                <button
                  key={option.value}
                  onClick={() => setTaskPauseAfterMs(option.value)}
                  className={`px-3 py-3 rounded-xl border transition-colors ${
                    taskPauseAfterMs === option.value
                      ? 'border-primary bg-primary/10 text-white'
                      : 'border-white/10 bg-card text-muted hover:bg-white/5'
                  }`}
                >
                  <span className="text-sm">{formatDuration(option.value)}</span>
                </button>
              ))}
            </div>
            <p className="text-xs text-muted mt-2">{t('settings.taskPauseDescription')}</p>
          </div>
        )}

        <div>
          <label className="block text-sm text-muted mb-3">{t('settings.theme')}</label>
          <div className="flex gap-2">
            {themes.map(theme => (
              <button
                key={theme}
                disabled
                className={`flex-1 px-4 py-3 rounded-xl border transition-colors ${
                  theme === 'dark'
                    ? 'border-primary bg-primary/10 text-white'
                    : 'border-white/10 bg-card text-muted'
                } opacity-50 cursor-not-allowed`}
              >
                <span className="text-sm">{t(`settings.${theme}`)}</span>
              </button>
            ))}
          </div>
        </div>

        <div>
          <label
            id="wallet-language-label"
            htmlFor="wallet-language"
            className="mb-3 block text-sm text-muted"
          >
            {t('settings.language')}
          </label>
          <DropdownMenu>
            <DropdownMenuTrigger
              id="wallet-language"
              disabled={savingLanguage}
              aria-labelledby="wallet-language-label wallet-language-value"
              aria-describedby={languageSaveFailed ? 'wallet-language-error' : undefined}
              className="wallet-interactive group flex w-full items-center justify-between gap-2 rounded-xl border border-white/10 bg-card p-4 text-sm text-foreground enabled:hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
            >
              <span id="wallet-language-value" className="truncate">
                {languageLabels[preference]}
              </span>
              <Icon
                icon="lucide:chevron-down"
                aria-hidden="true"
                width={16}
                className="shrink-0 text-muted group-data-[state=open]:rotate-180"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              aria-label={t('settings.language')}
              className="w-(--radix-dropdown-menu-trigger-width)"
            >
              <DropdownMenuRadioGroup value={preference} onValueChange={changeLanguage}>
                {Object.entries(languageLabels).map(([value, label]) => (
                  <DropdownMenuRadioItem key={value} value={value} className="min-h-10 pl-3">
                    {label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          {languageSaveFailed && (
            <p id="wallet-language-error" role="alert" className="mt-2 text-xs text-danger">
              {t('settings.languageSaveFailed')}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
