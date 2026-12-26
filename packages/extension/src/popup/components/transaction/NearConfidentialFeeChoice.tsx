import type { ReactNode } from 'react'
import nearLogo from '@/images/figma-near-confidential.svg'
import {
  ConfidentialFeeCoverage,
  type ConfidentialFeeCoverageProps
} from '@/popup/components/transaction/ConfidentialFeeCoverage'
import { NEAR_CONFIDENTIAL_PROVIDER_LABEL } from '@/services/confidential/near-confidential-send'

export function NearConfidentialProviderLabel({ children }: { readonly children?: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <img src={nearLogo} alt="" className="size-5 rounded" />
      {NEAR_CONFIDENTIAL_PROVIDER_LABEL}
      {children}
    </span>
  )
}

export function NearConfidentialFeeChoice({
  showProvider = true,
  ...coverage
}: ConfidentialFeeCoverageProps & { readonly showProvider?: boolean }) {
  return (
    <div className="flex flex-col gap-3">
      {showProvider ? <NearConfidentialProviderLabel /> : null}
      <ConfidentialFeeCoverage {...coverage} />
    </div>
  )
}
