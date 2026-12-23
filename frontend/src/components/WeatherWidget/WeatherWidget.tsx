import { ChevronDown, ChevronRight, CloudSun, Droplets, MapPin, Moon, Sun, Sunrise, Sunset } from 'lucide-react'
import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router'
import { HttpError } from '../../api/rates.ts'
import {
  type Coordinates,
  type StationForecast,
  type SunTimes,
  fetchStationForecast,
  fetchSunTimes,
} from '../../api/weather.ts'
import {
  formatDateTime,
  formatHumidity,
  formatInstantTime,
  formatTemperature,
  formatWeekdayDate,
  todayIso,
} from '../../utils/format.ts'
import WeatherConditionIcon from '../../weather/WeatherConditionIcon.tsx'
import { forecastDays, temperaturePeriod } from '../../weather/forecastDays.ts'
import { WEATHER_REFRESH_MS } from '../../weather/refresh.ts'
import { useShownWeather } from '../../weather/useShownWeather.ts'
import './WeatherWidget.scss'

type ForecastState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error' }
  | { status: 'loaded'; forecast: StationForecast }

type SunTimesState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'loaded'; sun: SunTimes }

const temperature = (celsius: number | null) => (celsius != null ? formatTemperature(celsius) : '—')

/** Today's sunrise and sunset at the shown station, refreshed every 10 minutes. */
function WidgetSunTimes({ coords }: { coords: Coordinates | null }) {
  const [state, setState] = useState<SunTimesState>({ status: 'loading' })
  const lat = coords?.lat
  const lng = coords?.lng

  useEffect(() => {
    if (lat == null || lng == null) return
    let controller: AbortController | undefined
    const load = () => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      fetchSunTimes({ lat, lng }, todayIso(), current.signal)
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
  }, [lat, lng])

  const sun = state.status === 'loaded' ? state.sun : null
  const polarMessage =
    sun?.status === 'polar-day'
      ? 'The sun does not set today'
      : sun?.status === 'polar-night'
        ? 'The sun does not rise today'
        : null

  return (
    <span className="weather-widget-sun" aria-busy={state.status === 'loading'}>
      {polarMessage ? (
        <span className="weather-widget-sun-polar">{polarMessage}</span>
      ) : (
        <>
          <span className="weather-widget-sun-time">
            <Sunrise className="weather-widget-sun-icon" size={14} aria-hidden="true" />
            <span className="weather-widget-sun-label">Sunrise</span>
            <time className="weather-widget-sun-value" dateTime={sun?.sunrise ?? undefined}>
              {sun?.sunrise ? formatInstantTime(sun.sunrise) : '—'}
            </time>
          </span>
          <span className="weather-widget-sun-time">
            <Sunset className="weather-widget-sun-icon weather-widget-sun-icon--sunset" size={14} aria-hidden="true" />
            <span className="weather-widget-sun-label">Sunset</span>
            <time className="weather-widget-sun-value" dateTime={sun?.sunset ?? undefined}>
              {sun?.sunset ? formatInstantTime(sun.sunset) : '—'}
            </time>
          </span>
        </>
      )}
    </span>
  )
}

/** The station's forecast by day, fetched afresh each time it opens and refreshed every 10 minutes. */
function WidgetForecast({ stationId, id }: { stationId: number; id: string }) {
  const [state, setState] = useState<ForecastState>({ status: 'loading' })

  useEffect(() => {
    let controller: AbortController | undefined
    const load = () => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      fetchStationForecast(stationId, current.signal)
        .then((forecast) => {
          if (!current.signal.aborted) setState({ status: 'loaded', forecast })
        })
        .catch((error: unknown) => {
          if (current.signal.aborted) return
          if (error instanceof HttpError && error.status === 404) {
            setState({ status: 'missing' })
            return
          }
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
  }, [stationId])

  const days = state.status === 'loaded' ? forecastDays(state.forecast.records) : []

  return (
    <div id={id} className="weather-widget-forecast" aria-busy={state.status === 'loading'}>
      {state.status === 'loading' ? (
        <p className="weather-widget-forecast-message">Loading forecast…</p>
      ) : state.status === 'missing' || (state.status === 'loaded' && days.length === 0) ? (
        <p className="weather-widget-forecast-message">No forecast for this location</p>
      ) : state.status === 'error' ? (
        <p className="weather-widget-forecast-message weather-widget-warning" role="alert">
          Forecast is unavailable
        </p>
      ) : (
        <ol className="weather-widget-forecast-days">
          {days.map((day) => (
            <li key={day.date} className="weather-widget-forecast-day">
              <span className="weather-widget-forecast-when">
                <time dateTime={day.date}>{formatWeekdayDate(day.date)}</time>
                <span className="weather-widget-forecast-description">
                  <WeatherConditionIcon condition={day.description} />
                  {day.description || '—'}
                </span>
              </span>
              <span className="weather-widget-forecast-temps">
                <span className="app-visually-hidden">Temperature </span>
                {day.records.map((record, index) => {
                  const period = temperaturePeriod(record.date)
                  const label = period === 'night' ? 'Night' : 'Day'
                  return (
                    <Fragment key={record.date}>
                      {index > 0 && (
                        <span className="weather-widget-forecast-temp-sep" aria-hidden="true">
                          /
                        </span>
                      )}
                      <span
                        className={`weather-widget-forecast-temp weather-widget-forecast-temp--${period}`}
                        title={`${label} temperature`}
                      >
                        {period === 'night' ? (
                          <Moon size={12} aria-hidden="true" />
                        ) : (
                          <Sun size={12} aria-hidden="true" />
                        )}
                        <span className="app-visually-hidden">{label} </span>
                        {temperature(record.temp)}
                      </span>
                    </Fragment>
                  )
                })}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/**
 * Current temperature, conditions and today's sunrise and sunset at the station starred on the weather page,
 * or else the Belhydromet station nearest the viewer (also the fallback while the starred one has no observation),
 * refreshed every 10 minutes; opens the page with the weather at other stations. The button along the bottom
 * drops down the station's forecast.
 */
function WeatherWidget() {
  const state = useShownWeather()
  const [expanded, setExpanded] = useState(false)
  const widget = useRef<HTMLDivElement>(null)
  const forecastId = useId()

  // The forecast covers what is below the widget, so Escape or a click elsewhere folds it back.
  useEffect(() => {
    if (!expanded) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false)
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!widget.current?.contains(event.target as Node)) setExpanded(false)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [expanded])

  const weather = state.status === 'loaded' ? state.weather : null

  return (
    <div ref={widget} className={expanded ? 'weather-widget weather-widget--expanded' : 'weather-widget'}>
      <Link
        className="weather-widget-link"
        to="/weather"
        aria-label={`${weather ? `Weather in ${weather.location.name}` : 'Current weather'}. View other locations`}
        aria-busy={state.status === 'loading'}
      >
        <span className="weather-widget-title">
          <CloudSun className="weather-widget-icon" size={16} aria-hidden="true" />
          <span className="weather-widget-title-text">Weather</span>
          <ChevronRight className="weather-widget-chevron" size={18} aria-hidden="true" />
        </span>
        <span className="weather-widget-location">
          <MapPin className="weather-widget-icon" size={16} aria-hidden="true" />
          <span className="weather-widget-location-name">
            {weather ? `${weather.location.name}, ${weather.location.country}` : '—'}
          </span>
        </span>
        <span className="weather-widget-reading">
          <span className="weather-widget-temperature">{weather ? formatTemperature(weather.temperature) : '—'}</span>
          <span className="weather-widget-details">
            {weather?.condition && (
              <span className="weather-widget-condition" title={weather.condition}>
                <WeatherConditionIcon condition={weather.condition} size={16} />
                <span className="weather-widget-condition-name">{weather.condition}</span>
              </span>
            )}
            <span className="weather-widget-humidity">
              <Droplets className="weather-widget-icon" size={16} aria-hidden="true" />
              <span className="app-visually-hidden">Humidity </span>
              {weather?.humidity != null ? formatHumidity(weather.humidity) : '—'}
            </span>
          </span>
        </span>
        <WidgetSunTimes coords={weather ? weather.location : null} />
      </Link>
      <div className="weather-widget-footer">
        {weather ? (
          <time className="weather-widget-date" dateTime={weather.measuredAt}>
            Measured {formatDateTime(weather.measuredAt)}
          </time>
        ) : state.status === 'loading' ? (
          <span className="weather-widget-date">Loading…</span>
        ) : (
          <span className="weather-widget-date weather-widget-warning" role="status">
            Weather is currently unavailable
          </span>
        )}
      </div>
      {/* Always there, so the card keeps its height while the weather loads. */}
      <button
        type="button"
        className="weather-widget-toggle"
        disabled={!weather}
        aria-expanded={expanded}
        aria-controls={expanded ? forecastId : undefined}
        onClick={() => setExpanded((open) => !open)}
      >
        Forecast
        <ChevronDown className="weather-widget-toggle-icon" size={16} aria-hidden="true" />
      </button>
      {expanded && weather && <WidgetForecast id={forecastId} stationId={weather.location.id} />}
    </div>
  )
}

export default WeatherWidget
