import { useEffect, useRef, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { formatDate, formatMonthYear, formatWeekdayDate } from '../../utils/format.ts'
import './DatePicker.scss'

interface DatePickerProps {
  /** Accessible name prefix, e.g. "Date". */
  label: string
  /** The selected date as YYYY-MM-DD. */
  value: string
  /** The latest selectable date as YYYY-MM-DD; later days are disabled. */
  max: string
  /** Today's date as YYYY-MM-DD, marked in the calendar. */
  today: string
  onChange: (date: string) => void
}

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] as const

const pad = (n: number) => String(n).padStart(2, '0')

function toIso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad(month + 1)}-${pad(day)}`
}

function addDays(iso: string, delta: number): string {
  const [year, month, day] = iso.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + delta))
  return toIso(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

/** The first day of iso's month as a UTC timestamp, for month arithmetic. */
function monthStart(iso: string): number {
  const [year, month] = iso.split('-').map(Number)
  return Date.UTC(year, month - 1, 1)
}

/**
 * A date selector styled with the app's tokens: a button showing the selected date that opens a
 * one-month calendar. Days after `max` are disabled. Arrow keys move between days, Escape closes.
 */
function DatePicker({ label, value, max, today, onChange }: DatePickerProps) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(() => monthStart(value))
  const [focusIso, setFocusIso] = useState(value)
  const [focusRequest, setFocusRequest] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dayRefs = useRef(new Map<string, HTMLButtonElement>())

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  // Move focus to the requested day once it has rendered (on open and on arrow-key navigation).
  useEffect(() => {
    if (open && focusRequest > 0) dayRefs.current.get(focusIso)?.focus()
  }, [open, focusRequest, focusIso])

  const openCalendar = () => {
    setView(monthStart(value))
    setFocusIso(value)
    setFocusRequest((request) => request + 1)
    setOpen(true)
  }

  const closeCalendar = (returnFocus: boolean) => {
    setOpen(false)
    if (returnFocus) triggerRef.current?.focus()
  }

  const select = (iso: string) => {
    onChange(iso)
    closeCalendar(true)
  }

  const focusDay = (iso: string) => {
    setFocusIso(iso)
    setView(monthStart(iso))
    setFocusRequest((request) => request + 1)
  }

  const onGridKeyDown = (event: React.KeyboardEvent) => {
    const deltas: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    }
    const delta = deltas[event.key]
    const iso = (event.target as HTMLElement).dataset.iso
    if (delta === undefined || !iso) return
    event.preventDefault()
    const next = addDays(iso, delta)
    if (next <= max) focusDay(next)
  }

  const viewDate = new Date(view)
  const viewYear = viewDate.getUTCFullYear()
  const viewMonth = viewDate.getUTCMonth()
  // Monday-first offset of the 1st, then the month's days, padded to whole weeks.
  const leadingBlanks = (viewDate.getUTCDay() + 6) % 7
  const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate()
  const cells: (string | null)[] = [
    ...Array.from({ length: leadingBlanks }, () => null),
    ...Array.from({ length: daysInMonth }, (_, index) => toIso(viewYear, viewMonth, index + 1)),
  ]
  while (cells.length % 7 !== 0) cells.push(null)

  const atMaxMonth = view >= monthStart(max)

  return (
    <div className="date-picker" ref={rootRef}>
      <button
        type="button"
        className="date-picker-trigger"
        ref={triggerRef}
        aria-label={`${label}: ${formatDate(value)}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? closeCalendar(false) : openCalendar())}
      >
        <span className="date-picker-value">{formatDate(value)}</span>
        <CalendarDays className="date-picker-icon" size={16} aria-hidden="true" />
      </button>

      {open && (
        <div className="date-picker-popup" role="dialog" aria-label={`${label}: choose a date`}>
          <div className="date-picker-head">
            <button
              type="button"
              className="date-picker-nav"
              aria-label="Previous month"
              onClick={() => setView(Date.UTC(viewYear, viewMonth - 1, 1))}
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <span className="date-picker-title">{formatMonthYear(view)}</span>
            <button
              type="button"
              className="date-picker-nav"
              aria-label="Next month"
              disabled={atMaxMonth}
              onClick={() => setView(Date.UTC(viewYear, viewMonth + 1, 1))}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="date-picker-grid" onKeyDown={onGridKeyDown}>
            {WEEKDAYS.map((weekday) => (
              <span key={weekday} className="date-picker-weekday" aria-hidden="true">
                {weekday}
              </span>
            ))}
            {cells.map((iso, index) =>
              iso === null ? (
                <span key={`blank-${index}`} />
              ) : (
                <button
                  key={iso}
                  type="button"
                  ref={(element) => {
                    if (element) dayRefs.current.set(iso, element)
                    else dayRefs.current.delete(iso)
                  }}
                  data-iso={iso}
                  className={
                    'date-picker-day' +
                    (iso === value ? ' date-picker-day--selected' : '') +
                    (iso === today && iso !== value ? ' date-picker-day--today' : '')
                  }
                  aria-label={formatWeekdayDate(iso)}
                  aria-current={iso === today ? 'date' : undefined}
                  aria-pressed={iso === value}
                  disabled={iso > max}
                  tabIndex={iso === focusIso ? 0 : -1}
                  onClick={() => select(iso)}
                >
                  {Number(iso.slice(8))}
                </button>
              ),
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default DatePicker
