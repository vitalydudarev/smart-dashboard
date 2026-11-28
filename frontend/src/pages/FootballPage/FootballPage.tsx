import { ArrowLeft, Star, X } from 'lucide-react'
import { Link } from 'react-router'
import type { FootballMatch } from '../../api/football.ts'
import MatchRow from '../../football/MatchRow.tsx'
import { useFavoriteTeams } from '../../football/useFavoriteTeams.ts'
import { formatKickoffTime, formatMatchDay, useFootballMatches } from '../../football/useFootballMatches.ts'
import './FootballPage.scss'

/** The matches split by kick-off day in the viewer's zone, keeping their order. */
function byDay(matches: FootballMatch[]): [string, FootballMatch[]][] {
  const days = new Map<string, FootballMatch[]>()
  for (const match of matches) {
    const day = formatMatchDay(match.kickoff)
    days.set(day, [...(days.get(day) ?? []), match])
  }
  return [...days]
}

/** The favorite teams, each with a button that removes it; clicking a team in a match adds it. */
function FavoriteTeams() {
  const { teams, toggle } = useFavoriteTeams()

  return (
    <section className="football-favorites" aria-labelledby="football-favorites-title">
      <h2 id="football-favorites-title" className="football-favorites-title">
        <Star size={16} aria-hidden="true" />
        Favorite teams
      </h2>
      {teams.length === 0 ? (
        <p className="football-favorites-hint">
          Click a team in any match to add it. The dashboard widget lists your favorite teams' matches.
        </p>
      ) : (
        <ul className="football-favorites-list">
          {teams.map((team) => (
            <li key={team.id} className="football-favorite">
              <img className="match-team-logo" src={team.logo} alt="" width={20} height={20} loading="lazy" />
              <span className="football-favorite-name">{team.name}</span>
              <button
                type="button"
                className="football-favorite-remove"
                aria-label={`Remove ${team.name} from favorites`}
                title="Remove"
                onClick={() => toggle(team)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** Every match of the shown leagues today and tomorrow, by league and then by day. */
function FootballPage() {
  const state = useFootballMatches()
  const { ids: favoriteIds, toggle } = useFavoriteTeams()

  return (
    <div className="football-page">
      <Link className="football-back" to="/">
        <ArrowLeft size={16} aria-hidden="true" />
        Dashboard
      </Link>

      <header className="football-header">
        <h1>Football</h1>
        {state.status === 'loaded' && (
          <p className="football-meta">
            Today and tomorrow · Updated{' '}
            <time dateTime={state.data.updatedAt}>{formatKickoffTime(state.data.updatedAt)}</time> ·{' '}
            {state.data.source.name}
          </p>
        )}
      </header>

      <FavoriteTeams />

      {state.status === 'loading' ? (
        <p className="football-message">Loading matches…</p>
      ) : state.status === 'error' ? (
        <p className="football-message football-warning" role="alert">
          Matches are currently unavailable
        </p>
      ) : (
        <div className="football-leagues">
          {state.data.leagues.map((league) => {
            const matches = state.data.matches.filter((match) => match.leagueId === league.id)
            return (
              <section key={league.id} className="football-league" aria-labelledby={`league-${league.id}`}>
                <h2 id={`league-${league.id}`} className="football-league-title">
                  <img className="football-league-logo" src={league.logo} alt="" width={24} height={24} />
                  {league.name}
                  <span className="football-league-country">{league.country}</span>
                </h2>
                {matches.length === 0 ? (
                  <p className="football-league-empty">No matches today or tomorrow</p>
                ) : (
                  byDay(matches).map(([day, dayMatches]) => (
                    <div key={day} className="football-day">
                      <h3 className="football-day-title">{day}</h3>
                      <ul className="football-matches">
                        {dayMatches.map((match) => (
                          <li key={match.id} title={match.venue || undefined}>
                            <MatchRow match={match} favoriteIds={favoriteIds} onToggleFavorite={toggle} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default FootballPage
