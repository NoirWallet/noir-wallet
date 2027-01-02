import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import type {
  PrivateKeyImportChainFamily,
  PrivateKeyImportDetection
} from '@/core/keyring/application/private-key-import-detection'
import { FAMILY_OPTIONS, FAMILY_PRESENTATION, familyPresentation } from '../utils/families'

export function FamilyCard({
  detection,
  familyOverride,
  chainFamily,
  networkMode,
  showFamilyPicker,
  onTogglePicker,
  onChooseFamily
}: {
  readonly detection: PrivateKeyImportDetection | null
  readonly familyOverride: PrivateKeyImportChainFamily | null
  readonly chainFamily: PrivateKeyImportChainFamily | null
  readonly networkMode: 'mainnet' | 'testnet'
  readonly showFamilyPicker: boolean
  readonly onTogglePicker: () => void
  readonly onChooseFamily: (family: PrivateKeyImportChainFamily) => void
}) {
  const { t } = useTranslation()
  const presentation = familyPresentation(chainFamily)

  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/5">
          <Icon icon={presentation?.icon ?? 'lucide:circle-help'} width={24} height={24} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted">
            {detection && !familyOverride ? t('account.detectedNetwork') : t('account.importAs')}
          </p>
          <p className="font-medium">{presentation?.label ?? t('account.networkNotDetected')}</p>
          <p className="truncate text-xs text-muted">
            {chainFamily === 'near' && networkMode === 'mainnet'
              ? 'NEAR Mainnet'
              : t(presentation?.description ?? 'account.chooseKeyNetwork')}
          </p>
        </div>
        <button type="button" onClick={onTogglePicker} className="text-sm font-medium text-primary">
          {t('account.change')}
        </button>
      </div>
      {detection?.ambiguous && !familyOverride && (
        <p className="mt-3 text-xs leading-4 text-muted">
          {detection.format === 'solana-base58'
            ? 'This Base58 private key can also belong to NEAR. Confirm the network before importing.'
            : t('account.ambiguousKey')}
        </p>
      )}
      {showFamilyPicker && (
        <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border pt-3">
          {FAMILY_OPTIONS.map(({ family, enabled }) => (
            <button
              key={family}
              type="button"
              disabled={!enabled}
              onClick={() => onChooseFamily(family)}
              className={`rounded-xl border px-3 py-2.5 text-sm disabled:cursor-default ${
                chainFamily === family
                  ? 'border-primary/70 bg-primary/10'
                  : 'border-border bg-background'
              } ${enabled ? 'disabled:opacity-50' : 'text-muted disabled:opacity-100'}`}
            >
              {FAMILY_PRESENTATION[family].label}
              {!enabled && (
                <span className="block text-[10px] text-muted">{t('common.comingSoon')}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
