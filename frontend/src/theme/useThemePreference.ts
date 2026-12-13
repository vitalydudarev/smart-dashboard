import { useEffect, useState, useSyncExternalStore } from 'react'

export type ThemePreference = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

// The inline script in index.html reads this key too.
const STORAGE_KEY = 'theme-preference'
const DARK_QUERY = '(prefers-color-scheme: dark)'

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark'
}

function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)

    return isThemePreference(stored) ? stored : 'system'
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the default is fine.
    return 'system'
  }
}

function writePreference(preference: ThemePreference) {
  try {
    localStorage.setItem(STORAGE_KEY, preference)
  } catch {
    // Ignore: the preference just will not survive a reload.
  }
}

/**
 * Writes the chosen theme to `data-theme` on `<html>`; `src/styles/_tokens.scss` reads it.
 * 'system' removes the attribute so the `prefers-color-scheme` media query takes over.
 */
export function useThemePreference() {
  const [preference, setPreference] = useState(readPreference)

  useEffect(() => {
    const root = document.documentElement

    if (preference === 'system') {
      root.removeAttribute('data-theme')
    } else {
      root.setAttribute('data-theme', preference)
    }

    writePreference(preference)
  }, [preference])

  return [preference, setPreference] as const
}

/** The theme actually in effect: the explicit data-theme, or the OS colour scheme. */
function readResolvedTheme(): ResolvedTheme {
  const explicit = document.documentElement.dataset.theme
  if (explicit === 'light' || explicit === 'dark') return explicit
  return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light'
}

/** Follows changes to the explicit theme attribute and to the OS colour scheme. */
function subscribeResolvedTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  const media = window.matchMedia(DARK_QUERY)
  media.addEventListener('change', onChange)

  return () => {
    observer.disconnect()
    media.removeEventListener('change', onChange)
  }
}

/** Whether the app is currently showing its dark theme. */
export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(subscribeResolvedTheme, readResolvedTheme)
}
