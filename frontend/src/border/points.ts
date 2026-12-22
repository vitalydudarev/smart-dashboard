export interface BorderPoint {
  /** The key the archive expects for the crossing point, e.g. "stone_log". */
  key: string
  /** The crossing point's name as the border committee gives it. */
  name: string
}

export interface BorderCountry {
  name: string
  points: readonly BorderPoint[]
}

const stoneLog: BorderPoint = { key: 'stone_log', name: 'Каменный Лог' }
const benekainys: BorderPoint = { key: 'benekainys', name: 'Бенякони' }
const grigorov: BorderPoint = { key: 'grigorov', name: 'Григоровщина' }
const bruzgi: BorderPoint = { key: 'bruzgi', name: 'Брузги' }
const berestovitsa: BorderPoint = { key: 'berestovitsa', name: 'Берестовица' }
const kozlovichi: BorderPoint = { key: 'kozlovichi', name: 'Козловичи' }
const brest: BorderPoint = { key: 'brest', name: 'Брест' }

/** The crossing points the archive covers, grouped by the country they lead to, in display order. */
export const BORDER_COUNTRIES: readonly BorderCountry[] = [
  { name: 'Lithuania', points: [stoneLog, benekainys] },
  { name: 'Latvia', points: [grigorov] },
  { name: 'Poland', points: [bruzgi, berestovitsa, kozlovichi, brest] },
  // Ukraine has no crossing points in the archive at the moment, but keeps its place in the list.
  { name: 'Ukraine', points: [] },
]

/** Every crossing point in display order. */
export const BORDER_POINTS: readonly BorderPoint[] = BORDER_COUNTRIES.flatMap((country) => country.points)

/** The point the page shows until another is picked. */
export const DEFAULT_BORDER_POINT = stoneLog

/** The crossing points the dashboard widget shows, in order. */
export const BORDER_WIDGET_POINTS: readonly BorderPoint[] = [stoneLog, brest, berestovitsa]
export const BORDER_WIDGET_POINT_KEYS: readonly string[] = BORDER_WIDGET_POINTS.map((point) => point.key)

export function findBorderPoint(key: string | null): BorderPoint | undefined {
  return BORDER_POINTS.find((point) => point.key === key)
}

/** The Polish crossing opposite each of the app's points on the Polish border, as granica.gov.pl names it. */
const POLISH_CROSSINGS: Readonly<Record<string, string>> = {
  bruzgi: 'Kuźnica',
  berestovitsa: 'Bobrowniki',
  kozlovichi: 'Koroszczyn (Kukuryki)',
  brest: 'Terespol',
}

/** The Polish crossing name for one of the app's points, or undefined for other borders. */
export function polishCrossing(key: string): string | undefined {
  return POLISH_CROSSINGS[key]
}
