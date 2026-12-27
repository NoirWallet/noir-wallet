import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@/lib/bytes'
import type { FourMemeDirection } from '@/core/dapp/four-meme/params'

export interface FourMemeUnsignedTx {
  readonly to: string
  readonly data: string
  readonly value: string
  readonly from?: string
}

export interface FourMemeMcaBuild {
  readonly required: boolean
  readonly messageToSign?: string
  readonly typedDataJson?: string
  readonly feeAmount?: string
  readonly feeTokenId?: string
  readonly identityKey?: string
}

export interface FourMemeDigestBuild {
  readonly quoteId: string
  readonly direction: FourMemeDirection
  readonly referenceId: string
  readonly amount: string
  readonly mca?: FourMemeMcaBuild
  readonly approve?: FourMemeUnsignedTx
  readonly transaction?: FourMemeUnsignedTx
  readonly typedDataJson?: string
  readonly omniTradeMessage?: string
  readonly zcashTransfer?: {
    readonly to: string
    readonly amount: string
  }
}

export interface FourMemeBuild extends FourMemeDigestBuild {
  readonly digest: string
}

/** Canonical SHA-256 of the unsigned build. Wallet and SDK must hash the same field order. */
export function fourMemeBuildDigest(build: FourMemeDigestBuild): string {
  return bytesToHex(
    sha256(
      new TextEncoder().encode(
        JSON.stringify({
          quoteId: build.quoteId,
          direction: build.direction,
          referenceId: build.referenceId,
          amount: build.amount,
          mca: build.mca ?? null,
          approve: build.approve ?? null,
          transaction: build.transaction ?? null,
          typedDataJson: build.typedDataJson ?? null,
          omniTradeMessage: build.omniTradeMessage ?? null,
          zcashTransfer: build.zcashTransfer ?? null
        })
      )
    )
  )
}
