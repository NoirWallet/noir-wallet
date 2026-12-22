import { useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import dayjs from '@/lib/dayjs'
import { cn } from '@/lib/utils'
import { Popover, PopoverContent, PopoverTrigger } from './popover'
import { DateCalendar, type DateCalendarProps } from './date-calendar'

export { DateCalendar, type CalendarDayState, type DateCalendarProps } from './date-calendar'

interface DatePickerProps extends DateCalendarProps {
  ariaLabel?: string
  className?: string
  placeholder?: string
}

export function DatePicker({
  value,
  onChange,
  ariaLabel,
  maxDate = dayjs(),
  minDate = dayjs('2018-10-01'),
  className,
  placeholder,
  ...calendarProps
}: DatePickerProps) {
  const { locale, t } = useTranslation()
  const label = ariaLabel ?? t('onboarding.date')
  const date = value?.utc(true).toDate()
  const formatDate = (dateStyle: 'long' | 'medium') =>
    date?.toLocaleDateString(calendarProps.locale ?? locale, { dateStyle, timeZone: 'UTC' })
  const [open, setOpen] = useState(false)
  const popoverContent = useRef<HTMLDivElement>(null)

  const handleSelect = (date: dayjs.Dayjs) => {
    onChange(date)
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={value ? `${label}, ${formatDate('long')}` : label}
          className={cn(
            'flex items-center justify-between w-full h-[46px] px-4 rounded-xl border border-input bg-transparent text-sm transition-colors',
            'hover:border-ring focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] outline-none',
            !value && 'text-muted-foreground/50',
            className
          )}
        >
          <span>{formatDate('medium') ?? placeholder ?? t('onboarding.selectDate')}</span>
          <Icon
            icon="lucide:calendar"
            width={16}
            height={16}
            className="text-muted"
            aria-hidden="true"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={popoverContent}
        aria-label={label}
        className="z-[60] w-[280px] p-3"
        align="start"
        onOpenAutoFocus={event => {
          const activeDate = popoverContent.current?.querySelector<HTMLButtonElement>(
            '[role="grid"] button[tabindex="0"]'
          )
          if (activeDate) {
            event.preventDefault()
            activeDate.focus()
          }
        }}
      >
        <DateCalendar
          {...calendarProps}
          value={value}
          onChange={handleSelect}
          minDate={minDate}
          maxDate={maxDate}
        />
      </PopoverContent>
    </Popover>
  )
}
