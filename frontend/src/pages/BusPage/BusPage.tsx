import { ArrowLeft } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { isInternational, isPastDeparture, minskTime, useBusSchedule, useNow } from '../../bus/useBusSchedule.ts'
import './BusPage.scss'

/** How many upcoming departures the page marks as next. */
const NEXT = 4

type BusFilter = 'all' | 'international'

/** The whole day's board from the Minsk bus station, with the next departures marked. */
function BusPage() {
  const state = useBusSchedule()
  const now = useNow()

  // "?filter=international" shows the widget's routes, so the view can be linked to and survives
  // a reload; without it the whole board is shown.
  const [params, setParams] = useSearchParams()
  const filter: BusFilter = params.get('filter') === 'international' ? 'international' : 'all'
  const showFilter = (next: BusFilter) =>
    setParams(
      (current) => {
        const updated = new URLSearchParams(current)
        if (next === 'international') updated.set('filter', 'international')
        else updated.delete('filter')
        return updated
      },
      { replace: true },
    )

  const departures =
    state.status === 'loaded'
      ? filter === 'international'
        ? state.data.departures.filter(isInternational)
        : state.data.departures
      : []
  const upcomingStart = departures.findIndex((departure) => !isPastDeparture(departure, now))
  const international = filter === 'international'

  return (
    <div className="bus-page">
      <Link className="bus-back" to="/">
        <ArrowLeft size={16} aria-hidden="true" />
        Dashboard
      </Link>

      <header className="bus-header">
        <div className="bus-header-title">
          <h1>Bus schedule</h1>
          {state.status === 'loaded' && (
            <p className="bus-meta">
              Minsk bus station · Times in Minsk · Updated{' '}
              <time dateTime={state.data.updatedAt}>{minskTime(new Date(state.data.updatedAt))}</time> ·{' '}
              {state.data.source.name}
            </p>
          )}
        </div>
        <div className="segmented" role="group" aria-label="Buses shown">
          {(
            [
              ['all', 'All buses'],
              ['international', 'International'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={value === filter ? 'segment segment--selected' : 'segment'}
              aria-pressed={value === filter}
              onClick={() => showFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      {state.status === 'loading' ? (
        <p className="bus-message">Loading the schedule…</p>
      ) : state.status === 'error' ? (
        <p className="bus-message bus-warning" role="alert">
          The bus schedule is currently unavailable
        </p>
      ) : departures.length === 0 ? (
        <p className="bus-message">{international ? 'No international departures today' : 'No departures today'}</p>
      ) : (
        <div className="bus-table-wrap">
          <table className="bus-table">
            <caption className="app-visually-hidden">
              Today's {international ? 'international ' : ''}departures from the Minsk bus station, in Minsk time
            </caption>
            <thead>
              <tr>
                <th scope="col">Time</th>
                {!international && <th scope="col">No.</th>}
                <th scope="col">Route</th>
                <th scope="col" className="bus-tickets">
                  Tickets left
                </th>
                <th scope="col" className="bus-platform">
                  Platform
                </th>
              </tr>
            </thead>
            <tbody>
              {departures.map((departure, index) => {
                const past = isPastDeparture(departure, now)
                const next = upcomingStart !== -1 && index >= upcomingStart && index < upcomingStart + NEXT
                const className = [past && 'bus-row--past', next && 'bus-row--next'].filter(Boolean).join(' ')
                return (
                  <tr key={`${departure.time}-${departure.number}-${departure.route}-${index}`} className={className}>
                    <td className="bus-time">
                      <time dateTime={departure.time}>{departure.time}</time>
                    </td>
                    {!international && (
                      <td>{departure.number ? <span className="bus-number">{departure.number}</span> : '—'}</td>
                    )}
                    <td className="bus-route">{departure.route}</td>
                    <td className="bus-tickets">{departure.tickets ?? '—'}</td>
                    <td className="bus-platform">{departure.platform || '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export default BusPage
