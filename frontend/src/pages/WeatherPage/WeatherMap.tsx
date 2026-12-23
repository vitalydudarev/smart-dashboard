import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { useEffect, useRef, useState } from 'react'
import {
  type Coordinates,
  type WeatherMap as WeatherMapData,
  type WeatherMapStation,
  fetchWeatherMap,
} from '../../api/weather.ts'
import { type ResolvedTheme, useResolvedTheme } from '../../theme/useThemePreference.ts'
import { formatDateTime, formatHumidity, formatSignedTemperature } from '../../utils/format.ts'
import { WEATHER_REFRESH_MS } from '../../weather/refresh.ts'
import './WeatherMap.scss'

/** The existing light map, plus Esri's dark canvas basemap with its label overlay. */
const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'

const DARK_TILE_URLS = {
  base: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
  reference:
    'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
} as const

const DARK_TILE_ATTRIBUTION =
  'Tiles &copy; <a href="https://www.esri.com/">Esri</a> — Esri, HERE, Garmin, &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, and the GIS user community'

/** The light and dark basemaps, grouped so a theme change replaces every layer at once. */
function basemap(theme: ResolvedTheme): L.LayerGroup {
  if (theme === 'light') {
    return L.layerGroup([
      L.tileLayer(OSM_TILE_URL, { maxZoom: 19, attribution: OSM_ATTRIBUTION }),
    ])
  }
  return L.layerGroup([
    L.tileLayer(DARK_TILE_URLS.base, { maxZoom: 19, zIndex: 1, attribution: DARK_TILE_ATTRIBUTION }),
    L.tileLayer(DARK_TILE_URLS.reference, { maxZoom: 19, zIndex: 2 }),
  ])
}

/** Space between the outermost stations and the map's edges: about half a temperature badge. */
const MAP_PADDING = 144

/** Matches the SCSS breakpoint below which the page is a single column. */
const NARROW_QUERY = '(max-width: 860px)'

/** The default Minsk-area view when the viewer's location is unavailable. */
const FALLBACK_CENTER: Coordinates = { lat: 53.9, lng: 27.56 }

/**
 * Padding on narrow screens: just room for half a temperature badge, so the outermost stations
 * are visible at the edges instead of the desktop padding squeezing the country into a corner.
 */
const NARROW_PADDING = 24

type MapState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'loaded'; map: WeatherMapData }

/** Hue by temperature: blues below freezing, green around 10 °C, orange and red in the heat. */
const HUE_STOPS: [celsius: number, hue: number][] = [
  [-20, 250],
  [-10, 225],
  [0, 195],
  [10, 120],
  [20, 35],
  [30, 0],
]

function temperatureColor(celsius: number): string {
  const upper = HUE_STOPS.findIndex(([at]) => celsius <= at)
  let hue: number
  if (upper === 0) hue = HUE_STOPS[0][1]
  else if (upper < 0) hue = HUE_STOPS[HUE_STOPS.length - 1][1]
  else {
    const [fromAt, fromHue] = HUE_STOPS[upper - 1]
    const [toAt, toHue] = HUE_STOPS[upper]
    hue = fromHue + ((celsius - fromAt) / (toAt - fromAt)) * (toHue - fromHue)
  }
  return `hsl(${Math.round(hue)} 70% 42%)`
}

/** The marker: the temperature as "+X.Y" on a disc coloured by it, or a grey dot without a reading. */
function stationIcon(station: WeatherMapStation): L.DivIcon {
  const element = document.createElement('span')
  if (station.temperature == null) {
    element.className = 'weather-map-marker weather-map-marker--empty'
    return L.divIcon({ html: element, className: '', iconSize: [10, 10] })
  }
  element.className = 'weather-map-marker'
  element.style.background = temperatureColor(station.temperature)
  const label = formatSignedTemperature(station.temperature)
  element.textContent = label
  // Room for "-12.3" as well as "+0.9".
  return L.divIcon({ html: element, className: '', iconSize: [label.length > 4 ? 46 : 40, 22] })
}

/** The popup: built from DOM nodes so station names are never parsed as HTML. */
function stationPopup(station: WeatherMapStation): HTMLElement {
  const popup = document.createElement('div')
  popup.className = 'weather-map-popup'
  const line = (className: string, text: string) => {
    const element = document.createElement('div')
    element.className = className
    element.textContent = text
    popup.append(element)
  }
  line('weather-map-popup-name', station.name)
  if (station.temperature == null) {
    line('weather-map-popup-detail', 'No current reading')
  } else {
    line('weather-map-popup-temperature', formatSignedTemperature(station.temperature))
    if (station.humidity != null) line('weather-map-popup-detail', `Humidity ${formatHumidity(station.humidity)}`)
    if (station.measuredAt) line('weather-map-popup-detail', formatDateTime(station.measuredAt))
  }
  return popup
}

/** Zoom levels per wheel pixel: trackpad pinches (sent as ctrl+wheel) arrive as many small deltas. */
const PINCH_ZOOM_RATE = 1 / 100
/** Zoom levels per wheel pixel for a mouse wheel or a two-finger trackpad scroll. */
const SCROLL_ZOOM_RATE = 1 / 200
const LINE_HEIGHT_PX = 16

/** Safari's desktop pinch event; not in the DOM typings. */
type GestureEvent = UIEvent & { scale: number; clientX: number; clientY: number }

/**
 * Zooms the map with the wheel and trackpad pinches, following every delta immediately around
 * the pointer. Chrome and Firefox report pinches as ctrl+wheel; Safari as gesture events.
 * Returns a function that removes the listeners.
 */
function followWheelZoom(map: L.Map, element: HTMLElement): () => void {
  const clampZoom = (zoom: number) => Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), zoom))
  const zoomAround = (event: { clientX: number; clientY: number }, zoom: number) => {
    const target = clampZoom(zoom)
    if (target === map.getZoom()) return
    map.setZoomAround(map.mouseEventToContainerPoint(event as MouseEvent), target, { animate: false })
  }

  // Deltas are summed and applied once per frame, so a burst of events costs one redraw.
  let pending = 0
  let pointer = { clientX: 0, clientY: 0 }
  let frame = 0
  const onWheel = (event: WheelEvent) => {
    event.preventDefault()
    const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * LINE_HEIGHT_PX : event.deltaY
    // A single mouse-wheel notch moves at most one level.
    pending += Math.max(-1, Math.min(1, -pixels * (event.ctrlKey ? PINCH_ZOOM_RATE : SCROLL_ZOOM_RATE)))
    pointer = { clientX: event.clientX, clientY: event.clientY }
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      map.stop()
      zoomAround(pointer, map.getZoom() + pending)
      pending = 0
    })
  }

  let gestureStartZoom = 0
  const onGestureStart = (event: Event) => {
    event.preventDefault()
    map.stop()
    gestureStartZoom = map.getZoom()
  }
  const onGestureChange = (event: Event) => {
    event.preventDefault()
    const gesture = event as GestureEvent
    zoomAround(gesture, gestureStartZoom + Math.log2(gesture.scale))
  }

  element.addEventListener('wheel', onWheel, { passive: false })
  element.addEventListener('gesturestart', onGestureStart)
  element.addEventListener('gesturechange', onGestureChange)
  return () => {
    cancelAnimationFrame(frame)
    element.removeEventListener('wheel', onWheel)
    element.removeEventListener('gesturestart', onGestureStart)
    element.removeEventListener('gesturechange', onGestureChange)
  }
}

/** As close as all the stations fit: the outermost ones reach the edges in whichever direction is
 * tighter, and the map shows more of the surroundings in the other. The padding leaves room for half
 * a temperature badge beyond the coordinate. */
function fitToStations(map: L.Map, stations: WeatherMapStation[]) {
  if (stations.length > 0) {
    const padding = window.matchMedia(NARROW_QUERY).matches ? NARROW_PADDING : MAP_PADDING
    map.fitBounds(L.latLngBounds(stations.map((station) => [station.lat, station.lng])), {
      padding: [padding, padding],
      animate: false,
    })
  } else {
    map.setView([FALLBACK_CENTER.lat, FALLBACK_CENTER.lng], 6, { animate: false })
  }
}

/** An OpenStreetMap map of every Belarusian station's latest temperature, refreshed every 10 minutes. */
function WeatherMap() {
  const [state, setState] = useState<MapState>({ status: 'loading' })
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tiles = useRef<L.LayerGroup | null>(null)
  const markers = useRef<L.LayerGroup | null>(null)
  const stationsRef = useRef<WeatherMapStation[] | null>(null)
  const fitted = useRef(false)
  const theme = useResolvedTheme()
  // The map effect reads the latest theme without re-creating the map when it changes.
  const themeRef = useRef(theme)
  const tileTheme = useRef(theme)
  useEffect(() => {
    themeRef.current = theme
  }, [theme])
  useEffect(() => {
    let controller: AbortController | undefined
    const load = () => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      fetchWeatherMap(current.signal)
        .then((map) => {
          if (!current.signal.aborted) setState({ status: 'loaded', map })
        })
        .catch((error: unknown) => {
          if (current.signal.aborted) return
          console.error(error)
          setState((previous) =>
            previous.status === 'loaded'
              ? previous
              : { status: 'error', message: error instanceof Error ? error.message : 'Weather is unavailable' },
          )
        })
    }

    load()
    const timer = window.setInterval(load, WEATHER_REFRESH_MS)
    return () => {
      window.clearInterval(timer)
      controller?.abort()
    }
  }, [])

  const mapReady = state.status === 'loaded'
  const stations = state.status === 'loaded' ? state.map.stations : null

  // Create the Leaflet map once the loaded view renders its container; later refreshes update the
  // markers in place so the viewer's zoom and position are kept.
  useEffect(() => {
    if (!mapReady || !container.current) return
    const element = container.current
    // zoomSnap 0 lets fitBounds pick a fractional zoom, so the outermost stations sit right at the edges.
    // Leaflet's own wheel zoom debounces and animates each tiny trackpad delta, which makes pinching
    // crawl; it is replaced by followWheelZoom below.
    const map = L.map(element, { zoomSnap: 0, zoomDelta: 0.5, scrollWheelZoom: false })
    mapRef.current = map
    const stopWheelZoom = followWheelZoom(map, element)
    tiles.current = basemap(themeRef.current).addTo(map)
    tileTheme.current = themeRef.current
    markers.current = L.layerGroup().addTo(map)

    // The container can change size with the window or the page layout; keep the stations fitted.
    const resize = new ResizeObserver(() => {
      map.invalidateSize({ animate: false })
      if (stationsRef.current) fitToStations(map, stationsRef.current)
    })
    resize.observe(element)
    return () => {
      mapRef.current = null
      tiles.current = null
      markers.current = null
      stationsRef.current = null
      fitted.current = false
      resize.disconnect()
      stopWheelZoom()
      map.remove()
    }
  }, [mapReady])

  useEffect(() => {
    const map = mapRef.current
    const layer = markers.current
    if (!map || !layer || !stations) return
    stationsRef.current = stations
    layer.clearLayers()

    // Stations with a reading are drawn last, on top of the grey dots.
    const ordered = [...stations].sort((a, b) => Number(a.temperature != null) - Number(b.temperature != null))
    for (const station of ordered) {
      L.marker([station.lat, station.lng], {
        icon: stationIcon(station),
        title: station.name,
        alt: station.temperature == null ? station.name : `${station.name}, ${formatSignedTemperature(station.temperature)} °C`,
        riseOnHover: true,
      })
        .bindPopup(() => stationPopup(station))
        .addTo(layer)
    }

    if (!fitted.current) {
      fitToStations(map, stations)
      fitted.current = true
    }
  }, [stations, mapReady])

  // Swap the whole basemap group so the dark style replaces the light one without touching the
  // map's position or zoom. setUrl would redraw at the map's fractional fit zoom and request bad tiles.
  useEffect(() => {
    const map = mapRef.current
    if (!map || tileTheme.current === theme) return

    const previous = tiles.current
    tiles.current = basemap(theme).addTo(map)
    tileTheme.current = theme
    if (previous) map.removeLayer(previous)
  }, [theme])

  if (state.status === 'loading') return <p className="weather-message">Loading stations…</p>
  if (state.status === 'error') {
    return (
      <p className="weather-message weather-station-warning" role="alert">
        {state.message}
      </p>
    )
  }

  const reporting = state.map.stations.filter((station) => station.temperature != null).length
  return (
    <>
      <div ref={container} className="weather-map" role="region" aria-label="Map of station temperatures" />
      <p className="weather-source">
        {reporting} of {state.map.stations.length} stations in Belarus reporting · Source: {state.map.source.name}
      </p>
    </>
  )
}

export default WeatherMap
