import { ArrowLeft, Bus, Car, ChevronDown, Truck } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { BORDER_COUNTRIES, DEFAULT_BORDER_POINT, findBorderPoint, polishCrossing } from '../../border/points.ts'
import { minskTime, minskTodayIso, useBorderQueues } from '../../border/useBorderQueues.ts'
import { usePolandWaits } from '../../border/usePolandWaits.ts'
import DatePicker from '../../components/DatePicker/DatePicker.tsx'
import { formatDate, formatHours } from '../../utils/format.ts'
import './BorderPage.scss'

/** Whether value is a real calendar date as YYYY-MM-DD, today or earlier in Minsk. */
function isSelectableDate(value: string | null, today: string): value is string {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value > today) return false
  const [year, month, day] = value.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
}

/** Queues by time of day at one border crossing point for one day, with selectors grouped by country and by date. */
function BorderPage() {
  const [params, setParams] = useSearchParams()
  const point = findBorderPoint(params.get('point')) ?? DEFAULT_BORDER_POINT
  const today = minskTodayIso()
  const dateParam = params.get('date')
  const date = isSelectableDate(dateParam, today) ? dateParam : today
  const isToday = date === today

  const state = useBorderQueues([point.key], date)
  const queues = state.status === 'loaded' ? state.data[0] : undefined
  const records = queues?.records ?? []

  const polandState = usePolandWaits()
  const crossing = polishCrossing(point.key)
  const polandWait =
    polandState.status === 'loaded' ? polandState.data.points.find((wait) => wait.point === point.key) : undefined

  const selectPoint = (next: string) =>
    setParams(
      (current) => {
        const updated = new URLSearchParams(current)
        if (next === DEFAULT_BORDER_POINT.key) updated.delete('point')
        else updated.set('point', next)
        return updated
      },
      { replace: true },
    )

  const selectDate = (next: string) =>
    setParams(
      (current) => {
        const updated = new URLSearchParams(current)
        if (!next || next === today) updated.delete('date')
        else updated.set('date', next)
        return updated
      },
      { replace: true },
    )

  return (
    <div className="border-page">
      <Link className="border-back" to="/">
        <ArrowLeft size={16} aria-hidden="true" />
        Dashboard
      </Link>

      <header className="border-header">
        <div className="border-header-title">
          <h1>Border queues</h1>
          {queues && (
            <p className="border-meta">
              {isToday ? 'Today, ' : ''}
              {formatDate(queues.date)} · Times in Minsk · Updated{' '}
              <time dateTime={queues.updatedAt}>{minskTime(new Date(queues.updatedAt))}</time> ·{' '}
              {queues.source.name}
            </p>
          )}
        </div>
        <div className="border-controls">
          <label className="border-select">
            <span className="app-visually-hidden">Border crossing point</span>
            <select value={point.key} onChange={(event) => selectPoint(event.target.value)}>
              {BORDER_COUNTRIES.map((country) =>
                country.points.length === 0 ? (
                  <optgroup key={country.name} label={country.name} disabled>
                    <option value="">No crossing points</option>
                  </optgroup>
                ) : (
                  <optgroup key={country.name} label={country.name}>
                    {country.points.map((option) => (
                      <option key={option.key} value={option.key}>
                        {option.name}
                      </option>
                    ))}
                  </optgroup>
                ),
              )}
            </select>
            <ChevronDown className="border-select-arrow" size={16} aria-hidden="true" />
          </label>
          <DatePicker label="Date" value={date} max={today} today={today} onChange={selectDate} />
        </div>
      </header>

      {isToday && crossing && (
        <section
          className="border-poland"
          aria-labelledby="border-poland-title"
          aria-busy={polandState.status === 'loading'}
        >
          <div className="border-poland-head">
            <h2 id="border-poland-title" className="border-poland-title">
              <span className="border-poland-badge" aria-hidden="true">
                PL
              </span>
              Estimated wait from Poland
            </h2>
            <p className="border-poland-meta">
              Exit from Poland to Belarus via {crossing}
              {polandWait?.updatedTime && (
                <>
                  {' '}
                  · Updated <time dateTime={polandWait.updatedTime}>{polandWait.updatedTime}</time> Polish time
                </>
              )}
            </p>
          </div>
          {polandState.status === 'loading' ? (
            <p className="border-poland-message">Loading Polish waiting times…</p>
          ) : polandState.status === 'error' ? (
            <p className="border-poland-message border-warning" role="status">
              Polish waiting times are currently unavailable
            </p>
          ) : polandWait ? (
            <dl className="border-poland-stats">
              <div className="border-poland-stat">
                <dt>
                  <Truck size={14} aria-hidden="true" />
                  Trucks
                </dt>
                <dd>{formatHours(polandWait.trucks)}</dd>
              </div>
              <div className="border-poland-stat">
                <dt>
                  <Car size={14} aria-hidden="true" />
                  Passenger cars
                </dt>
                <dd>{formatHours(polandWait.cars)}</dd>
              </div>
              <div className="border-poland-stat">
                <dt>
                  <Bus size={14} aria-hidden="true" />
                  Buses
                </dt>
                <dd>{formatHours(polandWait.buses)}</dd>
              </div>
            </dl>
          ) : (
            <p className="border-poland-message">No Polish waiting-time data for this crossing</p>
          )}
        </section>
      )}

      {state.status === 'loading' ? (
        <p className="border-message">Loading queues…</p>
      ) : state.status === 'error' ? (
        <p className="border-message border-warning" role="alert">
          Border queues are currently unavailable
        </p>
      ) : records.length === 0 ? (
        <p className="border-message">No queue data for {point.name} on {formatDate(date)}</p>
      ) : (
        <div className="border-table-wrap">
          <table className="border-table">
            <caption className="app-visually-hidden">
              Trucks, passenger cars and buses waiting to leave Belarus at {point.name} on {formatDate(date)}, in
              Minsk time
            </caption>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col" className="border-count">
                  Trucks
                </th>
                <th scope="col" className="border-count">
                  Passenger cars
                </th>
                <th scope="col" className="border-count">
                  Buses
                </th>
              </tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr key={record.time}>
                  <td className="border-time">
                    <time dateTime={record.time}>{record.time}</time>
                  </td>
                  <td className="border-count">{record.trucks ?? '—'}</td>
                  <td className="border-count">{record.cars ?? '—'}</td>
                  <td className="border-count">{record.buses ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export default BorderPage
