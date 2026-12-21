import { Bus, Car, ChevronRight, TrafficCone, Truck, type LucideIcon } from 'lucide-react'
import { Link } from 'react-router'
import { BORDER_WIDGET_POINT_KEYS, BORDER_WIDGET_POINTS } from '../../border/points.ts'
import { minskTime, useBorderQueues } from '../../border/useBorderQueues.ts'
import './BorderWidget.scss'

function QueueStat({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: number | null }) {
  return (
    <span className="border-widget-stat" title={label}>
      <Icon className="border-widget-stat-icon" size={14} aria-hidden="true" />
      <span className="app-visually-hidden">{label} </span>
      {value ?? '—'}
    </span>
  )
}

/**
 * The latest queue at Каменный Лог, Брест and Берестовица: how many trucks, passenger cars and
 * buses wait to leave Belarus; opens the page with today's queues for every crossing point.
 */
function BorderWidget() {
  const state = useBorderQueues(BORDER_WIDGET_POINT_KEYS)
  const updatedAt =
    state.status === 'loaded'
      ? state.data.reduce((latest, queues) => Math.max(latest, Date.parse(queues.updatedAt)), 0)
      : 0

  return (
    <Link
      className="border-widget"
      to="/border"
      aria-label={`Border queues at ${BORDER_WIDGET_POINTS.map((point) => point.name).join(', ')}. View today's queues for every crossing point`}
      aria-busy={state.status === 'loading'}
    >
      <span className="border-widget-title">
        <TrafficCone className="border-widget-icon" size={16} aria-hidden="true" />
        <span className="border-widget-title-text">Border queues</span>
        <ChevronRight className="border-widget-chevron" size={18} aria-hidden="true" />
      </span>

      {state.status === 'loading' ? (
        <span className="border-widget-message">Loading…</span>
      ) : state.status === 'error' ? (
        <span className="border-widget-message border-widget-warning" role="status">
          Border queues are currently unavailable
        </span>
      ) : (
        <ul className="border-widget-points">
          {BORDER_WIDGET_POINTS.map((point) => {
            const latest = state.data.find((queues) => queues.point === point.key)?.records.at(-1)
            return (
              <li key={point.key} className="border-widget-point">
                <span className="border-widget-point-head">
                  <span className="border-widget-point-name">{point.name}</span>
                  {latest && (
                    <time className="border-widget-point-time" dateTime={latest.time}>
                      {latest.time}
                    </time>
                  )}
                </span>
                {latest ? (
                  <span className="border-widget-counts">
                    <QueueStat icon={Truck} label="Trucks" value={latest.trucks} />
                    <QueueStat icon={Car} label="Cars" value={latest.cars} />
                    <QueueStat icon={Bus} label="Buses" value={latest.buses} />
                  </span>
                ) : (
                  <span className="border-widget-no-data">No data today</span>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {state.status === 'loaded' && (
        <span className="border-widget-footer">
          Times in Minsk{updatedAt > 0 && (
            <>
              {' '}· Updated <time dateTime={new Date(updatedAt).toISOString()}>{minskTime(new Date(updatedAt))}</time>
            </>
          )}
        </span>
      )}
    </Link>
  )
}

export default BorderWidget
