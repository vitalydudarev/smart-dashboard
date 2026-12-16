import type { ForecastRecord } from '../api/weather.ts'

/** The forecast for one day, grouped from the station's records. */
export interface ForecastDay {
  /** The day, as YYYY-MM-DD. */
  date: string
  /** The midday record's weather, or the only record's when there is no midday one; empty when unknown. */
  description: string
  /** Every record of the day, earliest first. */
  records: ForecastRecord[]
}

/** The UTC hour of the record whose weather stands for the day. */
const middayHour = 12

/** Whether a forecast record is for the night or the day, in UTC model hours. */
export function temperaturePeriod(date: string): 'night' | 'day' {
  const hour = new Date(date).getUTCHours()
  return hour >= 6 && hour < 18 ? 'day' : 'night'
}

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
      day = { date, description: '', records: [] }
      days.set(date, day)
    }
    day.records.push(record)
  }

  for (const day of days.values()) {
    day.records.sort((a, b) => a.date.localeCompare(b.date))
    const midday = day.records.find((record) => new Date(record.date).getUTCHours() === middayHour)
    const representative = midday ?? day.records[day.records.length - 1]
    day.description = representative?.description ?? ''
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
}
