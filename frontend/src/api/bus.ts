import type { RateSource } from './rates.ts'
import { getJson } from './rates.ts'

/** One scheduled departure from the Minsk bus station. */
export interface BusDeparture {
  /** The route number, e.g. "300Э"; empty when the route has none. */
  number: string
  /** The route itself, from and to, e.g. "МИНСК АВ-НАЦ АЭРОПОРТ МИНС". */
  route: string
  /** The departure time in Minsk, as HH:MM. */
  time: string
  /** The departure as an ISO 8601 instant. */
  departsAt: string
  /** Whether the departure time has passed. Routes that leave the board stay for an hour. */
  past: boolean
  /** Tickets left; null when the board does not say. */
  tickets: number | null
  /** The departure platform. */
  platform: string
}

export interface BusSchedule {
  /** Today's departures, soonest first. */
  departures: BusDeparture[]
  /** When the backend fetched the board from Minsktrans. */
  updatedAt: string
  source: RateSource
}

/** Today's departures from the Minsk bus station. The backend refreshes them at most every 30 minutes. */
export function fetchBusSchedule(signal?: AbortSignal): Promise<BusSchedule> {
  return getJson('/api/bus/schedule', {}, signal)
}
