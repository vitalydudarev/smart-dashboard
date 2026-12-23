import type { Coordinates } from '../api/weather.ts'

/** How long a position is reused; matches the browser's maximumAge for a city-level fix. */
const POSITION_MAX_AGE_MS = 30 * 60 * 1000

let pending: Promise<Coordinates | null> | null = null
let cached: { coords: Coordinates; at: number } | null = null
let warnedInsecure = false

async function requestPosition(): Promise<Coordinates | null> {
  if (window.isSecureContext === false) {
    if (!warnedInsecure) {
      warnedInsecure = true
      console.warn('Geolocation requires HTTPS (or localhost); using the default location.')
    }
    return null
  }
  if (!('geolocation' in navigator) || !navigator.geolocation) return null
  return new Promise((resolve) => {
    try {
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude }),
        (error) => {
          console.warn('Geolocation unavailable, using the default location:', error.message)
          resolve(null)
        },
        { enableHighAccuracy: false, timeout: 10_000, maximumAge: POSITION_MAX_AGE_MS },
      )
    } catch (error) {
      console.warn('Geolocation unavailable, using the default location:', error)
      resolve(null)
    }
  })
}

/**
 * The viewer's position, or null when the browser cannot or may not tell; never rejects.
 * Concurrent callers share one request, and a recent fix is reused, so the dashboard and
 * weather page see the same position without asking the browser again.
 */
export function currentPosition(): Promise<Coordinates | null> {
  if (cached && Date.now() - cached.at < POSITION_MAX_AGE_MS) return Promise.resolve(cached.coords)
  if (pending) return pending
  const request = requestPosition().then((coords) => {
    if (coords) cached = { coords, at: Date.now() }
    pending = null
    return coords
  })
  pending = request
  return request
}
