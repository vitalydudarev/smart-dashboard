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

/**
 * The queues for one or more crossing points in the order given, loaded when the component mounts
 * and refreshed every 10 minutes.
 */
export function useBorderQueues(points: readonly string[]): BorderQueuesState {
  const key = points.join(',')
  const [tagged, setTagged] = useState<{ key: string; state: BorderQueuesState }>({
    key,
    state: { status: 'loading' },
  })

  useEffect(() => {
    const keys = key.split(',')
    let controller = new AbortController()
    const load = () => {
      controller.abort()
      controller = new AbortController()
      const { signal } = controller
      Promise.all(keys.map((point) => fetchBorderQueues(point, signal)))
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
    const timer = window.setInterval(load, BORDER_REFRESH_MS)
    return () => {
      window.clearInterval(timer)
      controller.abort()
    }
  }, [key])

  return tagged.key === key ? tagged.state : { status: 'loading' }
}
