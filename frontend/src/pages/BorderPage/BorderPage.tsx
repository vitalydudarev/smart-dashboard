import { ArrowLeft } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { BORDER_COUNTRIES, DEFAULT_BORDER_POINT, findBorderPoint } from '../../border/points.ts'
import { minskTime, useBorderQueues } from '../../border/useBorderQueues.ts'
import { formatDate } from '../../utils/format.ts'
import './BorderPage.scss'

/** Today's queues by time of day at one border crossing point, with a selector grouped by country. */
function BorderPage() {
  const [params, setParams] = useSearchParams()
  const point = findBorderPoint(params.get('point')) ?? DEFAULT_BORDER_POINT

  const state = useBorderQueues([point.key])
  const queues = state.status === 'loaded' ? state.data[0] : undefined
  const records = queues?.records ?? []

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
              Today, {formatDate(queues.date)} · Times in Minsk · Updated{' '}
              <time dateTime={queues.updatedAt}>{minskTime(new Date(queues.updatedAt))}</time> ·{' '}
              {queues.source.name}
            </p>
          )}
        </div>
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
        </label>
      </header>

      {state.status === 'loading' ? (
        <p className="border-message">Loading queues…</p>
      ) : state.status === 'error' ? (
        <p className="border-message border-warning" role="alert">
          Border queues are currently unavailable
        </p>
      ) : records.length === 0 ? (
        <p className="border-message">No queue data for {point.name} today</p>
      ) : (
        <div className="border-table-wrap">
          <table className="border-table">
            <caption className="app-visually-hidden">
              Trucks, passenger cars and buses waiting to leave Belarus at {point.name} today, in Minsk time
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
