import type {
  NearNamedAccountAvailability,
  NearNamedAccountError,
  NearNamedAccountPhase
} from '@/popup/components/near/near-account-ui-model'

export interface NearNamedAccountFormState {
  readonly namePrefix: string
  readonly availability: NearNamedAccountAvailability
  readonly phase: NearNamedAccountPhase
  readonly error: NearNamedAccountError | null
  readonly message: string | null
  readonly canAbandon: boolean
}

export type NearNamedAccountFormAction =
  | { readonly type: 'prefix'; readonly namePrefix: string }
  | { readonly type: 'checking' }
  | { readonly type: 'available' }
  | { readonly type: 'taken' }
  | { readonly type: 'check-unavailable' }
  | { readonly type: 'creating' }
  | { readonly type: 'confirming' }
  | { readonly type: 'idle' }
  | { readonly type: 'ended' }
  | {
      readonly type: 'failure'
      readonly error: NearNamedAccountError
      readonly message?: string | null
    }
  | { readonly type: 'resume'; readonly namePrefix: string }

const STICKY_CREATION_ERRORS = new Set<NearNamedAccountError>([
  'unavailable',
  'timeout',
  'rejected'
])

/** Create failures stay put. A later name check or an abandoned confirm must not clear them. */
export function nearNamedAccountCreationFailureSticks(
  error: NearNamedAccountError | null
): boolean {
  return error !== null && STICKY_CREATION_ERRORS.has(error)
}

export const INITIAL_NEAR_NAMED_ACCOUNT_FORM: NearNamedAccountFormState = Object.freeze({
  namePrefix: '',
  availability: 'idle',
  phase: 'idle',
  error: null,
  message: null,
  canAbandon: true
})

export function reduceNearNamedAccountForm(
  state: NearNamedAccountFormState,
  action: NearNamedAccountFormAction
): NearNamedAccountFormState {
  if (action.type === 'prefix') {
    if (state.phase !== 'idle') return state
    return {
      ...state,
      namePrefix: action.namePrefix,
      availability: 'idle',
      error: null,
      message: null
    }
  }
  if (
    state.phase !== 'idle' &&
    action.type !== 'confirming' &&
    action.type !== 'failure' &&
    action.type !== 'creating' &&
    action.type !== 'idle' &&
    action.type !== 'ended' &&
    action.type !== 'resume'
  ) {
    return state
  }
  switch (action.type) {
    case 'checking':
      if (nearNamedAccountCreationFailureSticks(state.error)) return state
      return { ...state, availability: 'checking', error: null, message: null }
    case 'available':
      if (nearNamedAccountCreationFailureSticks(state.error)) return state
      return { ...state, availability: 'available', error: null, message: null }
    case 'taken':
      return { ...state, availability: 'taken' }
    case 'check-unavailable':
      return {
        ...state,
        availability: 'idle',
        error: state.error ?? 'unavailable',
        canAbandon: true
      }
    case 'creating':
      return { ...state, phase: 'creating', error: null, message: null, canAbandon: false }
    case 'confirming':
      return { ...state, phase: 'confirming', canAbandon: false }
    case 'idle':
      return {
        ...state,
        phase: 'idle',
        availability: 'idle',
        error: null,
        message: null,
        canAbandon: true
      }
    case 'ended':
      if (nearNamedAccountCreationFailureSticks(state.error)) {
        return { ...state, phase: 'idle', canAbandon: true }
      }
      return {
        ...state,
        phase: 'idle',
        availability: 'idle',
        error: null,
        message: null,
        canAbandon: true
      }
    case 'failure':
      return {
        ...state,
        phase: 'idle',
        error: action.error,
        message: action.message ?? null,
        canAbandon: true,
        availability: action.error === 'taken' ? 'taken' : 'idle'
      }
    case 'resume':
      return {
        ...INITIAL_NEAR_NAMED_ACCOUNT_FORM,
        namePrefix: action.namePrefix,
        canAbandon: true
      }
    default:
      return state
  }
}
