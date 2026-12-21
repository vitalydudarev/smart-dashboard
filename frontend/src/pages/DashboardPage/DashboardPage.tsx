import BorderWidget from '../../components/BorderWidget/BorderWidget.tsx'
import BusWidget from '../../components/BusWidget/BusWidget.tsx'
import FootballWidget from '../../components/FootballWidget/FootballWidget.tsx'
import RateWidget from '../../components/RateWidget/RateWidget.tsx'
import WeatherWidget from '../../components/WeatherWidget/WeatherWidget.tsx'

/** The dashboard: one card per widget, arranged by the `.widgets` grid. */
function DashboardPage() {
  return (
    <div className="widgets">
      <RateWidget />
      <WeatherWidget />
      <FootballWidget />
      <BusWidget />
      <BorderWidget />
    </div>
  )
}

export default DashboardPage
