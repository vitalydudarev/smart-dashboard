import type { ForecastRecord } from '../api/weather.ts'

/** The forecast for one day, grouped from the station's records. */
export interface ForecastDay {
  /** The day, as YYYY-MM-DD. */
  date: string
  /** The midday record's temperature; null when it reported none. */
  temp: number | null
  /** The midday record's weather as Belhydromet words it, e.g. "Облачно"; empty when unknown. */
  description: string
  /** Every record of the day, earliest first. */
  records: ForecastRecord[]
}

/** The UTC hour of the record whose temperature and weather stand for the day. */
const middayHour = 12

/**
 * Groups a station's records into days, earliest first, including a partial first or last day.
 */
export function forecastDays(records: ForecastRecord[]): ForecastDay[] {
  const days = new Map<string, ForecastDay>()

  for (const record of records) {
    const at = new Date(record.date)
    const date = at.toISOString().slice(0, 10)
    let day = days.get(date)
    if (!day) {
      day = { date, temp: null, description: '', records: [] }
      days.set(date, day)
    }
    day.records.push(record)

    if (at.getUTCHours() === middayHour) {
      day.temp = record.temp
      if (record.description) day.description = record.description
    }
  }

  for (const day of days.values()) {
    day.records.sort((a, b) => a.date.localeCompare(b.date))
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
}
