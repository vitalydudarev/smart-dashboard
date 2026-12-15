import {
  Cloud,
  CloudFog,
  CloudHail,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Sun,
  Wind,
  type LucideIcon,
} from 'lucide-react'
import './WeatherConditionIcon.scss'

type WeatherConditionKind =
  | 'clear'
  | 'partly'
  | 'cloudy'
  | 'rain'
  | 'snow'
  | 'sleet'
  | 'hail'
  | 'thunder'
  | 'fog'
  | 'wind'

const icons: Record<WeatherConditionKind, LucideIcon> = {
  clear: Sun,
  partly: CloudSun,
  cloudy: Cloud,
  rain: CloudRain,
  snow: CloudSnow,
  sleet: CloudHail,
  hail: CloudHail,
  thunder: CloudLightning,
  fog: CloudFog,
  wind: Wind,
}

/** The icon kind for Belhydromet's condition text, e.g. "Возможен дождь со снегом" → sleet. */
function weatherConditionKind(condition: string): WeatherConditionKind | null {
  const text = condition.trim().toLocaleLowerCase('ru')
  if (!text) return null

  if (text.includes('гроза')) return 'thunder'
  if (text.includes('дождь со снегом') || text.includes('мокрый снег') || text.includes('слякоть')) {
    return 'sleet'
  }
  if (text.includes('град')) return 'hail'
  if (text.includes('снег') || text.includes('метель')) return 'snow'
  if (text.includes('дождь') || text.includes('осадки')) return 'rain'
  if (text.includes('туман') || text.includes('дымка')) return 'fog'
  if (text.includes('малооблачно') || text.includes('переменная облачность')) return 'partly'
  if (text.includes('облачно') || text.includes('пасмурно')) return 'cloudy'
  if (text.includes('ясно') || text.includes('солнечно')) return 'clear'
  if (text.includes('ветер')) return 'wind'
  return 'cloudy'
}

/** An icon for a forecast's condition text; decorative because the text sits beside it. */
function WeatherConditionIcon({ condition, size = 18 }: { condition: string; size?: number }) {
  const kind = weatherConditionKind(condition)
  if (!kind) return null
  const Icon = icons[kind]
  return (
    <Icon
      className={`weather-condition-icon weather-condition-icon--${kind}`}
      size={size}
      strokeWidth={1.8}
      aria-hidden="true"
      focusable="false"
    />
  )
}

export default WeatherConditionIcon
