import { ChevronRight, Trophy } from 'lucide-react'
import { Link } from 'react-router'
import MatchRow from '../../football/MatchRow.tsx'
import { useFavoriteTeams } from '../../football/useFavoriteTeams.ts'
import { formatKickoffTime, matchPhase, useFootballMatches } from '../../football/useFootballMatches.ts'
import './FootballWidget.scss'

/** How many of the favorite teams' matches the card lists. */
const SHOWN = 3

/**
 * The favorite teams' matches that are in progress or still to come today and tomorrow, live ones first;
 * opens the page with every match of the shown leagues, where the favorites are picked.
 */
function FootballWidget() {
  const state = useFootballMatches()
  const { teams, ids: favoriteIds } = useFavoriteTeams()

  const top =
    state.status === 'loaded'
      ? state.data.matches
          .filter((match) => favoriteIds.has(match.home.id) || favoriteIds.has(match.away.id))
          .filter((match) => ['live', 'upcoming'].includes(matchPhase(match)))
          // Stable, so each group stays in kick-off order.
          .sort((a, b) => Number(matchPhase(b) === 'live') - Number(matchPhase(a) === 'live'))
      : []

  return (
    <Link
      className="football-widget"
      to="/football"
      aria-label="Your teams' football matches. View every match and pick favorite teams"
      aria-busy={state.status === 'loading'}
    >
      <span className="football-widget-title">
        <Trophy className="football-widget-icon" size={16} aria-hidden="true" />
        <span className="football-widget-title-text">My teams</span>
        <ChevronRight className="football-widget-chevron" size={18} aria-hidden="true" />
      </span>

      {state.status === 'loading' ? (
        <span className="football-widget-message">Loading…</span>
      ) : state.status === 'error' ? (
        <span className="football-widget-message football-widget-warning" role="status">
          Matches are currently unavailable
        </span>
      ) : teams.length === 0 ? (
        <span className="football-widget-message">Open to pick your favorite teams</span>
      ) : top.length === 0 ? (
        <span className="football-widget-message">No matches for your teams today or tomorrow</span>
      ) : (
        <ul className="football-widget-matches">
          {top.slice(0, SHOWN).map((match) => (
            <li key={match.id}>
              <MatchRow match={match} showDay favoriteIds={favoriteIds} />
            </li>
          ))}
        </ul>
      )}

      {state.status === 'loaded' && (
        <span className="football-widget-footer">
          {top.length > SHOWN && <span>+{top.length - SHOWN} more · </span>}
          <time dateTime={state.data.updatedAt}>Updated {formatKickoffTime(state.data.updatedAt)}</time>
        </span>
      )}
    </Link>
  )
}

export default FootballWidget
