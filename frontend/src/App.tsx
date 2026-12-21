import { Suspense, lazy } from 'react'
import { Route, Routes } from 'react-router'
import Navbar from './components/Navbar/Navbar.tsx'

// Each page is its own chunk, so a visit only downloads the page's code (and, for the weather map,
// Leaflet) when it is opened.
const DashboardPage = lazy(() => import('./pages/DashboardPage/DashboardPage.tsx'))
const RatesPage = lazy(() => import('./pages/RatesPage/RatesPage.tsx'))
const WeatherPage = lazy(() => import('./pages/WeatherPage/WeatherPage.tsx'))
const FootballPage = lazy(() => import('./pages/FootballPage/FootballPage.tsx'))
const BusPage = lazy(() => import('./pages/BusPage/BusPage.tsx'))
const BorderPage = lazy(() => import('./pages/BorderPage/BorderPage.tsx'))

function App() {
  return (
    <>
      <Navbar />
      <main className="content">
        <Suspense fallback={<p className="page-loading">Loading…</p>}>
          <Routes>
            <Route index element={<DashboardPage />} />
            <Route path="rates" element={<RatesPage />} />
            <Route path="weather" element={<WeatherPage />} />
            <Route path="football" element={<FootballPage />} />
            <Route path="bus" element={<BusPage />} />
            <Route path="border" element={<BorderPage />} />
          </Routes>
        </Suspense>
      </main>
    </>
  )
}

export default App
