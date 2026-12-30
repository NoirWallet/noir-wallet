const PREP_ATTACHMENT_WINDOW_MS = 30_000
const WRAPPED_NEAR_ACCOUNT = 'wrap.near'
const MAX_ATTACHED_PREP_SEGMENTS = 31

export interface NearActivityLeg {
  readonly transactionId: string | null
  readonly receiptId: string
  readonly methodName: string | null
  readonly transferType: string | null
  readonly signerId: string | null
  readonly direction: 'incoming' | 'outgoing'
  readonly amountRaw: string
  readonly assetReference: 'native' | string | null
  readonly otherAccountId: string
  readonly timestamp: number
  readonly blockHeight: number
  readonly transferIndex: number
}

export type NearAttachedPrep =
  | {
      readonly kind: 'near-deposit'
      readonly transactionHash: string
      readonly blockHeight: number
      readonly timestamp: number
      readonly amountRaw: string
    }
  | {
      readonly kind: 'storage-deposit'
      readonly transactionHash: string
      readonly blockHeight: number
      readonly timestamp: number
    }

export type NearActivityGroup =
  | {
      readonly kind: 'transfer'
      readonly leg: NearActivityLeg
    }
  | {
      readonly kind: 'swap'
      readonly transactionHash: string
      readonly outgoing: NearActivityLeg
      readonly incoming: NearActivityLeg
      readonly attached: readonly NearAttachedPrep[]
      readonly timestamp: number
      readonly blockHeight: number
    }
  | {
      readonly kind: 'storage-deposit'
      readonly transactionHash: string
      readonly recipientAccountId: string
      readonly timestamp: number
      readonly blockHeight: number
    }
  | {
      readonly kind: 'interaction'
      readonly transactionHash: string
      readonly counterpartyAccountId: string
      readonly timestamp: number
      readonly blockHeight: number
    }

type ClassifiedGroup =
  | {
      readonly kind: 'swap'
      readonly hash: string
      readonly outgoing: NearActivityLeg
      readonly incoming: NearActivityLeg
      readonly signerId: string | null
      readonly timestamp: number
      readonly blockHeight: number
    }
  | {
      readonly kind: 'near-deposit'
      readonly hash: string
      readonly leg: NearActivityLeg
      readonly timestamp: number
    }
  | {
      readonly kind: 'storage-deposit'
      readonly hash: string
      readonly deposits: readonly NearActivityLeg[]
      readonly signerId: string | null
      readonly timestamp: number
      readonly blockHeight: number
      readonly recipientAccountId: string
    }
  | {
      readonly kind: 'transfer'
      readonly leg: NearActivityLeg
    }
  | {
      readonly kind: 'interaction'
      readonly hash: string
      readonly counterpartyAccountId: string
      readonly timestamp: number
      readonly blockHeight: number
    }

export function nearActivityGroupKey(leg: NearActivityLeg): string {
  return leg.transactionId ?? leg.receiptId
}

export function groupNearActivityLegs(
  legs: readonly NearActivityLeg[]
): readonly NearActivityGroup[] {
  const grouped = new Map<string, NearActivityLeg[]>()
  for (const leg of legs) {
    const key = nearActivityGroupKey(leg)
    const current = grouped.get(key)
    if (current) current.push(leg)
    else grouped.set(key, [leg])
  }
  const classified = [...grouped.entries()].map(([hash, groupLegs]) => classify(hash, groupLegs))
  return Object.freeze(attachPrep(classified))
}

function classify(hash: string, legs: readonly NearActivityLeg[]): ClassifiedGroup {
  const ordered = [...legs].sort(
    (left, right) => left.transferIndex - right.transferIndex || left.timestamp - right.timestamp
  )
  const timestamp = Math.min(...ordered.map(leg => leg.timestamp))
  const blockHeight = ordered[0]?.blockHeight ?? 0
  const swap =
    swapPair(ordered) ?? directWrap(ordered) ?? directUnwrap(ordered) ?? netTokenSwap(ordered)
  if (swap) {
    return Object.freeze({
      kind: 'swap',
      hash,
      outgoing: swap.outgoing,
      incoming: swap.incoming,
      signerId: swap.outgoing.signerId,
      timestamp: swap.outgoing.timestamp,
      blockHeight: swap.outgoing.blockHeight
    })
  }
  const deposit = nearDepositLeg(ordered)
  if (deposit) {
    return Object.freeze({
      kind: 'near-deposit',
      hash,
      leg: deposit,
      timestamp: deposit.timestamp
    })
  }
  const storage = storageDepositLegs(ordered)
  if (storage) {
    return Object.freeze({
      kind: 'storage-deposit',
      hash,
      deposits: Object.freeze(storage),
      signerId: sharedSigner(storage),
      timestamp: Math.min(...storage.map(leg => leg.timestamp)),
      blockHeight: storage[0].blockHeight,
      recipientAccountId: storage[0].otherAccountId
    })
  }
  const token = soleTokenLeg(ordered)
  if (token) return Object.freeze({ kind: 'transfer', leg: token })
  if (ordered.length === 1) {
    return Object.freeze({ kind: 'transfer', leg: ordered[0] })
  }
  return Object.freeze({
    kind: 'interaction',
    hash,
    counterpartyAccountId: ordered[0].otherAccountId,
    timestamp,
    blockHeight
  })
}

function swapPair(
  legs: readonly NearActivityLeg[]
): { readonly outgoing: NearActivityLeg; readonly incoming: NearActivityLeg } | null {
  const outgoing = legs.filter(
    leg => leg.direction === 'outgoing' && leg.methodName === 'ft_transfer_call'
  )
  const incoming = legs.filter(
    leg => leg.direction === 'incoming' && leg.methodName === 'ft_transfer'
  )
  if (outgoing.length !== 1 || incoming.length !== 1) return null
  if (outgoing[0].assetReference === incoming[0].assetReference) return null
  return { outgoing: outgoing[0], incoming: incoming[0] }
}

function syntheticLeg(
  leg: NearActivityLeg,
  patch: Partial<Pick<NearActivityLeg, 'direction' | 'assetReference' | 'amountRaw' | 'methodName'>>
): NearActivityLeg {
  return Object.freeze({
    ...leg,
    methodName: null,
    ...patch
  })
}

function tokenLegs(legs: readonly NearActivityLeg[]): readonly NearActivityLeg[] {
  return legs.filter(leg => leg.assetReference !== null && leg.assetReference !== 'native')
}

function directWrap(
  legs: readonly NearActivityLeg[]
): { readonly outgoing: NearActivityLeg; readonly incoming: NearActivityLeg } | null {
  const deposits = legs.filter(
    leg =>
      leg.direction === 'outgoing' &&
      leg.methodName === 'near_deposit' &&
      leg.assetReference === 'native'
  )
  const storage = legs.filter(
    leg => leg.direction === 'outgoing' && leg.methodName === 'storage_deposit'
  )
  if (deposits.length !== 1 || storage.length === 0) return null
  const consumed = new Set<NearActivityLeg>([deposits[0], ...storage])
  if (
    !legs.every(
      leg => consumed.has(leg) || (leg.direction === 'incoming' && leg.assetReference === 'native')
    )
  ) {
    return null
  }
  return {
    outgoing: deposits[0],
    incoming: syntheticLeg(deposits[0], {
      direction: 'incoming',
      assetReference: WRAPPED_NEAR_ACCOUNT
    })
  }
}

function directUnwrap(
  legs: readonly NearActivityLeg[]
): { readonly outgoing: NearActivityLeg; readonly incoming: NearActivityLeg } | null {
  const withdrawals = legs.filter(
    leg =>
      leg.direction === 'incoming' &&
      leg.methodName === 'near_withdraw' &&
      leg.assetReference === 'native' &&
      leg.otherAccountId === WRAPPED_NEAR_ACCOUNT
  )
  if (withdrawals.length !== 1) return null
  const withdrawal = withdrawals[0]
  const wrappedOut = tokenLegs(legs).filter(
    leg =>
      leg.direction === 'outgoing' &&
      leg.assetReference === WRAPPED_NEAR_ACCOUNT &&
      leg.amountRaw === withdrawal.amountRaw
  )
  const tokens = tokenLegs(legs)
  if (wrappedOut.length === 1 && tokens.length === 1) {
    return { outgoing: wrappedOut[0], incoming: withdrawal }
  }
  if (tokens.length === 0 && legs.every(leg => leg.assetReference === 'native')) {
    return {
      outgoing: syntheticLeg(withdrawal, {
        direction: 'outgoing',
        assetReference: WRAPPED_NEAR_ACCOUNT,
        methodName: 'near_withdraw'
      }),
      incoming: withdrawal
    }
  }
  return null
}

function netTokenSwap(
  legs: readonly NearActivityLeg[]
): { readonly outgoing: NearActivityLeg; readonly incoming: NearActivityLeg } | null {
  const nets = new Map<
    string,
    { amount: bigint; outgoing?: NearActivityLeg; incoming?: NearActivityLeg }
  >()
  for (const leg of tokenLegs(legs)) {
    if (leg.assetReference === null) continue
    const current = nets.get(leg.assetReference) ?? { amount: 0n }
    const amount = BigInt(leg.amountRaw)
    if (leg.direction === 'outgoing') {
      current.amount -= amount
      current.outgoing = leg
    } else {
      current.amount += amount
      current.incoming = leg
    }
    nets.set(leg.assetReference, current)
  }
  const active = [...nets.entries()].filter(([, net]) => net.amount !== 0n)
  if (active.length !== 2) return null
  const spent = active.find(([, net]) => net.amount < 0n)
  const received = active.find(([, net]) => net.amount > 0n)
  if (!spent || !received) return null
  const [spentAsset, spentNet] = spent
  const [receivedAsset, receivedNet] = received
  const outgoingBase = spentNet.outgoing ?? spentNet.incoming
  const incomingBase = receivedNet.incoming ?? receivedNet.outgoing
  if (!outgoingBase || !incomingBase) return null
  return {
    outgoing: syntheticLeg(outgoingBase, {
      direction: 'outgoing',
      assetReference: spentAsset,
      amountRaw: (-spentNet.amount).toString()
    }),
    incoming: syntheticLeg(incomingBase, {
      direction: 'incoming',
      assetReference: receivedAsset,
      amountRaw: receivedNet.amount.toString()
    })
  }
}

function soleTokenLeg(legs: readonly NearActivityLeg[]): NearActivityLeg | null {
  const tokens = tokenLegs(legs)
  if (tokens.length !== 1) return null
  const natives = legs.filter(leg => leg.assetReference === 'native')
  if (natives.length + 1 !== legs.length) return null
  if (
    natives.some(leg => leg.methodName === 'near_deposit' || leg.methodName === 'near_withdraw')
  ) {
    return null
  }
  return tokens[0]
}

function nearDepositLeg(legs: readonly NearActivityLeg[]): NearActivityLeg | null {
  if (legs.length !== 1) return null
  const leg = legs[0]
  if (
    leg.direction === 'outgoing' &&
    leg.methodName === 'near_deposit' &&
    leg.assetReference === 'native'
  ) {
    return leg
  }
  return null
}

function storageDepositLegs(legs: readonly NearActivityLeg[]): readonly NearActivityLeg[] | null {
  const deposits = legs.filter(
    leg => leg.direction === 'outgoing' && leg.methodName === 'storage_deposit'
  )
  const refunds = legs.filter(
    leg => leg.direction === 'incoming' && leg.assetReference === 'native'
  )
  if (deposits.length === 0 || refunds.length === 0) return null
  if (deposits.length + refunds.length !== legs.length) return null
  return deposits
}

function sharedSigner(legs: readonly NearActivityLeg[]): string | null {
  const signer = legs[0]?.signerId ?? null
  if (signer === null) return null
  return legs.every(leg => leg.signerId === signer) ? signer : null
}

function attachPrep(groups: readonly ClassifiedGroup[]): readonly NearActivityGroup[] {
  const swaps = groups.filter(group => group.kind === 'swap')
  const attachedBySwap = new Map<string, NearAttachedPrep[]>()
  const consumed = new Set<string>()
  const preps = groups
    .filter(group => group.kind === 'near-deposit' || group.kind === 'storage-deposit')
    .sort((left, right) => right.timestamp - left.timestamp || left.hash.localeCompare(right.hash))

  for (const prep of preps) {
    const next = swaps
      .filter(swap => swap.timestamp >= prep.timestamp)
      .sort(
        (left, right) => left.timestamp - right.timestamp || left.hash.localeCompare(right.hash)
      )[0]
    if (!next) continue
    const delta = next.timestamp - prep.timestamp
    if (delta < 0 || delta > PREP_ATTACHMENT_WINDOW_MS) continue
    if (!signersMatch(prep, next.signerId)) continue
    if (!prepMatchesSwap(prep, next)) continue
    const attached = attachedBySwap.get(next.hash) ?? []
    if (attached.length >= MAX_ATTACHED_PREP_SEGMENTS) continue
    attached.push(toAttachment(prep))
    attachedBySwap.set(next.hash, attached)
    consumed.add(prep.hash)
  }

  const grouped: NearActivityGroup[] = []
  for (const group of groups) {
    if (group.kind === 'near-deposit' || group.kind === 'storage-deposit') {
      if (consumed.has(group.hash)) continue
      if (group.kind === 'near-deposit') {
        grouped.push(
          Object.freeze({
            kind: 'swap',
            transactionHash: group.hash,
            outgoing: group.leg,
            incoming: syntheticLeg(group.leg, {
              direction: 'incoming',
              assetReference: WRAPPED_NEAR_ACCOUNT
            }),
            attached: Object.freeze([]),
            timestamp: group.timestamp,
            blockHeight: group.leg.blockHeight
          })
        )
        continue
      }
      grouped.push(
        Object.freeze({
          kind: 'storage-deposit',
          transactionHash: group.hash,
          recipientAccountId: group.recipientAccountId,
          timestamp: group.timestamp,
          blockHeight: group.blockHeight
        })
      )
      continue
    }
    if (group.kind === 'swap') {
      const attached = [...(attachedBySwap.get(group.hash) ?? [])].sort(
        (left, right) =>
          left.timestamp - right.timestamp ||
          left.transactionHash.localeCompare(right.transactionHash)
      )
      grouped.push(
        Object.freeze({
          kind: 'swap',
          transactionHash: group.hash,
          outgoing: group.outgoing,
          incoming: group.incoming,
          attached: Object.freeze(attached),
          timestamp: group.timestamp,
          blockHeight: group.blockHeight
        })
      )
      continue
    }
    if (group.kind === 'transfer') {
      grouped.push(group)
      continue
    }
    grouped.push(
      Object.freeze({
        kind: 'interaction',
        transactionHash: group.hash,
        counterpartyAccountId: group.counterpartyAccountId,
        timestamp: group.timestamp,
        blockHeight: group.blockHeight
      })
    )
  }
  return grouped
}

function signersMatch(
  prep: Extract<ClassifiedGroup, { readonly kind: 'near-deposit' | 'storage-deposit' }>,
  swapSignerId: string | null
): boolean {
  const signerId = prep.kind === 'near-deposit' ? prep.leg.signerId : prep.signerId
  return signerId !== null && signerId === swapSignerId
}

function prepMatchesSwap(
  prep: Extract<ClassifiedGroup, { readonly kind: 'near-deposit' | 'storage-deposit' }>,
  swap: Extract<ClassifiedGroup, { readonly kind: 'swap' }>
): boolean {
  if (prep.kind === 'near-deposit') {
    return (
      swap.outgoing.assetReference === WRAPPED_NEAR_ACCOUNT &&
      prep.leg.amountRaw === swap.outgoing.amountRaw
    )
  }
  const allowed = new Set<string>([WRAPPED_NEAR_ACCOUNT])
  if (isTokenAccount(swap.outgoing.assetReference)) allowed.add(swap.outgoing.assetReference)
  if (isTokenAccount(swap.incoming.assetReference)) allowed.add(swap.incoming.assetReference)
  return prep.deposits.every(deposit => allowed.has(deposit.otherAccountId))
}

function isTokenAccount(reference: NearActivityLeg['assetReference']): reference is string {
  return typeof reference === 'string' && reference !== 'native'
}

function toAttachment(
  prep: Extract<ClassifiedGroup, { readonly kind: 'near-deposit' | 'storage-deposit' }>
): NearAttachedPrep {
  if (prep.kind === 'near-deposit') {
    return Object.freeze({
      kind: 'near-deposit',
      transactionHash: prep.hash,
      blockHeight: prep.leg.blockHeight,
      timestamp: prep.timestamp,
      amountRaw: prep.leg.amountRaw
    })
  }
  return Object.freeze({
    kind: 'storage-deposit',
    transactionHash: prep.hash,
    blockHeight: prep.blockHeight,
    timestamp: prep.timestamp
  })
}
