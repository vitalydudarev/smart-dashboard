import { useEffect, useState } from 'react'
import { type BusDeparture, type BusSchedule, fetchBusSchedule } from '../api/bus.ts'

export type BusScheduleState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'loaded'; data: BusSchedule }

/** The board changes as tickets sell; the backend caches it for 30 minutes too. */
const REFRESH_MS = 30 * 60 * 1000
/** How often the "next" buses are recalculated between refreshes. */
const CLOCK_MS = 15 * 1000

const minskClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Minsk',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** The time in Minsk as HH:MM; the timetable's times are Minsk local. */
export function minskTime(date: Date): string {
  return minskClock.format(date)
}

/** Whether the departure has left the station. */
export function isPastDeparture(departure: BusDeparture, now: Date): boolean {
  return departure.past || Date.parse(departure.departsAt) <= now.getTime()
}

/** The departures still to come, soonest first. Past departures are left out. */
export function upcomingDepartures(departures: BusDeparture[], now: Date): BusDeparture[] {
  const instant = now.getTime()
  return departures.filter((departure) => !departure.past && Date.parse(departure.departsAt) > instant)
}

// Domestic and local routes are listed without a number too, so they do not count as international.
const routesWithoutNumberButDomestic = new Set([
  'МИНСК АВ-ПЕТРИЛОВИЧИ',
  'МИНСК АВ-КОРМА АС',
  'МИНСК АВ-ТУРИСТИЧЕСКИЙ АВТ',
  'МИНСК АВ-УШАЧИ АС',
  'МИНСК АВ-БЕЛАЯ РУСЬ САН',
  'МИНСК АВ-УГЛЫ',
  'МИНСК АВ-ПОСТАВЫ АВ',
  'МИНСК АВ-ДРОГИЧИН АС',
  'МИНСК АВ-ГРОДНО АВ',
  'МИНСК АВ-ЛОЕВ АС',
  'МИНСК АВ-БРАСЛАВ АС',
  'МИНСК АВ-ЧЕЧЕРСК АС',
  'МИНСК АВ-РОДНИКИ',
  'МИНСК АВ-МОГИЛЕВ АВ',
  'МИНСК АВ-ЛИДА АВ',
  'МИНСК АВ-НАРОЧЬ К.П.',
  'МИНСК АВ-ГЛУБОКОЕ АС',
  'МИНСК АВ-ВИТЕБСК АВ',
  'МИНСК АВ-МАЛОРИТА АК',
  'МИНСК АВ-ЛУНИНЕЦ АС',
  'МИНСК АВ-РАДОН САН',
])

/** International routes are the ones the board lists without a route number, apart from the domestic ones. */
export function isInternational(departure: BusDeparture): boolean {
  return departure.number === '' && !routesWithoutNumberButDomestic.has(departure.route)
}

/** The schedule, loaded when the component mounts (so on every page load) and again every 30 minutes. */
export function useBusSchedule(): BusScheduleState {
  const [state, setState] = useState<BusScheduleState>({ status: 'loading' })

  useEffect(() => {
    let controller = new AbortController()
    const load = () => {
      controller.abort()
      controller = new AbortController()
      const { signal } = controller
      fetchBusSchedule(signal)
        .then((data) => setState({ status: 'loaded', data }))
        .catch((error: unknown) => {
          if (signal.aborted) return
          console.error(error)
          // Keep showing what we have when a later refresh fails.
          setState((previous) => (previous.status === 'loaded' ? previous : { status: 'error' }))
        })
    }
    load()
    const timer = window.setInterval(load, REFRESH_MS)
    return () => {
      window.clearInterval(timer)
      controller.abort()
    }
  }, [])

  return state
}

/** The viewer's clock, moving every quarter of a minute so the next departures stay current. */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), CLOCK_MS)
    return () => window.clearInterval(timer)
  }, [])

  return now
}
