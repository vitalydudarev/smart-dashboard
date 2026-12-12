import { Bus, ChevronRight } from 'lucide-react'
import { Link } from 'react-router'
import { isInternational, minskTime, upcomingDepartures, useBusSchedule, useNow } from '../../bus/useBusSchedule.ts'
import './BusWidget.scss'

/** How many of the next departures the card lists. */
const SHOWN = 4

/**
 * The next four international buses — the routes without a number — leaving the Minsk bus station;
 * opens the board filtered to the same routes.
 */
function BusWidget() {
  const state = useBusSchedule()
  const now = useNow()

  const upcoming =
    state.status === 'loaded'
      ? upcomingDepartures(state.data.departures, now).filter(isInternational)
      : []
  const next = upcoming.slice(0, SHOWN)

  return (
    <Link
      className="bus-widget"
      to="/bus?filter=international"
      aria-label="Next international buses from the Minsk bus station. View the whole schedule or only international routes"
      aria-busy={state.status === 'loading'}
    >
      <span className="bus-widget-title">
        <Bus className="bus-widget-icon" size={16} aria-hidden="true" />
        <span className="bus-widget-title-text">International buses</span>
        <ChevronRight className="bus-widget-chevron" size={18} aria-hidden="true" />
      </span>

      {state.status === 'loading' ? (
        <span className="bus-widget-message">Loading…</span>
      ) : state.status === 'error' ? (
        <span className="bus-widget-message bus-widget-warning" role="status">
          Bus schedule is currently unavailable
        </span>
      ) : next.length === 0 ? (
        <span className="bus-widget-message">No more international buses today</span>
      ) : (
        <ul className="bus-widget-departures">
          {next.map((departure, index) => (
            <li key={`${departure.time}-${departure.route}-${index}`} className="bus-widget-departure">
              <time className="bus-widget-time" dateTime={departure.time}>
                {departure.time}
              </time>
              <span className="bus-widget-destination" title={departure.route}>
                {departure.route}
              </span>
            </li>
          ))}
        </ul>
      )}

      {state.status === 'loaded' && (
        <span className="bus-widget-footer">
          {upcoming.length > SHOWN && <span>+{upcoming.length - SHOWN} more · </span>}
          <time dateTime={state.data.updatedAt}>Updated {minskTime(new Date(state.data.updatedAt))}</time>
        </span>
      )}
    </Link>
  )
}

export default BusWidget
