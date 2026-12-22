import { useEffect, useState } from 'react'
import { type PolandWaits, fetchPolandWaits } from '../api/border.ts'
import { BORDER_REFRESH_MS } from './useBorderQueues.ts'

export type PolandWaitsState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'loaded'; data: PolandWaits }

/**
 * The Polish Border Guard's estimated waiting times, loaded when the component mounts and refreshed
 * every 10 minutes. The source page itself updates eight times a day.
 */
export function usePolandWaits(): PolandWaitsState {
  const [state, setState] = useState<PolandWaitsState>({ status: 'loading' })

  useEffect(() => {
    let controller = new AbortController()
    const load = () => {
      controller.abort()
      controller = new AbortController()
      const { signal } = controller
      fetchPolandWaits(signal)
        .then((data) => setState({ status: 'loaded', data }))
        .catch((error: unknown) => {
          if (signal.aborted) return
          console.error(error)
          // Keep showing what we have when a later refresh fails.
          setState((previous) => (previous.status === 'loaded' ? previous : { status: 'error' }))
        })
    }

    load()
    const timer = window.setInterval(load, BORDER_REFRESH_MS)
    return () => {
      window.clearInterval(timer)
      controller.abort()
    }
  }, [])

  return state
}
