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
  | { readonly type: 'failure'; readonly error: NearNamedAccountError }
  | { readonly type: 'resume'; readonly namePrefix: string }

export const INITIAL_NEAR_NAMED_ACCOUNT_FORM: NearNamedAccountFormState = Object.freeze({
  namePrefix: '',
  availability: 'idle',
  phase: 'idle',
  error: null,
  canAbandon: true
})

export function reduceNearNamedAccountForm(
  state: NearNamedAccountFormState,
  action: NearNamedAccountFormAction
): NearNamedAccountFormState {
  if (action.type === 'prefix') {
    if (state.phase !== 'idle') return state
    return { ...state, namePrefix: action.namePrefix, availability: 'idle', error: null }
  }
  if (
    state.phase !== 'idle' &&
    action.type !== 'confirming' &&
    action.type !== 'failure' &&
    action.type !== 'creating' &&
    action.type !== 'idle' &&
    action.type !== 'resume'
  ) {
    return state
  }
  switch (action.type) {
    case 'checking':
      return { ...state, availability: 'checking', error: null }
    case 'available':
      return { ...state, availability: 'available', error: null }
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
      return { ...state, phase: 'creating', error: null, canAbandon: false }
    case 'confirming':
      return { ...state, phase: 'confirming', canAbandon: false }
    case 'idle':
      return {
        ...state,
        phase: 'idle',
        availability: 'idle',
        error: null,
        canAbandon: true
      }
    case 'failure':
      return {
        ...state,
        phase: 'idle',
        error: action.error,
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
