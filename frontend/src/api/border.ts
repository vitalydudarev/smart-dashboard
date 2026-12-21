import type { RateSource } from './rates.ts'
import { getJson } from './rates.ts'

/** How many vehicles were waiting to leave Belarus at one time of day. */
export interface BorderQueueRecord {
  /** The record's time in Minsk, as HH:MM. */
  time: string
  /** Trucks waiting; null when the archive has no count for the category. */
  trucks: number | null
  /** Passenger cars waiting; null when the archive has no count for the category. */
  cars: number | null
  /** Buses waiting; null when the archive has no count for the category. */
  buses: number | null
}

export interface BorderQueues {
  /** The crossing point's key, e.g. "brest". */
  point: string
  /** The day the records are for, as YYYY-MM-DD. */
  date: string
  /** Earliest first; times are in Minsk. */
  records: BorderQueueRecord[]
  /** When the backend last fetched the archive. */
  updatedAt: string
  source: RateSource
}

/** The queues at one crossing point for a day, or today in Minsk when no date is given. */
export function fetchBorderQueues(point: string, signal?: AbortSignal, date?: string): Promise<BorderQueues> {
  return getJson('/api/border/queues', date ? { point, date } : { point }, signal)
}
