// Dates from the backend are date-only strings, which parse as UTC midnight. Formatting them in UTC
// keeps them from showing as the previous day west of Greenwich.

const fullDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' })
const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const monthYear = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })
const year = new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone: 'UTC' })

export const formatDate = (date: string | number) => fullDate.format(new Date(date))
export const formatDayMonth = (date: number) => dayMonth.format(date)
export const formatMonthYear = (date: number) => monthYear.format(date)
export const formatYear = (date: number) => year.format(date)

const weekdayDate = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
/** A date-only string as "Sun 8 Nov". */
export const formatWeekdayDate = (date: string) => weekdayDate.format(new Date(date))

const instantWeekdayDate = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
})
/** An ISO instant's date in the viewer's zone, e.g. "Sun 8 Nov". */
export const formatInstantWeekdayDate = (iso: string) => instantWeekdayDate.format(new Date(iso))

const instantTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
/** An ISO instant's time in the viewer's zone, e.g. "15:00". */
export const formatInstantTime = (iso: string) => instantTime.format(new Date(iso))

// Five significant digits reads naturally across magnitudes: 1.0842, 163.27, 0.0066716.
const rate = new Intl.NumberFormat('en-GB', { minimumSignificantDigits: 5, maximumSignificantDigits: 5 })
const rateChange = new Intl.NumberFormat('en-GB', { maximumSignificantDigits: 3, signDisplay: 'exceptZero' })
const percentChange = new Intl.NumberFormat('en-GB', {
  style: 'percent',
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
})

export const formatRate = (value: number) => rate.format(value)
export const formatRateChange = (value: number) => rateChange.format(value)
export const formatPercentChange = (ratio: number) => percentChange.format(ratio)

/** Today's date in the viewer's time zone, as YYYY-MM-DD. */
export function todayIso(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

const signedTemperature = new Intl.NumberFormat('en-GB', {
  maximumFractionDigits: 1,
  minimumFractionDigits: 1,
  // "+0.9", "-1.2"; a reading that rounds to zero shows as "0.0".
  signDisplay: 'exceptZero',
})
const humidity = new Intl.NumberFormat('en-GB', { style: 'percent', maximumFractionDigits: 0 })
// Measurement times are real instants, so unlike the date-only strings above they show in the viewer's zone.
const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

/** Degrees with their sign and one decimal, e.g. "+0.9 °C", "-1.2 °C". */
export const formatTemperature = (celsius: number) => `${signedTemperature.format(celsius)} °C`
const precipitation = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 })
export const formatPrecipitation = (mm: number) => `${precipitation.format(mm)} mm`
/** Night/day precipitation, e.g. "0/0.8 mm". */
export const formatPrecipitationPair = (night: number, day: number) =>
  `${precipitation.format(night)}/${precipitation.format(day)} mm`
/** Degrees with their sign and one decimal, e.g. "+0.9", "-1.2". */
export const formatSignedTemperature = (celsius: number) => signedTemperature.format(celsius)
export const formatHumidity = (percent: number) => humidity.format(percent / 100)
export const formatDateTime = (iso: string) => dateTime.format(new Date(iso))

const hours = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 })

/** Estimated waiting time in hours, e.g. "3 h" or "0.5 h"; a missing value shows as a dash. */
export const formatHours = (value: number | null) => (value == null ? '—' : `${hours.format(value)} h`)

const distance = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 })
const nearDistance = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 })

/** Whole kilometres, with one decimal under 10 km so nearby stations still read differently. */
export const formatDistance = (km: number) => `${(km < 10 ? nearDistance : distance).format(km)} km`

/** A length of time in seconds, e.g. "7 h 50 min" or "42 min". */
export function formatDuration(seconds: number): string {
  const totalMinutes = Math.max(0, Math.round(seconds / 60))
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours === 0) return `${minutes} min`
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`
}
