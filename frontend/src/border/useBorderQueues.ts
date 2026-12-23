import { useEffect, useState } from 'react'
import { type BorderQueues, fetchBorderQueues } from '../api/border.ts'

export type BorderQueuesState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'loaded'; data: BorderQueues[] }

/** The archive adds a record every two hours; a short refresh keeps the latest one current. */
export const BORDER_REFRESH_MS = 10 * 60 * 1000

const minskClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Minsk',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** The time in Minsk as HH:MM; the archive's times are Minsk local. */
export function minskTime(date: Date): string {
  return minskClock.format(date)
}

const minskDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Minsk',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** Today's date in Minsk as YYYY-MM-DD; the archive's days are counted in Minsk. */
export function minskTodayIso(): string {
  const parts = minskDate.formatToParts(new Date())
  const part = (type: string) => parts.find((candidate) => candidate.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

/**
 * The queues for one or more crossing points in the order given and for one day (today in Minsk
 * when no date is given), loaded when the component mounts. Today's queues — the only ones still
 * changing — are refreshed every 10 minutes.
 */
export function useBorderQueues(points: readonly string[], date?: string): BorderQueuesState {
  const pointsKey = points.join(',')
  const key = `${pointsKey}|${date ?? ''}`
  const [tagged, setTagged] = useState<{ key: string; state: BorderQueuesState }>({
    key,
    state: { status: 'loading' },
  })

  useEffect(() => {
    const keys = pointsKey.split(',')
    let controller = new AbortController()
    const load = () => {
      controller.abort()
      controller = new AbortController()
      const { signal } = controller
      Promise.all(keys.map((point) => fetchBorderQueues(point, signal, date)))
        .then((data) => {
          if (!signal.aborted) setTagged({ key, state: { status: 'loaded', data } })
        })
        .catch((error: unknown) => {
          if (signal.aborted) return
          console.error(error)
          // Keep showing what we have when a later refresh fails.
          setTagged((previous) =>
            previous.key === key && previous.state.status === 'loaded'
              ? previous
              : { key, state: { status: 'error' } },
          )
        })
    }

    load()
    const timer =
      !date || date === minskTodayIso() ? window.setInterval(load, BORDER_REFRESH_MS) : undefined
    return () => {
      if (timer !== undefined) window.clearInterval(timer)
      controller.abort()
    }
  }, [pointsKey, date, key])

  return tagged.key === key ? tagged.state : { status: 'loading' }
}
