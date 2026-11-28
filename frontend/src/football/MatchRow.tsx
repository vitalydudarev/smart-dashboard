import { Star } from 'lucide-react'
import type { FootballMatch, FootballSide } from '../api/football.ts'
import { formatKickoffTime, formatMatchClock, formatMatchDay, matchPhase } from './useFootballMatches.ts'
import './MatchRow.scss'

interface TeamProps {
  side: FootballSide
  favorite: boolean
  /** When set, the team is a button that adds it to or removes it from the favorites. */
  onToggleFavorite?: (side: FootballSide) => void
}

function Team({ side, favorite, onToggleFavorite }: TeamProps) {
  const className = ['match-team', favorite && 'match-team--favorite'].filter(Boolean).join(' ')
  const content = (
    <>
      <img className="match-team-logo" src={side.logo} alt="" width={20} height={20} loading="lazy" />
      <span className="match-team-name">{side.name}</span>
    </>
  )
  if (!onToggleFavorite) return <span className={className}>{content}</span>

  return (
    <button
      type="button"
      className={`${className} match-team--toggle`}
      aria-pressed={favorite}
      title={favorite ? `Remove ${side.name} from favorites` : `Add ${side.name} to favorites`}
      onClick={() => onToggleFavorite(side)}
    >
      {content}
      <Star className="match-team-star" size={14} aria-hidden="true" />
    </button>
  )
}

/** What the right-hand column says: the score once the match has started, else the kick-off. */
function MatchState({ match, showDay }: { match: FootballMatch; showDay: boolean }) {
  const phase = matchPhase(match)
  const score =
    match.home.goals != null && match.away.goals != null ? `${match.home.goals} – ${match.away.goals}` : null

  if (phase === 'live' || phase === 'finished') {
    return (
      <span className="match-state">
        <span className="match-score">
          <span className="app-visually-hidden">Score </span>
          {score ?? '–'}
        </span>
        {phase === 'live' ? (
          <span className="match-badge match-badge--live">
            <span className="match-live-dot" aria-hidden="true" />
            {formatMatchClock(match)}
          </span>
        ) : (
          <span className="match-badge">{match.status.short}</span>
        )}
      </span>
    )
  }
  if (phase === 'other') {
    return (
      <span className="match-state">
        <span className="match-badge match-badge--warning" title={match.status.long}>
          {match.status.long}
        </span>
      </span>
    )
  }
  return (
    <span className="match-state">
      <time className="match-kickoff" dateTime={match.kickoff}>
        {formatKickoffTime(match.kickoff)}
      </time>
      {showDay && <span className="match-day">{formatMatchDay(match.kickoff)}</span>}
    </span>
  )
}

interface MatchRowProps {
  match: FootballMatch
  showDay?: boolean
  /** The favorite teams' ids; their names are emphasised. */
  favoriteIds?: ReadonlySet<number>
  /** When set, clicking a team adds it to or removes it from the favorites. */
  onToggleFavorite?: (side: FootballSide) => void
}

/** One match: both teams stacked on the left, the score or kick-off on the right. */
function MatchRow({ match, showDay = false, favoriteIds, onToggleFavorite }: MatchRowProps) {
  const live = matchPhase(match) === 'live'
  return (
    <div className={['match-row', live && 'match-row--live'].filter(Boolean).join(' ')}>
      <span className="match-teams">
        <Team side={match.home} favorite={favoriteIds?.has(match.home.id) ?? false} onToggleFavorite={onToggleFavorite} />
        <Team side={match.away} favorite={favoriteIds?.has(match.away.id) ?? false} onToggleFavorite={onToggleFavorite} />
      </span>
      <MatchState match={match} showDay={showDay} />
    </div>
  )
}

export default MatchRow
