import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import type { ForecastDay } from '../../api/weather.ts'
import { valueTicks } from '../../utils/chart.ts'
import { formatTemperature, formatWeekday, formatWeekdayDate } from '../../utils/format.ts'
import './WeatherForecastChart.scss'

const margin = { top: 20, right: 16, bottom: 26, left: 38 }
const height = 220
const tooltipWidth = 164

const temperature = (celsius: number | null) => (celsius != null ? formatTemperature(celsius) : '—')

/**
 * A day's high and low temperatures as two lines over a shaded band, with a crosshair tooltip
 * driven by the pointer or the arrow keys. Days without a reading are left as gaps.
 */
function WeatherForecastChart({ days }: { days: ForecastDay[] }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [active, setActive] = useState<number | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  const hasTemperatures = days.some((day) => day.tempMax != null || day.tempMin != null)

  const chart = useMemo(() => {
    if (days.length === 0 || width === 0) return null

    const plotWidth = Math.max(0, width - margin.left - margin.right)
    const plotHeight = height - margin.top - margin.bottom
    const baseline = margin.top + plotHeight

    const x = (index: number) =>
      margin.left + (days.length === 1 ? plotWidth / 2 : (index / (days.length - 1)) * plotWidth)

    const values = days.flatMap((day) =>
      [day.tempMin, day.tempMax].filter((value): value is number => value != null),
    )
    if (values.length === 0) return null
    const { ticks: yTicks, low, high } = valueTicks(Math.min(...values), Math.max(...values), 4)
    const y = (celsius: number) => margin.top + (1 - (celsius - low) / (high - low)) * plotHeight

    // A gap in the readings starts a new subpath, so a line never joins across a missing day.
    const linePath = (key: 'tempMax' | 'tempMin') => {
      let path = ''
      let joined = false
      days.forEach((day, index) => {
        const value = day[key]
        if (value == null) {
          joined = false
          return
        }
        path += `${joined ? 'L' : 'M'}${x(index).toFixed(1)},${y(value).toFixed(1)}`
        joined = true
      })
      return path
    }

    // The band between the high and the low, drawn only between neighbouring days that have both.
    let bandPath = ''
    for (let i = 0; i + 1 < days.length; i++) {
      const from = days[i]
      const to = days[i + 1]
      if (from.tempMax == null || from.tempMin == null || to.tempMax == null || to.tempMin == null) continue
      bandPath +=
        `M${x(i).toFixed(1)},${y(from.tempMax).toFixed(1)} ` +
        `L${x(i + 1).toFixed(1)},${y(to.tempMax).toFixed(1)} ` +
        `L${x(i + 1).toFixed(1)},${y(to.tempMin).toFixed(1)} ` +
        `L${x(i).toFixed(1)},${y(from.tempMin).toFixed(1)} Z`
    }

    // Labels every day where there is room, and every other one (or further apart) where there is not.
    const slot = days.length === 1 ? plotWidth : plotWidth / (days.length - 1)
    const stride = Math.max(1, Math.ceil(26 / slot))
    const xTicks = days.flatMap((day, index) =>
      index % stride === 0 ? [{ index, label: formatWeekday(day.date) }] : [],
    )

    return {
      plotWidth,
      baseline,
      x,
      y,
      yTicks,
      xTicks,
      maxPath: linePath('tempMax'),
      minPath: linePath('tempMin'),
      bandPath,
      coldest: Math.min(...values),
      warmest: Math.max(...values),
    }
  }, [days, width])

  // Days change under a held index when another station is picked; drop it rather than point past the end.
  const activeIndex = active !== null && active < days.length ? active : null
  const activeDay = activeIndex !== null ? days[activeIndex] : null
  const activeX = chart && activeIndex !== null ? chart.x(activeIndex) : 0

  function handlePointerMove(event: PointerEvent<SVGSVGElement>) {
    if (!chart || chart.plotWidth <= 0 || days.length === 0) return
    const offset = event.clientX - event.currentTarget.getBoundingClientRect().left - margin.left
    // Days are evenly spaced, so the nearest one is a matter of rounding.
    const index =
      days.length === 1 ? 0 : Math.round((offset / chart.plotWidth) * (days.length - 1))
    setActive(Math.min(days.length - 1, Math.max(0, index)))
  }

  function handleKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    const last = days.length - 1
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

  const first = days[0]
  const last = days[days.length - 1]
  const span =
    first && last && first !== last
      ? `from ${formatWeekdayDate(first.date)} to ${formatWeekdayDate(last.date)}`
      : first
        ? `for ${formatWeekdayDate(first.date)}`
        : ''

  return (
    <div className="weather-chart">
      <div className="weather-chart-legend" aria-hidden="true">
        <span className="weather-chart-legend-item weather-chart-legend-item--high">High</span>
        <span className="weather-chart-legend-item weather-chart-legend-item--low">Low</span>
      </div>

      <div className="weather-chart-plot" ref={containerRef}>
        {chart && (
          <svg
            width={width}
            height={height}
            role="img"
            tabIndex={0}
            aria-label={`Forecast high and low temperatures ${span}, from ${formatTemperature(chart.coldest)} to ${formatTemperature(chart.warmest)}. Use the arrow keys to read individual days.`}
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setActive(null)}
            onKeyDown={handleKeyDown}
            onFocus={() => setActive(days.length - 1)}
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
                  {tick.label}°
                </text>
              </g>
            ))}

            {chart.xTicks.map((tick) => (
              <text
                key={tick.index}
                className="weather-chart-axis-label"
                x={chart.x(tick.index)}
                y={chart.baseline + 18}
                textAnchor="middle"
              >
                {tick.label}
              </text>
            ))}

            {chart.bandPath && <path className="weather-chart-band" d={chart.bandPath} />}
            {chart.maxPath && <path className="weather-chart-line weather-chart-line--high" d={chart.maxPath} />}
            {chart.minPath && <path className="weather-chart-line weather-chart-line--low" d={chart.minPath} />}

            {days.map((day, index) => (
              <g key={day.date}>
                {day.tempMax != null && (
                  <circle
                    className="weather-chart-dot weather-chart-dot--high"
                    cx={chart.x(index)}
                    cy={chart.y(day.tempMax)}
                    r={3}
                  />
                )}
                {day.tempMin != null && (
                  <circle
                    className="weather-chart-dot weather-chart-dot--low"
                    cx={chart.x(index)}
                    cy={chart.y(day.tempMin)}
                    r={3}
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

        {chart && activeDay && (
          <div
            className="weather-chart-tooltip"
            style={{
              width: tooltipWidth,
              // Sit beside the crosshair, flipping to its left near the right edge.
              left: Math.max(
                0,
                activeX + 12 + tooltipWidth > width ? activeX - 12 - tooltipWidth : activeX + 12,
              ),
              top: margin.top,
            }}
            aria-hidden="true"
          >
            <span className="weather-chart-tooltip-date">{formatWeekdayDate(activeDay.date)}</span>
            <span className="weather-chart-tooltip-row">
              <span className="weather-chart-key weather-chart-key--high">High</span>
              <span className="weather-chart-tooltip-value">{temperature(activeDay.tempMax)}</span>
            </span>
            <span className="weather-chart-tooltip-row">
              <span className="weather-chart-key weather-chart-key--low">Low</span>
              <span className="weather-chart-tooltip-value">{temperature(activeDay.tempMin)}</span>
            </span>
            {activeDay.description && (
              <span className="weather-chart-tooltip-description">{activeDay.description}</span>
            )}
          </div>
        )}
      </div>

      <div className="app-visually-hidden" aria-live="polite">
        {activeDay &&
          `${formatWeekdayDate(activeDay.date)}: high ${temperature(activeDay.tempMax)}, low ${temperature(activeDay.tempMin)}${activeDay.description ? `, ${activeDay.description}` : ''}`}
      </div>
    </div>
  )
}

export default WeatherForecastChart
