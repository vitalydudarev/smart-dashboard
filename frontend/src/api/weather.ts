import type { RateSource } from './rates.ts'
import { getJson } from './rates.ts'

/** The weather station the observation comes from. */
export interface WeatherLocation {
  id: number
  name: string
  /** Country code, e.g. BY. */
  country: string
  lat: number
  lng: number
  /** Distance from the requested coordinates. */
  distanceKm: number
}

export interface Weather {
  location: WeatherLocation
  /** Degrees Celsius. */
  temperature: number
  /** Relative humidity in percent; null when the station did not report it. */
  humidity: number | null
  /** The weather conditions as Belhydromet words them, e.g. "Дождь"; empty when unknown. */
  condition: string
  /** When the station took the measurement, as an ISO 8601 timestamp. */
  measuredAt: string
  source: RateSource
}

export interface Coordinates {
  lat: number
  lng: number
}

export interface WeatherStations {
  /** Every station, nearest to the requested coordinates first. */
  stations: WeatherLocation[]
  source: RateSource
}

const coordsParams = (coords: Coordinates | null): Record<string, string> =>
  coords ? { lat: String(coords.lat), lng: String(coords.lng) } : {}

/** The latest observation at the nearest working station; the backend picks Minsk without coordinates. */
export function fetchWeather(coords: Coordinates | null, signal?: AbortSignal): Promise<Weather> {
  return getJson('/api/weather', coordsParams(coords), signal)
}

/** Every station, nearest first; distances are from Minsk without coordinates. */
export function fetchWeatherStations(coords: Coordinates | null, signal?: AbortSignal): Promise<WeatherStations> {
  return getJson('/api/weather/stations', coordsParams(coords), signal)
}

/** The latest observation at one station. Rejects with a 404 HttpError when it has none. */
export function fetchStationWeather(id: number, coords: Coordinates | null, signal?: AbortSignal): Promise<Weather> {
  return getJson(`/api/weather/stations/${id}`, coordsParams(coords), signal)
}

export interface ForecastRecord {
  /** When the record applies, as an ISO 8601 timestamp. */
  date: string
  /** Degrees Celsius at that time; null when the forecast has none. */
  temp: number | null
  /** Precipitation in millimetres; null when the forecast has none. */
  precip: number | null
  /** The weather as Belhydromet words it, e.g. "Облачно"; empty when unknown. */
  description: string
}

export interface StationForecast {
  stationId: number
  /** Earliest first. */
  records: ForecastRecord[]
  source: RateSource
}

/** One station's forecast records, every 12 hours. Never cached. Rejects with a 404 HttpError when the station has none. */
export function fetchStationForecast(id: number, signal?: AbortSignal): Promise<StationForecast> {
  return getJson(`/api/weather/stations/${id}/forecast`, {}, signal)
}

/** One station's 6-day forecast in 6-hour steps. Never cached. Rejects with a 404 HttpError when the station has none. */
export function fetchStationDetailedForecast(id: number, signal?: AbortSignal): Promise<StationForecast> {
  return getJson(`/api/weather/stations/${id}/forecast/detailed`, {}, signal)
}

/** One station's 2-day forecast in hourly steps. Never cached. Rejects with a 404 HttpError when the station has none. */
export function fetchStationTwoDayForecast(id: number, signal?: AbortSignal): Promise<StationForecast> {
  return getJson(`/api/weather/stations/${id}/forecast/2-days`, {}, signal)
}

export type SunStatus = 'normal' | 'polar-day' | 'polar-night'

export interface SunTimes {
  /** The calendar date the times are for, as YYYY-MM-DD. */
  date: string
  /** Sunrise as an ISO 8601 instant; null on a polar day or night. */
  sunrise: string | null
  /** Sunset as an ISO 8601 instant; null on a polar day or night. */
  sunset: string | null
  status: SunStatus
  /** Length of daylight in seconds; null on a polar day or night. */
  daylightSeconds: number | null
  source: RateSource
}

/**
 * Sunrise and sunset at the coordinates on the given YYYY-MM-DD date (today when left out).
 * Without coordinates the backend calculates them for Minsk.
 */
export function fetchSunTimes(coords: Coordinates | null, date?: string, signal?: AbortSignal): Promise<SunTimes> {
  return getJson('/api/weather/sun', { ...coordsParams(coords), ...(date ? { date } : {}) }, signal)
}

/** The latest radar map or satellite image. */
export interface WeatherImage {
  /** The image itself, on pogoda.by. */
  url: string
  /** When the image was taken, as an ISO 8601 timestamp; null when its file name has no time. */
  takenAt: string | null
  source: RateSource
}

/** The Minsk radar's latest map. Never cached. Rejects with a 404 HttpError when there is none. */
export function fetchRadarImage(signal?: AbortSignal): Promise<WeatherImage> {
  return getJson('/api/weather/radar', {}, signal)
}

/** The latest satellite image. Never cached. Rejects with a 404 HttpError when there is none. */
export function fetchSatelliteImage(signal?: AbortSignal): Promise<WeatherImage> {
  return getJson('/api/weather/satellite', {}, signal)
}

/**
 * When the snow cover map was taken, from its file name, e.g. "SNOW_UKR_2026121300_06.png": the
 * first 8 digits are the date, the next 2 a run marker to skip, and the last part the UTC hour.
 */
function snowCoverTakenAt(url: string): string | null {
  const name = url.split(/[?#]/)[0].split('/').pop() ?? ''
  const match = /_(\d{8})\d{2}_(\d{2})\.\w+$/.exec(name)
  if (!match) return null
  const date = match[1]
  return `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${match[2]}:00:00Z`
}

/**
 * The snow cover map (SNOW_UKR in pogoda.by's static-fact maps). Its file name holds the UTC hour
 * the map covers, so the time is read from the URL. Never cached. Rejects with a 404 HttpError when
 * there is none.
 */
export async function fetchSnowCoverImage(signal?: AbortSignal): Promise<WeatherImage> {
  const image = await getJson<WeatherImage>('/api/weather/snow-cover', {}, signal)
  return { ...image, takenAt: image.takenAt ?? snowCoverTakenAt(image.url) }
}

/** The precipitation map of Belarus (RB_PRC_SYN). Never cached. Rejects with a 404 HttpError when there is none. */
export function fetchBelarusPrecipitationImage(signal?: AbortSignal): Promise<WeatherImage> {
  return getJson('/api/weather/precipitation/belarus', {}, signal)
}

/** The regional precipitation map (RB_PRC). Never cached. Rejects with a 404 HttpError when there is none. */
export function fetchRegionPrecipitationImage(signal?: AbortSignal): Promise<WeatherImage> {
  return getJson('/api/weather/precipitation/region', {}, signal)
}

/** Belhydromet's map of the current weather in Belarus; replaced in place at the same address. */
const CURRENT_WEATHER_MAP_URL = 'https://pogoda.by/files/maps/static/fact/RB_TNOW.png'

/**
 * The current weather map. Its address never changes, so nothing is fetched; the query string only
 * keeps the browser from showing a copy it cached on an earlier visit.
 */
export function currentWeatherMapImage(): Promise<WeatherImage> {
  return Promise.resolve({
    url: `${CURRENT_WEATHER_MAP_URL}?t=${Date.now()}`,
    takenAt: null,
    source: { id: 'pogoda', name: 'Belhydromet' },
  })
}

/** A station's position and latest observation; the observation fields are null when it reported none. */
export interface WeatherMapStation {
  name: string
  lat: number
  lng: number
  /** Degrees Celsius. */
  temperature: number | null
  /** Relative humidity in percent. */
  humidity: number | null
  /** ISO 8601 timestamp. */
  measuredAt: string | null
}

export interface WeatherMap {
  /** Country code, e.g. BY. */
  country: string
  /** Every station, by name. */
  stations: WeatherMapStation[]
  source: RateSource
}

/** Every Belarusian station with its latest 10-minute observation. */
export function fetchWeatherMap(signal?: AbortSignal): Promise<WeatherMap> {
  return getJson('/api/weather/map', {}, signal)
}
