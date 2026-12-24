import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import type { ForecastRecord } from '../../api/weather.ts'
import { valueTicks } from '../../utils/chart.ts'
import {
  formatDateTime,
  formatInstantTime,
  formatInstantWeekdayDate,
  formatPrecipitation,
  formatTemperature,
} from '../../utils/format.ts'
import WeatherConditionIcon from '../../weather/WeatherConditionIcon.tsx'
import './WeatherForecastChart.scss'

const margin = { top: 20, right: 16, bottom: 42, left: 38 }
const minHeight = 220
const tooltipWidth = 164

const temperature = (celsius: number | null) => (celsius != null ? formatTemperature(celsius) : '—')

/** A forecast record plotted on the chart, plus the extra synthetic point for the current time. */
type ChartPoint = ForecastRecord & { time: number; isNow?: boolean }

/**
 * The temperature of every forecast record as a line, with a crosshair tooltip driven by the
 * pointer or the arrow keys. Missing readings are left as gaps.
 */
function WeatherForecastChart({ records }: { records: ForecastRecord[] }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [plot, setPlot] = useState({ width: 0, height: 0 })
  const [active, setActive] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // Keep the "Now" point current without reloading the forecast.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const observer = new ResizeObserver(([entry]) =>
      setPlot({ width: entry.contentRect.width, height: entry.contentRect.height }),
    )
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  const width = plot.width
  const height = plot.height || minHeight
  const hasTemperatures = records.some((record) => record.temp != null)

  // The records plus an extra point at the current time (when the chart spans it), its temperature
  // interpolated between the surrounding records so it sits on the line.
  const points = useMemo<ChartPoint[]>(() => {
    const withTimes = records.map((record) => ({ ...record, time: Date.parse(record.date) }))
    if (withTimes.length === 0 || now < withTimes[0].time || now > withTimes[withTimes.length - 1].time)
      return withTimes

    let temp: number | null = null
    for (let i = 0; i < withTimes.length - 1; i++) {
      const a = withTimes[i]
      const b = withTimes[i + 1]
      if (now >= a.time && now <= b.time) {
        temp =
          a.temp != null && b.temp != null && b.time > a.time
            ? a.temp + ((b.temp - a.temp) * (now - a.time)) / (b.time - a.time)
            : (a.temp ?? b.temp)
        break
      }
    }
    if (temp == null) {
      const nearest = withTimes.reduce<ChartPoint | null>(
        (best, point) =>
          point.temp != null && (best === null || Math.abs(point.time - now) < Math.abs(best.time - now))
            ? point
            : best,
        null,
      )
      temp = nearest?.temp ?? null
    }

    const nowPoint: ChartPoint = {
      date: new Date(now).toISOString(),
      temp,
      precip: null,
      description: '',
      time: now,
      isNow: true,
    }
    const insertAt = withTimes.findIndex((point) => point.time > now)
    return insertAt === -1 ? [...withTimes, nowPoint] : [...withTimes.slice(0, insertAt), nowPoint, ...withTimes.slice(insertAt)]
  }, [records, now])

  const chart = useMemo(() => {
    if (points.length === 0 || width === 0) return null

    const plotWidth = Math.max(0, width - margin.left - margin.right)
    const plotHeight = height - margin.top - margin.bottom
    const baseline = margin.top + plotHeight

    const times = points.map((point) => point.time)
    const start = times[0]
    const end = times[times.length - 1]
    const x = (time: number) =>
      margin.left + (end === start ? plotWidth / 2 : ((time - start) / (end - start)) * plotWidth)

    const values = points.flatMap((point) => (point.temp != null ? [point.temp] : []))
    if (values.length === 0) return null
    const { ticks: yTicks, low, high } = valueTicks(Math.min(...values), Math.max(...values), 4)
    const y = (celsius: number) => margin.top + (1 - (celsius - low) / (high - low)) * plotHeight

    // A gap in the readings starts a new subpath, so a line never joins across a missing record.
    let tempPath = ''
    let joined = false
    points.forEach((point, index) => {
      if (point.temp == null) {
        joined = false
        return
      }
      tempPath += `${joined ? 'L' : 'M'}${x(times[index]).toFixed(1)},${y(point.temp).toFixed(1)}`
      joined = true
    })

    // Date labels at the first record of each day, and time labels under each record; both skip
    // ticks where the labels would collide.
    const dayTicks: { time: number; label: string }[] = []
    let lastDay = ''
    records.forEach((record, index) => {
      const at = new Date(record.date)
      const day = `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`
      if (day === lastDay) return
      lastDay = day
      dayTicks.push({ time: times[index], label: formatInstantWeekdayDate(record.date) })
    })
    const dateStride = Math.max(1, Math.ceil(dayTicks.length / Math.max(2, Math.floor(plotWidth / 66))))
    const dateTicks = dayTicks.filter((_, index) => index % dateStride === 0)

    const timeTicks = records.map((record, index) => ({
      time: times[index],
      label: formatInstantTime(record.date),
    }))
    // Skip a stride that lands on the same time of day every tick (two-a-day records with an even
    // stride, or four-a-day with a multiple of four), so the labels show different forecast hours.
    let timeStride = Math.max(1, Math.ceil(timeTicks.length / Math.max(2, Math.floor(plotWidth / 38))))
    const stepHours = records.length > 1 ? (times[1] - times[0]) / 3_600_000 : 0
    while (stepHours > 0 && (stepHours * timeStride) % 24 === 0) timeStride++
    const shownTimeTicks = timeTicks.filter((_, index) => index % timeStride === 0)

    // The record nearest a pointer offset, for the crosshair.
    const nearest = (offset: number) => {
      const ratio = Math.min(1, Math.max(0, offset / plotWidth))
      const target = start + ratio * (end - start)
      let index = 0
      for (let i = 1; i < times.length; i++) {
        if (Math.abs(times[i] - target) < Math.abs(times[index] - target)) index = i
      }
      return index
    }

    return {
      plotWidth,
      baseline,
      x,
      y,
      yTicks,
      dateTicks,
      timeTicks: shownTimeTicks,
      nearest,
      tempPath,
      coldest: Math.min(...values),
      warmest: Math.max(...values),
    }
  }, [points, records, width, height])

  // Points change under a held index when another station is picked; drop it rather than point past the end.
  const activeIndex = active !== null && active < points.length ? active : null
  const activePoint = activeIndex !== null ? points[activeIndex] : null
  const activeX = chart && activePoint ? chart.x(activePoint.time) : 0

  function handlePointerMove(event: PointerEvent<SVGSVGElement>) {
    if (!chart || chart.plotWidth <= 0 || points.length === 0) return
    const offset = event.clientX - event.currentTarget.getBoundingClientRect().left - margin.left
    setActive(chart.nearest(offset))
  }

  function handleKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    const last = points.length - 1
    const current = activeIndex ?? last
    const next: Record<string, number> = {
      ArrowLeft: current - 1,
      ArrowRight: current + 1,
      Home: 0,
      End: last,
    }
    if (event.key in next) {
      event.preventDefault()
      setActive(Math.min(last, Math.max(0, next[event.key])))
    }
  }

  if (!hasTemperatures) return <p className="weather-forecast-message">No temperatures in this forecast</p>

  const first = records[0]
  const last = records[records.length - 1]
  const span =
    first && last && first !== last
      ? `from ${formatDateTime(first.date)} to ${formatDateTime(last.date)}`
      : first
        ? `for ${formatDateTime(first.date)}`
        : ''

  return (
    <div className="weather-chart">
      <div className="weather-chart-legend" aria-hidden="true">
        <span className="weather-chart-legend-item weather-chart-legend-item--temp">Temperature</span>
      </div>

      <div className="weather-chart-plot" ref={containerRef}>
        {chart && (
          <svg
            width={width}
            height={height}
            role="img"
            tabIndex={0}
            aria-label={`Forecast temperatures ${span}, from ${formatTemperature(chart.coldest)} to ${formatTemperature(chart.warmest)}. Use the arrow keys to read individual records.`}
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setActive(null)}
            onKeyDown={handleKeyDown}
            onFocus={() => setActive(points.length - 1)}
            onBlur={() => setActive(null)}
          >
            {chart.yTicks.map((tick) => (
              <g key={tick.value}>
                <line
                  className="weather-chart-grid"
                  x1={margin.left}
                  x2={margin.left + chart.plotWidth}
                  y1={chart.y(tick.value)}
                  y2={chart.y(tick.value)}
                />
                <text
                  className="weather-chart-axis-label"
                  x={margin.left - 8}
                  y={chart.y(tick.value)}
                  dy="0.32em"
                  textAnchor="end"
                >
                  {tick.value > 0 ? '+' : ''}
                  {tick.label}°
                </text>
              </g>
            ))}

            {chart.dateTicks.map((tick) => (
              <text
                key={`date-${tick.time}`}
                className="weather-chart-axis-label"
                x={chart.x(tick.time)}
                y={chart.baseline + 16}
                textAnchor="middle"
              >
                {tick.label}
              </text>
            ))}

            {chart.timeTicks.map((tick) => (
              <text
                key={`time-${tick.time}`}
                className="weather-chart-axis-label weather-chart-axis-time"
                x={chart.x(tick.time)}
                y={chart.baseline + 30}
                textAnchor="middle"
              >
                {tick.label}
              </text>
            ))}

            {chart.tempPath && <path className="weather-chart-line weather-chart-line--temp" d={chart.tempPath} />}

            {points.map((point) => (
              <g key={point.isNow ? 'now' : point.date}>
                {point.temp != null && (
                  <circle
                    className={`weather-chart-dot weather-chart-dot--temp${point.isNow ? ' weather-chart-dot--now' : ''}`}
                    cx={chart.x(point.time)}
                    cy={chart.y(point.temp)}
                    r={point.isNow ? 4.5 : 3}
                  />
                )}
              </g>
            ))}

            {activeIndex !== null && (
              <line
                className="weather-chart-crosshair"
                x1={activeX}
                x2={activeX}
                y1={margin.top}
                y2={chart.baseline}
              />
            )}
          </svg>
        )}

        {chart && activePoint && (
          <div
            className="weather-chart-tooltip"
            style={{
              // The "Now" tooltip holds a single word, so let it shrink to fit.
              width: activePoint.isNow ? 'auto' : tooltipWidth,
              // Sit beside the crosshair, flipping to its left near the right edge.
              left: Math.max(
                0,
                activeX + 12 + tooltipWidth > width ? activeX - 12 - tooltipWidth : activeX + 12,
              ),
              top: margin.top,
            }}
            aria-hidden="true"
          >
            {activePoint.isNow ? (
              <span className="weather-chart-tooltip-date">Now</span>
            ) : (
              <>
                <span className="weather-chart-tooltip-date">{formatDateTime(activePoint.date)}</span>
                {activePoint.precip != null && (
                  <span className="weather-chart-tooltip-row">
                    <span className="weather-chart-key">Precipitation</span>
                    <span className="weather-chart-tooltip-value">{formatPrecipitation(activePoint.precip)}</span>
                  </span>
                )}
                <span className="weather-chart-tooltip-row">
                  <span className="weather-chart-key">Temperature</span>
                  <span className="weather-chart-tooltip-value">{temperature(activePoint.temp)}</span>
                </span>
                {activePoint.description && (
                  <span className="weather-chart-tooltip-description">
                    {activePoint.description}
                    <WeatherConditionIcon condition={activePoint.description} size={16} />
                  </span>
                )}
              </>
            )}
          </div>
        )}
      </div>

      <div className="app-visually-hidden" aria-live="polite">
        {activePoint &&
          (activePoint.isNow
            ? 'Now'
            : `${formatDateTime(activePoint.date)}: ${activePoint.precip != null ? `precipitation ${formatPrecipitation(activePoint.precip)}, ` : ''}${temperature(activePoint.temp)}${activePoint.description ? `, ${activePoint.description}` : ''}`)}
      </div>
    </div>
  )
}

export default WeatherForecastChart
