import { useSyncExternalStore } from 'react'

/** A team the viewer follows; the name and logo are kept so it can be listed when it has no match. */
export interface FavoriteTeam {
  id: number
  name: string
  logo: string
}

const STORAGE_KEY = 'favorite-football-teams'
// `storage` fires only in other tabs, so changes made here are announced with this event.
const CHANGE_EVENT = 'favorite-football-teams-change'

const EMPTY: FavoriteTeam[] = []

// useSyncExternalStore needs the same array back while storage is unchanged.
let cachedRaw: string | null = null
let cachedTeams: FavoriteTeam[] = EMPTY

function isFavoriteTeam(value: unknown): value is FavoriteTeam {
  if (typeof value !== 'object' || value === null) return false
  const team = value as Record<string, unknown>
  return Number.isInteger(team.id) && typeof team.name === 'string' && typeof team.logo === 'string'
}

function read(): FavoriteTeam[] {
  let raw: string | null
  try {
    raw = localStorage.getItem(STORAGE_KEY)
  } catch {
    // Storage can be unavailable (private mode, blocked cookies): no saved teams.
    return EMPTY
  }
  if (raw === cachedRaw) return cachedTeams

  let teams = EMPTY
  try {
    const parsed: unknown = raw == null ? [] : JSON.parse(raw)
    if (Array.isArray(parsed)) teams = parsed.filter(isFavoriteTeam)
  } catch {
    // Ignore a corrupt value: no saved teams.
  }
  cachedRaw = raw
  cachedTeams = teams
  return teams
}

function write(teams: FavoriteTeam[]) {
  try {
    if (teams.length === 0) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(teams))
  } catch {
    // Ignore: the choice just will not survive a reload.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT))
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) onChange()
  }
  window.addEventListener('storage', onStorage)
  window.addEventListener(CHANGE_EVENT, onChange)

  return () => {
    window.removeEventListener('storage', onStorage)
    window.removeEventListener(CHANGE_EVENT, onChange)
  }
}

/** Adds the team when it is not a favorite, else removes it. */
function toggle(team: FavoriteTeam) {
  const teams = read()
  write(
    teams.some((t) => t.id === team.id)
      ? teams.filter((t) => t.id !== team.id)
      : [...teams, { id: team.id, name: team.name, logo: team.logo }],
  )
}

/**
 * The teams the viewer follows, picked on the football page and saved in localStorage; the dashboard
 * widget lists their matches. Kept in sync across components and tabs.
 */
export function useFavoriteTeams() {
  const teams = useSyncExternalStore(subscribe, read)
  const ids = new Set(teams.map((team) => team.id))

  return { teams, ids, toggle }
}
