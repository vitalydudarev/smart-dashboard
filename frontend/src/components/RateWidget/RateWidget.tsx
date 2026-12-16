import { ChevronRight, Coins } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { type LatestRate, fetchLatestRate } from '../../api/rates.ts'
import { formatDate, formatRate } from '../../utils/format.ts'
import './RateWidget.scss'

type RateState = { status: 'loading' } | { status: 'error' } | { status: 'loaded'; rate: LatestRate }

/** One headline pair on the card: its latest rate and the day it is for; opens the rates page for that pair. */
function RateRow({ base, quote }: { base: string; quote: string }) {
  const pair = `${base}/${quote}`
  const [state, setState] = useState<RateState>({ status: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    fetchLatestRate(base, quote, controller.signal)
      .then((rate) => setState({ status: 'loaded', rate }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          console.error(error)
          setState({ status: 'error' })
        }
      })
    return () => controller.abort()
  }, [base, quote])

  return (
    <Link
      className="rate-widget-rate-row"
      to={`/rates?base=${base}&quote=${quote}`}
      aria-label={`${pair} exchange rate. View history`}
      aria-busy={state.status === 'loading'}
    >
      <span className="rate-widget-pair-group">
        <span className="rate-widget-pair">{pair}</span>
        {state.status === 'loaded' ? (
          <time className="rate-widget-date" dateTime={state.rate.date}>
            {formatDate(state.rate.date)}
          </time>
        ) : (
          <span className="rate-widget-date">{state.status === 'loading' ? 'Loading…' : 'Rate unavailable'}</span>
        )}
      </span>
      <span className="rate-widget-rate">{state.status === 'loaded' ? formatRate(state.rate.rate) : '—'}</span>
    </Link>
  )
}

/** The headline exchange rates; the title opens the rates page, each row its own pair. */
function RateWidget() {
  return (
    <div className="rate-widget">
      <Link
        className="rate-widget-title"
        to="/rates"
        aria-label="Rates. View history and other currencies"
      >
        <Coins className="rate-widget-icon" size={16} aria-hidden="true" />
        <span className="rate-widget-title-text">Rates</span>
        <ChevronRight className="rate-widget-chevron" size={18} aria-hidden="true" />
      </Link>
      <div className="rate-widget-rates">
        <RateRow base="USD" quote="BYN" />
        <RateRow base="EUR" quote="USD" />
      </div>
    </div>
  )
}

export default RateWidget
