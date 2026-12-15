import type { ForecastRecord } from '../api/weather.ts'

/** The forecast for one day, grouped from the station's 12-hourly records. */
export interface ForecastDay {
  /** The day, as YYYY-MM-DD. */
  date: string
  /** The lowest tempMin among the day's records; null when none reported one. */
  tempMin: number | null
  /** The highest tempMax among the day's records; null when none reported one. */
  tempMax: number | null
  /** The midday record's weather as Belhydromet words it, e.g. "Облачно"; empty when unknown. */
  description: string
  /** Every record of the day, earliest first. */
  records: ForecastRecord[]
}

/** The UTC hour of the record whose weather stands for the day. */
const middayHour = 12

/**
 * Groups a station's records into days, earliest first. A day's low is the lowest tempMin and its
 * high the highest tempMax across every record of that day, including a partial first or last day.
 */
export function forecastDays(records: ForecastRecord[]): ForecastDay[] {
  const days = new Map<string, ForecastDay>()

  for (const record of records) {
    const at = new Date(record.date)
    const date = at.toISOString().slice(0, 10)
    let day = days.get(date)
    if (!day) {
      day = { date, tempMin: null, tempMax: null, description: '', records: [] }
      days.set(date, day)
    }
    day.records.push(record)

    if (record.tempMin != null && (day.tempMin == null || record.tempMin < day.tempMin)) {
      day.tempMin = record.tempMin
    }
    if (record.tempMax != null && (day.tempMax == null || record.tempMax > day.tempMax)) {
      day.tempMax = record.tempMax
    }
    if (at.getUTCHours() === middayHour && record.description) {
      day.description = record.description
    }
  }

  for (const day of days.values()) {
    day.records.sort((a, b) => a.date.localeCompare(b.date))
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
}
