import { forwardRef, type ComponentPropsWithoutRef } from 'react'
import { isAmountDraft } from '@/lib/number-format'
import type { Input } from './input'

type AmountInputProps = Omit<
  ComponentPropsWithoutRef<typeof Input>,
  'type' | 'inputMode' | 'value' | 'defaultValue' | 'onChange'
> & {
  as?: typeof Input
  value: string
  decimals?: number
  onValueChange: (value: string) => void
}

export const AmountInput = forwardRef<HTMLInputElement, AmountInputProps>(function AmountInput(
  { as: Field = 'input', value, decimals, maxLength, onValueChange, ...props },
  ref
) {
  return (
    <Field
      {...props}
      ref={ref}
      type="text"
      inputMode={decimals === 0 ? 'numeric' : 'decimal'}
      value={value}
      aria-invalid={!isAmountDraft(value, decimals, maxLength) || props['aria-invalid']}
      onChange={event => {
        const input = event.currentTarget
        const raw = input.value
        if (raw.startsWith('.') && isAmountDraft(`0${raw}`, decimals, maxLength)) {
          const caret = (input.selectionStart ?? raw.length) + 1
          input.value = `0${raw}`
          input.setSelectionRange(caret, caret)
        }
        onValueChange(input.value)
      }}
    />
  )
})
