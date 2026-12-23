import { ArrowLeft, ChartLine, Droplets, List, Moon, Search, Star, Sun, Sunrise, Sunset, X } from 'lucide-react'
import { type ReactNode, Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Link, useSearchParams } from 'react-router'
import { HttpError } from '../../api/rates.ts'
import {
  type Coordinates,
  type ForecastRecord,
  type StationForecast,
  type SunTimes,
  type Weather,
  type WeatherImage,
  type WeatherLocation,
  type WeatherStations,
  currentWeatherMapImage,
  fetchBelarusPrecipitationImage,
  fetchRadarImage,
  fetchRegionPrecipitationImage,
  fetchSatelliteImage,
  fetchSnowCoverImage,
  fetchStationDetailedForecast,
  fetchStationForecast,
  fetchStationTwoDayForecast,
  fetchStationWeather,
  fetchSunTimes,
  fetchWeatherStations,
} from '../../api/weather.ts'
import {
  formatDateTime,
  formatDistance,
  formatDuration,
  formatHumidity,
  formatInstantTime,
  formatPrecipitation,
  formatPrecipitationPair,
  formatTemperature,
  formatWeekdayDate,
  todayIso,
} from '../../utils/format.ts'
import { currentPosition } from '../../utils/geolocation.ts'
import WeatherConditionIcon from '../../weather/WeatherConditionIcon.tsx'
import { forecastDays, temperaturePeriod } from '../../weather/forecastDays.ts'
import { WEATHER_REFRESH_MS } from '../../weather/refresh.ts'
import { useDefaultStation } from '../../weather/useDefaultStation.ts'
import WeatherForecastChart from './WeatherForecastChart.tsx'
import './WeatherPage.scss'

// Leaflet and the map code are only downloaded when the weather map tab is opened.
const WeatherMap = lazy(() => import('./WeatherMap.tsx'))

type StationsState =
  | { status: 'locating' }
  | { status: 'loading'; located: boolean }
  | { status: 'error'; message: string }
  | { status: 'loaded'; located: boolean; coords: Coordinates | null; result: WeatherStations }

type StationWeatherState =
  // Not loaded yet: waiting to scroll into view, or its request is in flight.
  | { status: 'pending' }
  | { status: 'missing' }
  | { status: 'error' }
  | { status: 'loaded'; weather: Weather }

type ForecastState =
  | { status: 'loading'; forecast: StationForecast | null }
  | { status: 'missing'; key: string }
  | { status: 'error'; key: string }
  | { status: 'loaded'; key: string; forecast: StationForecast }

/** Whether the forecast panel shows the days as rows or as a temperature chart. */
type ForecastView = 'list' | 'chart'

/** Which forecast the panel shows: 2 days hourly, the default 6 days, or 6 days in 6-hour detail. */
type ForecastRange = 'twoDays' | 'days' | 'detailed'

type ImageState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error' }
  | { status: 'loaded'; image: WeatherImage }

type SunTimesState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'loaded'; sun: SunTimes }

/** Matches the SCSS breakpoint below which the page is a single column. */
const NARROW_QUERY = '(max-width: 860px)'

/** Whether the media query matches, following changes such as a rotated phone. */
function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    () => window.matchMedia(query).matches,
  )
}

/**
 * Whether the element is on or near the screen, followed while `watching`; once watching stops,
 * the last value is kept. Always true where IntersectionObserver is unsupported.
 */
function useNearViewport<T extends Element>(watching: boolean) {
  const ref = useRef<T>(null)
  const supported = 'IntersectionObserver' in window
  const [visible, setVisible] = useState(!supported)

  useEffect(() => {
    const element = ref.current
    if (!element || !watching || !supported) return
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1]
        if (entry) setVisible(entry.isIntersecting)
      },
      { rootMargin: '200px 0px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [watching, supported])

  return [ref, visible] as const
}

/**
 * Latest observation for one station, loaded while `active` and refreshed every 10 minutes. A row
 * loads only while near the viewport; the selected station's detail header stays active.
 */
function useStationWeather(
  stationId: number,
  coords: Coordinates | null,
  active: boolean,
  cache: Map<number, Weather>,
): StationWeatherState {
  const [state, setState] = useState<StationWeatherState>(() => {
    const cached = cache.get(stationId)
    return cached ? { status: 'loaded', weather: cached } : { status: 'pending' }
  })

  useEffect(() => {
    if (!active) return
    let controller: AbortController | undefined
    const load = () => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      fetchStationWeather(stationId, coords, current.signal)
        .then((weather) => {
          if (current.signal.aborted) return
          cache.set(stationId, weather)
          setState({ status: 'loaded', weather })
        })
        .catch((error: unknown) => {
          if (current.signal.aborted) return
          if (error instanceof HttpError && error.status === 404) {
            cache.delete(stationId)
            setState({ status: 'missing' })
          } else {
            console.error(error)
            setState((previous) => (previous.status === 'loaded' ? previous : { status: 'error' }))
          }
        })
    }

    load()
    const timer = window.setInterval(load, WEATHER_REFRESH_MS)
    return () => {
      window.clearInterval(timer)
      controller?.abort()
    }
  }, [active, stationId, coords, cache])

  return state
}

/**
 * One station; its weather loads when the row scrolls into view, so a long list stays cheap, and
 * refreshes every 10 minutes while the row stays near the screen. Clicking the row shows its
 * forecast: beside the list, or on narrow screens in `forecast` under the row, which then expands
 * and collapses. The star beside it makes the station the one the dashboard shows.
 */
function StationRow({
  station,
  position,
  total,
  coords,
  selected,
  expanded,
  expandable,
  onSelect,
  cache,
  forecast,
}: {
  station: WeatherLocation
  /** 1-based position in the list, for assistive technology when only a window of rows is mounted. */
  position: number
  total: number
  coords: Coordinates | null
  selected: boolean
  expanded: boolean
  expandable: boolean
  onSelect: (id: number) => void
  /** Observations already loaded on this page, so scrolling a row away and back does not blank it. */
  cache: Map<number, Weather>
  forecast?: ReactNode
}) {
  const [defaultId, setDefaultId] = useDefaultStation()
  const isDefault = defaultId === station.id
  const button = useRef<HTMLButtonElement>(null)
  // Where the row was on screen when clicked. Opening it can close a forecast above it, which would
  // otherwise pull the row up and out of view.
  const clickedAt = useRef<number | null>(null)

  useLayoutEffect(() => {
    if (clickedAt.current == null || !button.current) return
    const shift = button.current.getBoundingClientRect().top - clickedAt.current
    clickedAt.current = null
    if (shift !== 0) window.scrollBy(0, shift)
  }, [selected, expanded])

  const [ref, visible] = useNearViewport<HTMLLIElement>(true)
  const state = useStationWeather(station.id, coords, visible, cache)
  const weather = state.status === 'loaded' ? state.weather : null

  return (
    <li
      ref={ref}
      className="weather-station"
      data-station-id={station.id}
      aria-posinset={position}
      aria-setsize={total}
      aria-busy={state.status === 'pending'}
    >
      <div className={selected ? 'weather-station-row weather-station-row--selected' : 'weather-station-row'}>
        <button
          type="button"
          className="weather-station-button"
          aria-pressed={expandable ? undefined : selected}
          aria-expanded={expandable ? expanded : undefined}
          ref={button}
          onClick={(event) => {
            clickedAt.current = event.currentTarget.getBoundingClientRect().top
            onSelect(station.id)
          }}
        >
          <div className="weather-station-place">
            <span className="weather-station-name">{station.name}</span>
          </div>
          <div className="weather-station-reading">
            <span className="weather-station-temperature">{weather ? formatTemperature(weather.temperature) : '—'}</span>
          </div>
        </button>
        <button
          type="button"
          className="weather-station-default"
          aria-pressed={isDefault}
          aria-label={`Show ${station.name} on the dashboard`}
          title={isDefault ? 'Shown on the dashboard (click to use the nearest station)' : 'Show on the dashboard'}
          onClick={() => setDefaultId(isDefault ? null : station.id)}
        >
          <Star size={18} aria-hidden="true" fill={isDefault ? 'currentColor' : 'none'} />
        </button>
      </div>
      {forecast}
    </li>
  )
}

function ForecastPrecipitation({ amount }: { amount: number | null }) {
  if (amount == null || amount <= 0) return null
  return (
    <span className="weather-forecast-pill" title="Precipitation">
      <Droplets size={12} aria-hidden="true" />
      <span className="app-visually-hidden">Precipitation </span>
      {formatPrecipitation(amount)}
    </span>
  )
}

function recordForPeriod(records: ForecastRecord[], period: 'night' | 'day') {
  return records.find((record) => temperaturePeriod(record.date) === period)
}

/** The night and day precipitation of a day's records, or null when both are zero. */
function dayPrecipitation(records: ForecastRecord[]): [number, number] | null {
  let night = 0
  let day = 0
  for (const record of records) {
    const amount = record.precip != null && record.precip > 0 ? record.precip : 0
    if (temperaturePeriod(record.date) === 'night') night = amount
    else day = amount
  }
  return night > 0 || day > 0 ? [night, day] : null
}

function ForecastDayPrecipitation({ records }: { records: ForecastRecord[] }) {
  const amounts = dayPrecipitation(records)
  if (!amounts) return null
  return (
    <span className="weather-forecast-pill" title="Night/day precipitation">
      <Droplets size={12} aria-hidden="true" />
      <span className="app-visually-hidden">Night/day precipitation </span>
      {formatPrecipitationPair(amounts[0], amounts[1])}
    </span>
  )
}

/** The selected station's current observation at the top of the forecast pane. */
function StationWeatherHero({
  station,
  coords,
  cache,
}: {
  station: WeatherLocation
  coords: Coordinates | null
  cache: Map<number, Weather>
}) {
  const state = useStationWeather(station.id, coords, true, cache)
  const weather = state.status === 'loaded' ? state.weather : null
  const distance = `${formatDistance(station.distanceKm)} away`

  return (
    <header className="weather-station-hero" aria-busy={state.status === 'pending'}>
      <div className="weather-station-hero-place">
        <span className="weather-station-hero-name">
          {station.name}, {station.country}
        </span>
        <span className="weather-station-hero-distance">{distance}</span>
      </div>
      <div className="weather-station-hero-main">
        <span className="weather-station-hero-temperature">
          {weather ? formatTemperature(weather.temperature) : '—'}
        </span>
        {weather ? (
          <>
            {weather.condition && (
              <span className="weather-station-hero-icon">
                <WeatherConditionIcon condition={weather.condition} size={26} />
              </span>
            )}
            <div className="weather-station-hero-condition">
              {weather.condition && (
                <span className="weather-station-hero-condition-name">{weather.condition}</span>
              )}
              <div className="weather-station-hero-meta">
                <span className="weather-station-hero-meta-distance">{distance}</span>
                <span className="weather-station-humidity">
                  <Droplets size={14} aria-hidden="true" />
                  <span className="app-visually-hidden">Humidity </span>
                  {weather.humidity != null ? formatHumidity(weather.humidity) : '—'}
                </span>
                <time dateTime={weather.measuredAt}>{formatDateTime(weather.measuredAt)}</time>
              </div>
            </div>
          </>
        ) : state.status === 'missing' ? (
          <span className="weather-station-hero-status">No current observation</span>
        ) : state.status === 'error' ? (
          <span className="weather-station-hero-status weather-station-warning" role="alert">
            Unavailable
          </span>
        ) : (
          <span className="weather-station-hero-status">Loading…</span>
        )}
      </div>
    </header>
  )
}

/** The selected station's forecast by day, fetched whenever the station or range changes and refreshed every 10 minutes. */
function ForecastPanel({
  station,
  coords,
  cache,
  inline = false,
  view,
  onViewChange,
  range,
  onRangeChange,
  daysHeight,
  onDaysHeightChange,
}: {
  station: WeatherLocation
  coords: Coordinates | null
  cache: Map<number, Weather>
  inline?: boolean
  view: ForecastView
  onViewChange: (view: ForecastView) => void
  range: ForecastRange
  onRangeChange: (range: ForecastRange) => void
  /** Natural pane height of the "6 days" range, so the longer record lists scroll within the same panel height. */
  daysHeight: number | null
  onDaysHeightChange: (height: number) => void
}) {
  const [state, setState] = useState<ForecastState>({ status: 'loading', forecast: null })
  const [now, setNow] = useState(() => Date.now())
  const panesRef = useRef<HTMLDivElement>(null)
  const key = `${station.id}:${range}`

  // Drop hourly "2 days" records once their hour has passed, without reloading the forecast.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    let controller: AbortController | undefined
    const forecastKey = `${station.id}:${range}`
    const load =
      range === 'detailed'
        ? fetchStationDetailedForecast
        : range === 'twoDays'
          ? fetchStationTwoDayForecast
          : fetchStationForecast
    const loadForecast = () => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      load(station.id, current.signal)
        .then((forecast) => {
          if (!current.signal.aborted) setState({ status: 'loaded', key: forecastKey, forecast })
        })
        .catch((error: unknown) => {
          if (current.signal.aborted) return
          if (error instanceof HttpError && error.status === 404) {
            setState({ status: 'missing', key: forecastKey })
          } else {
            console.error(error)
            setState((previous) =>
              previous.status === 'loaded' && previous.key === forecastKey
                ? previous
                : { status: 'error', key: forecastKey },
            )
          }
        })
    }

    loadForecast()
    const timer = window.setInterval(loadForecast, WEATHER_REFRESH_MS)
    return () => {
      window.clearInterval(timer)
      controller?.abort()
    }
  }, [station.id, range])

  const temperature = (celsius: number | null) => (celsius != null ? formatTemperature(celsius) : '—')
  const forecast = 'forecast' in state ? state.forecast : null
  // Keep the current hour's record until its hour has ended.
  const currentHourStart = Math.floor(now / 3_600_000) * 3_600_000
  const records = forecast
    ? range === 'twoDays'
      ? forecast.records.filter((record) => Date.parse(record.date) >= currentHourStart)
      : forecast.records
    : []
  const days = forecastDays(records)
  // The state can still hold the previous station's or range's forecast for one render after it
  // changes. Showing the spinner over the old panes keeps the panel's height while the fetch runs.
  const loading = state.status === 'loading' || state.key !== key
  const showMissing = state.status === 'missing' && !loading
  const showError = state.status === 'error' && !loading

  // Remember how tall the default "6 days" panes naturally are, following width changes while it
  // is shown. The ranges with every record listed use that height and scroll inside it instead of
  // growing the panel.
  useLayoutEffect(() => {
    if (range !== 'days' || !forecast || loading) return
    const panes = panesRef.current
    if (!panes) return
    const report = () => {
      const height = panes.getBoundingClientRect().height
      if (height > 0) onDaysHeightChange(height)
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(panes)
    return () => observer.disconnect()
  }, [range, forecast, loading, onDaysHeightChange])

  // Also hold the height while switching back to "6 days", until the last full list is replaced.
  const loadedRange = state.status === 'loaded' ? (state.key.slice(state.key.lastIndexOf(':') + 1) as ForecastRange) : null
  const constrained = range !== 'days' || (loadedRange !== null && loadedRange !== 'days')
  const fixedHeight = constrained ? daysHeight : null
  const panesClass = [
    'weather-forecast-panes',
    loading && 'weather-forecast-panes--loading',
    fixedHeight != null && 'weather-forecast-panes--fixed',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <aside
      className={inline ? 'weather-forecast weather-forecast--inline' : 'weather-forecast'}
      aria-label={`Forecast for ${station.name}`}
      aria-busy={loading}
    >
      <StationWeatherHero key={station.id} station={station} coords={coords} cache={cache} />
      <header className="weather-forecast-header">
        <div className="weather-forecast-heading">
          <h2>Forecast</h2>
        </div>
        <div className="segmented weather-forecast-view" role="group" aria-label="Forecast view">
          {(
            [
              ['list', 'List', List],
              ['chart', 'Chart', ChartLine],
            ] as const
          ).map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              className={value === view ? 'segment segment--selected' : 'segment'}
              aria-pressed={value === view}
              onClick={() => onViewChange(value)}
            >
              <Icon size={14} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </header>

      <div className="weather-forecast-tabs" role="group" aria-label="Forecast range">
        {(
          [
            ['twoDays', '2 days'],
            ['days', '6 days'],
            ['detailed', '6 days detailed'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={
              value === range
                ? 'weather-forecast-tab weather-forecast-tab--active'
                : 'weather-forecast-tab'
            }
            aria-pressed={value === range}
            onClick={() => onRangeChange(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {showMissing ? (
        <p className="weather-forecast-message">No forecast for this location</p>
      ) : showError ? (
        <p className="weather-forecast-message weather-station-warning" role="alert">
          Forecast is unavailable
        </p>
      ) : (
        <div className={forecast ? 'weather-forecast-body' : 'weather-forecast-body weather-forecast-body--empty'}>
          {forecast && (
            // Both views share one grid cell: the panel keeps the taller view's height, so switching
            // between them never changes the panel or the station list beside it.
            <div
              ref={panesRef}
              className={panesClass}
              style={fixedHeight != null ? { height: fixedHeight } : undefined}
              aria-hidden={loading ? true : undefined}
            >
              <div
                className={`weather-forecast-pane${view === 'list' ? '' : ' weather-forecast-pane--hidden'}${constrained ? ' weather-forecast-pane--scroll' : ''}`}
                aria-hidden={view !== 'list'}
              >
                {range === 'days' ? (
                  <table className="weather-forecast-table weather-forecast-table--days">
                    <caption className="app-visually-hidden">Six-day forecast by day</caption>
                    <colgroup>
                      <col />
                      <col />
                      <col />
                      <col />
                      <col />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col">Day</th>
                        <th scope="col">Weather</th>
                        <th scope="col" className="num">
                          Precip
                        </th>
                        <th scope="col" className="num">
                          <Moon size={12} aria-hidden="true" />
                          <span>Night</span>
                        </th>
                        <th scope="col" className="num">
                          <Sun size={12} aria-hidden="true" />
                          <span>Day</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {days.map((day) => {
                        const night = recordForPeriod(day.records, 'night')
                        const daytime = recordForPeriod(day.records, 'day')
                        return (
                          <tr key={day.date}>
                            <td className="weather-forecast-table-date">
                              <time dateTime={day.date}>{formatWeekdayDate(day.date)}</time>
                            </td>
                            <td>
                              <span className="weather-forecast-description" title={day.description || undefined}>
                                <WeatherConditionIcon condition={day.description} />
                                <span className="weather-forecast-condition">{day.description || '—'}</span>
                              </span>
                            </td>
                            <td className="num">
                              <ForecastDayPrecipitation records={day.records} />
                            </td>
                            <td className="num">
                              {night && (
                                <span
                                  className="weather-forecast-temp-chip weather-forecast-temp-chip--night"
                                  title="Night temperature"
                                >
                                  <span className="app-visually-hidden">Night </span>
                                  {temperature(night.temp)}
                                </span>
                              )}
                            </td>
                            <td className="num">
                              {daytime && (
                                <span
                                  className="weather-forecast-temp-chip weather-forecast-temp-chip--day"
                                  title="Day temperature"
                                >
                                  <span className="app-visually-hidden">Day </span>
                                  {temperature(daytime.temp)}
                                </span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                ) : (
                  <table className="weather-forecast-table weather-forecast-table--records">
                    <caption className="app-visually-hidden">
                      {range === 'twoDays' ? 'Two-day hourly forecast by day' : 'Six-day detailed forecast by day'}
                    </caption>
                    <colgroup>
                      <col />
                      <col />
                      <col />
                      <col />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col">Time</th>
                        <th scope="col">Weather</th>
                        <th scope="col" className="num">
                          Precip
                        </th>
                        <th scope="col" className="num">
                          Temp
                        </th>
                      </tr>
                    </thead>
                    {days.map((day) => (
                      <tbody key={day.date}>
                        <tr className="weather-forecast-group-row">
                          <th colSpan={4} scope="colgroup">
                            <time dateTime={day.date}>{formatWeekdayDate(day.date)}</time>
                          </th>
                        </tr>
                        {day.records.map((record) => (
                          <tr key={record.date}>
                            <td className="weather-forecast-table-time">
                              <time dateTime={record.date}>{formatInstantTime(record.date)}</time>
                            </td>
                            <td>
                              <span
                                className="weather-forecast-description"
                                title={record.description || undefined}
                              >
                                <WeatherConditionIcon condition={record.description} />
                                <span className="weather-forecast-condition">{record.description || '—'}</span>
                              </span>
                            </td>
                            <td className="num">
                              <ForecastPrecipitation amount={record.precip} />
                            </td>
                            <td className="num weather-forecast-table-temp">
                              <span className="app-visually-hidden">Temperature </span>
                              {temperature(record.temp)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    ))}
                  </table>
                )}
              </div>
              <div
                className={view === 'chart' ? 'weather-forecast-pane' : 'weather-forecast-pane weather-forecast-pane--hidden'}
                aria-hidden={view !== 'chart'}
              >
                <WeatherForecastChart records={records} />
              </div>
            </div>
          )}
          {loading && (
            <div className="weather-forecast-loading" role="status">
              <span className="weather-forecast-spinner" aria-hidden="true" />
              <span>Loading forecast…</span>
            </div>
          )}
        </div>
      )}
    </aside>
  )
}

/** What the last part of a map's file name says about the time of day, e.g. "_06" in "RB_PRC_SYN_2026121100_06.png". */
const IMAGE_PERIODS: Record<string, string> = { '06': 'nighttime', '18': 'daytime' }

/** The period a map covers, from the last part of its file name; null when the name has none. */
function imagePeriod(url: string): string | null {
  const name = url.split(/[?#]/)[0].split('/').pop() ?? ''
  const stem = name.replace(/\.[^.]*$/, '')
  return IMAGE_PERIODS[stem.slice(stem.lastIndexOf('_') + 1)] ?? null
}

/** The full-size image in a modal dialog, closed by Escape, the close button or a click outside the image. */
function ImageModal({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })

  // Escape closes the dialog natively; React's onClose prop does not reliably see that, so listen
  // directly. No close() on cleanup: unmounting removes the dialog from the top layer anyway, and
  // closing it would call onClose (StrictMode's extra cleanup would shut it as soon as it opens).
  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (!element.open) element.showModal()
    const handleClose = () => close.current()
    element.addEventListener('close', handleClose)
    return () => element.removeEventListener('close', handleClose)
  }, [])

  return (
    <dialog
      ref={dialog}
      className="weather-image-modal"
      aria-label={title}
      onClick={(event) => {
        // The dialog itself only receives clicks on the backdrop and the padding around the image.
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <figure className="weather-image-modal-content">
        <figcaption className="weather-image-modal-header">
          <span>{title}</span>
          <button type="button" className="weather-image-modal-close" onClick={onClose} aria-label="Close">
            <X size={18} aria-hidden="true" />
          </button>
        </figcaption>
        <img src={url} alt={title} />
      </figure>
    </dialog>
  )
}

/**
 * The latest radar map or satellite image; clicking it opens the full-size image in a modal. With
 * showPeriod, the title also says whether the map shows nighttime or daytime.
 */
function WeatherImagePanel({
  title,
  load,
  showPeriod = false,
}: {
  title: string
  load: (signal: AbortSignal) => Promise<WeatherImage>
  showPeriod?: boolean
}) {
  const [state, setState] = useState<ImageState>({ status: 'loading' })
  // The URL whose image failed to load in the browser, as opposed to the request for it.
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let controller: AbortController | undefined
    const loadImage = () => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      load(current.signal)
        .then((image) => {
          if (!current.signal.aborted) setState({ status: 'loaded', image })
        })
        .catch((error: unknown) => {
          if (current.signal.aborted) return
          if (error instanceof HttpError && error.status === 404) {
            setState({ status: 'missing' })
          } else {
            console.error(error)
            setState((previous) => (previous.status === 'loaded' ? previous : { status: 'error' }))
          }
        })
    }

    loadImage()
    const timer = window.setInterval(loadImage, WEATHER_REFRESH_MS)
    return () => {
      window.clearInterval(timer)
      controller?.abort()
    }
  }, [load])

  const broken = state.status === 'loaded' && state.image.url === brokenUrl
  const period = state.status === 'loaded' && showPeriod ? imagePeriod(state.image.url) : null
  const shownTitle = period ? `${title} (${period})` : title

  return (
    <section className="weather-image" aria-label={shownTitle} aria-busy={state.status === 'loading'}>
      <h2 title={shownTitle}>
        {shownTitle}
        {state.status === 'loaded' && state.image.takenAt && (
          <>
            {' '}
            <span className="weather-image-time">
              (<time dateTime={state.image.takenAt}>{formatDateTime(state.image.takenAt)}</time>)
            </span>
          </>
        )}
      </h2>
      {state.status === 'loading' ? (
        <p className="weather-forecast-message">Loading image…</p>
      ) : state.status === 'missing' ? (
        <p className="weather-forecast-message">No image available</p>
      ) : state.status === 'error' || broken ? (
        <p className="weather-forecast-message weather-station-warning" role="alert">
          Image is unavailable
        </p>
      ) : (
        <>
          <a
            className="weather-image-link"
            href={state.image.url}
            target="_blank"
            rel="noopener noreferrer"
            title="Open full size"
            onClick={(event) => {
              // Ctrl/⌘/Shift-click and middle-click still open the image in a new tab or window.
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              setOpen(true)
            }}
          >
            <img src={state.image.url} alt={shownTitle} loading="lazy" onError={() => setBrokenUrl(state.image.url)} />
          </a>
          {open && <ImageModal url={state.image.url} title={shownTitle} onClose={() => setOpen(false)} />}
        </>
      )}
    </section>
  )
}

/**
 * Today's sunrise and sunset at the viewer's location, calculated by the backend from their
 * coordinates and local date. Refreshed every 10 minutes so it follows the date past midnight.
 */
function SunTimesPanel({ coords, located }: { coords: Coordinates | null; located: boolean }) {
  const [state, setState] = useState<SunTimesState>({ status: 'loading' })

  useEffect(() => {
    let controller: AbortController | undefined
    const load = () => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      fetchSunTimes(coords, todayIso(), current.signal)
        .then((sun) => {
          if (!current.signal.aborted) setState({ status: 'loaded', sun })
        })
        .catch((error: unknown) => {
          if (current.signal.aborted) return
          console.error(error)
          setState((previous) => (previous.status === 'loaded' ? previous : { status: 'error' }))
        })
    }

    load()
    const timer = window.setInterval(load, WEATHER_REFRESH_MS)
    return () => {
      window.clearInterval(timer)
      controller?.abort()
    }
  }, [coords])

  const sun = state.status === 'loaded' ? state.sun : null
  const polarMessage =
    sun?.status === 'polar-day'
      ? 'The sun does not set today'
      : sun?.status === 'polar-night'
        ? 'The sun does not rise today'
        : null

  return (
    <section className="weather-sun" aria-label="Sunrise and sunset" aria-busy={state.status === 'loading'}>
      <header className="weather-sun-heading">
        <h2>Sunrise &amp; Sunset</h2>
        <span>{located ? 'Today at your location' : 'Today in Minsk (default location)'}</span>
      </header>
      {state.status === 'loading' ? (
        <p className="weather-sun-message">Loading sun times…</p>
      ) : state.status === 'error' ? (
        <p className="weather-sun-message weather-station-warning" role="alert">
          Sun times are unavailable
        </p>
      ) : polarMessage ? (
        <p className="weather-sun-message">{polarMessage}</p>
      ) : (
        sun && (
          <div className="weather-sun-times">
            <div className="weather-sun-time">
              <span className="weather-sun-icon weather-sun-icon--sunrise">
                <Sunrise size={20} aria-hidden="true" />
              </span>
              <span className="weather-sun-label">Sunrise</span>
              {sun.sunrise && (
                <time className="weather-sun-value" dateTime={sun.sunrise}>
                  {formatInstantTime(sun.sunrise)}
                </time>
              )}
            </div>
            <div className="weather-sun-time">
              <span className="weather-sun-icon weather-sun-icon--sunset">
                <Sunset size={20} aria-hidden="true" />
              </span>
              <span className="weather-sun-label">Sunset</span>
              {sun.sunset && (
                <time className="weather-sun-value" dateTime={sun.sunset}>
                  {formatInstantTime(sun.sunset)}
                </time>
              )}
            </div>
            {sun.daylightSeconds != null && (
              <span className="weather-sun-daylight">Daylight {formatDuration(sun.daylightSeconds)}</span>
            )}
          </div>
        )
      )}
    </section>
  )
}

/** Starting estimate of a station row's height until one has been measured, in CSS pixels. */
const STATION_ROW_ESTIMATE = 52
/** Extra rows kept mounted above and below the visible window to avoid blank flashes while scrolling. */
const STATION_OVERSCAN = 6

interface StationListMetrics {
  /** Measured row heights by station id; on narrow screens the selected row also contains the forecast. */
  heights: ReadonlyMap<number, number>
  /** Height of an ordinary row, used for rows that have not been measured yet. */
  estimate: number
  estimateLocked: boolean
}

/**
 * The virtualized station list: only the rows in and around the scroll viewport are mounted, with
 * padding standing in for the rest, so a list of ~900 stations stays a few dozen DOM nodes. Rows are
 * measured as they render because their height changes with the viewport width and the open forecast.
 */
function StationList({
  stations,
  ariaLabel,
  coords,
  selectedId,
  expanded,
  expandable,
  onSelect,
  inlineForecast,
  inlineForecastId,
  cache,
}: {
  stations: WeatherLocation[]
  ariaLabel: string
  coords: Coordinates | null
  selectedId: number | null
  expanded: boolean
  expandable: boolean
  onSelect: (id: number) => void
  inlineForecast?: ReactNode
  inlineForecastId: number | null
  /** Observations shared with the selected station's detail header. */
  cache: Map<number, Weather>
}) {
  const listRef = useRef<HTMLUListElement>(null)
  const [metrics, setMetrics] = useState<StationListMetrics>(() => ({
    heights: new Map(),
    estimate: STATION_ROW_ESTIMATE,
    estimateLocked: false,
  }))
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)

  // The forecast sets the list's height on wide screens and the page does on narrow ones; follow both.
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const observer = new ResizeObserver(() => setViewportHeight(list.clientHeight))
    observer.observe(list)
    setViewportHeight(list.clientHeight)
    return () => observer.disconnect()
  }, [])

  // One passive scroll listener for the whole list, coalesced to a frame.
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    let frame = 0
    const onScroll = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        setScrollTop(list.scrollTop)
      })
    }
    list.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      list.removeEventListener('scroll', onScroll)
    }
  }, [])

  // Filtering or favoriting changes the list; keep the scroll position in sync if the browser clamps it.
  useEffect(() => {
    const list = listRef.current
    if (list) setScrollTop(list.scrollTop)
  }, [stations])

  // Measure rendered rows so the spacers for unmounted rows stay exact.
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const observer = new ResizeObserver((entries) => {
      setMetrics((previous) => {
        let heights: Map<number, number> | null = null
        let estimate = previous.estimate
        let estimateLocked = previous.estimateLocked
        for (const entry of entries) {
          const row = entry.target as HTMLElement
          const id = Number(row.dataset.stationId)
          const height = row.getBoundingClientRect().height
          if (!Number.isFinite(id) || height <= 0) continue
          const old = previous.heights.get(id)
          if (old === undefined || Math.abs(old - height) > 0.5) {
            heights ??= new Map(previous.heights)
            heights.set(id, height)
          }
          // Take the height of an ordinary, bordered row (not the first row and not an expanded one)
          // as the estimate, so zoom or larger fonts do not make the list's total height drift as
          // unmeasured rows are scrolled into view.
          if (
            !estimateLocked &&
            row.getAttribute('aria-posinset') !== '1' &&
            row.querySelector('[aria-expanded="true"]') == null
          ) {
            estimate = height
            estimateLocked = true
          }
        }
        if (!heights && estimate === previous.estimate && estimateLocked === previous.estimateLocked) return previous
        return { heights: heights ?? previous.heights, estimate, estimateLocked }
      })
    })
    for (const row of list.querySelectorAll<HTMLElement>('[data-station-id]')) observer.observe(row)
    return () => observer.disconnect()
  }, [stations, expanded, inlineForecastId])

  const offsets = new Float64Array(stations.length + 1)
  for (let index = 0; index < stations.length; index++) {
    offsets[index + 1] =
      offsets[index] + (metrics.heights.get(stations[index].id) ?? metrics.estimate)
  }

  // Binary search is unnecessary at this size: find the rows whose vertical span meets the viewport.
  let first = 0
  while (first < stations.length && offsets[first + 1] <= scrollTop) first++
  let last = first
  while (last < stations.length && offsets[last] < scrollTop + viewportHeight) last++
  const start = Math.max(0, first - STATION_OVERSCAN)
  const end = Math.min(stations.length, last + STATION_OVERSCAN)
  const rows = stations.slice(start, end)
  const topSpace = offsets[start]
  const bottomSpace = offsets[stations.length] - offsets[end]

  return (
    <ul ref={listRef} className="weather-stations" aria-label={ariaLabel}>
      {topSpace > 0 && <li className="weather-stations-spacer" style={{ height: topSpace }} aria-hidden="true" />}
      {rows.map((station, offset) => (
        <StationRow
          key={station.id}
          station={station}
          position={start + offset + 1}
          total={stations.length}
          coords={coords}
          selected={station.id === selectedId}
          expanded={expanded && station.id === selectedId}
          expandable={expandable}
          onSelect={onSelect}
          cache={cache}
          forecast={station.id === inlineForecastId ? inlineForecast : undefined}
        />
      ))}
      {bottomSpace > 0 && (
        <li className="weather-stations-spacer" style={{ height: bottomSpace }} aria-hidden="true" />
      )}
    </ul>
  )
}

/** The weather at every Belhydromet station, the favorite first and the rest nearest first. */
function WeatherPage() {
  const [state, setState] = useState<StationsState>({ status: 'locating' })
  const [filter, setFilter] = useState('')
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [defaultId] = useDefaultStation()
  // Kept on the page, so picking another station does not send the forecast back to its list.
  const [forecastView, setForecastView] = useState<ForecastView>('list')
  // Kept here too, so the chosen forecast range survives switching stations; the default is "6 days".
  const [forecastRange, setForecastRange] = useState<ForecastRange>('days')
  // The "6 days" pane height, kept across stations and narrow-screen panel remounts.
  const [forecastDaysHeight, setForecastDaysHeight] = useState<number | null>(null)
  // Observations shared by the station rows and the selected station's detail header.
  const [weatherCache] = useState(() => new Map<number, Weather>())
  // On narrow screens the forecast opens under the selected row, which can be closed again.
  const narrow = useMediaQuery(NARROW_QUERY)
  const [collapsed, setCollapsed] = useState(false)
  // "?view=map" shows the weather map tab, so it can be linked to and survives a reload.
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'map' ? 'map' : 'stations'
  const showView = (next: typeof view) =>
    setParams(
      (current) => {
        const updated = new URLSearchParams(current)
        if (next === 'map') updated.set('view', 'map')
        else updated.delete('view')
        return updated
      },
      { replace: true },
    )

  useEffect(() => {
    let disposed = false
    let ready = false
    let controller: AbortController | undefined
    let coords: Coordinates | null = null

    const load = () => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      fetchWeatherStations(coords, current.signal)
        .then((result) => {
          if (!current.signal.aborted) setState({ status: 'loaded', located: coords !== null, coords, result })
        })
        .catch((error: unknown) => {
          if (current.signal.aborted) return
          console.error(error)
          setState((previous) =>
            previous.status === 'loaded'
              ? previous
              : { status: 'error', message: error instanceof Error ? error.message : 'Weather is unavailable' },
          )
        })
    }

    void currentPosition().then((position) => {
      if (disposed) return
      coords = position
      ready = true
      setState({ status: 'loading', located: position !== null })
      load()
    })

    const timer = window.setInterval(() => {
      if (ready) load()
    }, WEATHER_REFRESH_MS)

    return () => {
      disposed = true
      window.clearInterval(timer)
      controller?.abort()
    }
  }, [])

  const query = filter.trim().toLocaleLowerCase()
  const matching =
    state.status === 'loaded'
      ? state.result.stations.filter(
          (station) =>
            !query ||
            station.name.toLocaleLowerCase().includes(query) ||
            station.country.toLocaleLowerCase().includes(query),
        )
      : []
  // The station starred on this page or in the widget comes first; the rest keep their distance order.
  const favorite =
    defaultId != null && state.status === 'loaded'
      ? state.result.stations.find((station) => station.id === defaultId)
      : undefined
  const stations = favorite
    ? [
        ...matching.filter((station) => station.id === favorite.id),
        ...matching.filter((station) => station.id !== favorite.id),
      ]
    : matching
  const favoriteFirst = favorite != null && stations[0]?.id === favorite.id
  // The first row until the viewer picks one, or when the filter hides the one they picked.
  const selected = stations.find((station) => station.id === selectedId) ?? stations[0]
  const expanded = !narrow || !collapsed

  const select = (id: number) => {
    if (narrow && id === selected.id) {
      setCollapsed((current) => !current)
    } else {
      setSelectedId(id)
      setCollapsed(false)
    }
  }

  const coords = state.status === 'loaded' ? state.coords : null
  const stationSearch = (
    <label className="weather-search">
      <Search className="weather-search-icon" size={16} aria-hidden="true" />
      <span className="app-visually-hidden">Find a station</span>
      <input
        type="search"
        placeholder="Find a station"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        disabled={state.status !== 'loaded'}
      />
    </label>
  )

  const inlineForecast =
    narrow && expanded && selected ? (
      <ForecastPanel
        key={selected.id}
        station={selected}
        coords={coords}
        cache={weatherCache}
        inline
        view={forecastView}
        onViewChange={setForecastView}
        range={forecastRange}
        onRangeChange={setForecastRange}
        daysHeight={forecastDaysHeight}
        onDaysHeightChange={setForecastDaysHeight}
      />
    ) : null

  return (
    <div className={view === 'map' ? 'weather-page weather-page--map' : 'weather-page'}>
      <Link className="weather-back" to="/">
        <ArrowLeft size={16} aria-hidden="true" />
        Dashboard
      </Link>

      <header className="weather-header">
        <div className="weather-header-title">
          <h1>Weather</h1>
          {view === 'map' ? (
            <p className="weather-subtitle">The latest temperature at every station in Belarus</p>
          ) : (
            (state.status === 'loading' || state.status === 'loaded') && (
              <p className="weather-subtitle">
                {favoriteFirst
                  ? 'Your favorite station first, then the rest by distance'
                  : state.located
                    ? 'Stations sorted by distance from you'
                    : 'Your location is unavailable, so stations are sorted by distance from Minsk'}
              </p>
            )
          )}
        </div>
        <div className="weather-header-controls">
          {view === 'stations' && narrow && stationSearch}
          <div className="segmented" role="group" aria-label="Weather view">
            {(
              [
                ['stations', 'Stations'],
                ['map', 'Weather map'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={value === view ? 'segment segment--selected' : 'segment'}
                aria-pressed={value === view}
                onClick={() => showView(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {view === 'map' ? (
        <Suspense fallback={<p className="weather-message">Loading map…</p>}>
          <WeatherMap />
        </Suspense>
      ) : state.status === 'locating' || state.status === 'loading' ? (
        <p className="weather-message">{state.status === 'locating' ? 'Finding your location…' : 'Loading stations…'}</p>
      ) : state.status === 'error' ? (
        <p className="weather-message weather-station-warning" role="alert">
          {state.message}
        </p>
      ) : stations.length === 0 ? (
        <p className="weather-message">No location matches “{filter.trim()}”.</p>
      ) : (
        <>
          <div className="weather-content">
            <section className="weather-explorer" aria-label="Weather stations and forecast">
              {/* Kept mounted while the next station's forecast loads, so the panel does not collapse. */}
              {!narrow && (
                <ForecastPanel
                  station={selected}
                  coords={coords}
                  cache={weatherCache}
                  view={forecastView}
                  onViewChange={setForecastView}
                  range={forecastRange}
                  onRangeChange={setForecastRange}
                  daysHeight={forecastDaysHeight}
                  onDaysHeightChange={setForecastDaysHeight}
                />
              )}
              <div className="weather-stations-pane">
                <header className="weather-stations-head">
                  <div className="weather-stations-heading">
                    <span className="weather-stations-title">Stations</span>
                    <span className="weather-stations-count">
                      {stations.length} {stations.length === 1 ? 'station' : 'stations'}
                    </span>
                  </div>
                  {!narrow && stationSearch}
                  <span className="weather-stations-sort">
                    {favoriteFirst ? 'Favorite first, then nearest first' : 'Nearest first'}
                  </span>
                </header>
                <StationList
                  stations={stations}
                  ariaLabel={favoriteFirst ? 'Weather stations, favorite first' : 'Weather stations, nearest first'}
                  coords={coords}
                  cache={weatherCache}
                  selectedId={selected ? selected.id : null}
                  expanded={expanded}
                  expandable={narrow}
                  onSelect={select}
                  inlineForecast={inlineForecast}
                  inlineForecastId={narrow && expanded && selected ? selected.id : null}
                />
              </div>
            </section>
            <SunTimesPanel coords={coords} located={state.located} />
            <div className="weather-images">
              <div className="weather-images-heading">
                <h2>Weather maps</h2>
                <span>Latest radar, satellite and precipitation images</span>
              </div>
              <WeatherImagePanel title="Radar" load={fetchRadarImage} />
              <WeatherImagePanel title="Satellite" load={fetchSatelliteImage} />
              <WeatherImagePanel title="Current weather map" load={currentWeatherMapImage} />
              <WeatherImagePanel title="Snow cover map" load={fetchSnowCoverImage} />
              <WeatherImagePanel title="Precipitation (Belarus)" load={fetchBelarusPrecipitationImage} showPeriod />
              <WeatherImagePanel title="Precipitation (Region)" load={fetchRegionPrecipitationImage} showPeriod />
            </div>
          </div>
          <p className="weather-source">Source: {state.result.source.name}</p>
        </>
      )}
    </div>
  )
}

export default WeatherPage
