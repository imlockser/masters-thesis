export const reportingAreas = 'eu at ba be bg ch cy cz de dk ee es fi fr ge gr hr hu ie it lt lu lv md me mk nl no pl pt ro rs se si sk ua uk xk'.split(' ')

const names = new Intl.DisplayNames(['en'], { type: 'region' })
export const areaName = (country: string) => country === 'eu' ? 'European Union' : names.of(country === 'uk' ? 'GB' : country.toUpperCase()) ?? country

export const locations = [
  ['Lisbon', 38.72, -9.14], ['Madrid', 40.42, -3.70], ['Paris', 48.86, 2.35],
  ['London', 51.51, -0.13], ['Oslo', 59.91, 10.75], ['Stockholm', 59.33, 18.07],
  ['Berlin', 52.52, 13.41], ['Warsaw', 52.23, 21.01], ['Rome', 41.90, 12.50],
  ['Athens', 37.98, 23.73], ['Bucharest', 44.43, 26.10], ['Kyiv', 50.45, 30.52],
] as const

interface Sample {
  timestamp: string
  mw: number | null
}

export interface Generation {
  interval_minutes: number
  points: Sample[]
}

export function dailyGeneration(generation: Generation) {
  const groups = new Map<string, Sample[]>()
  for (const point of generation.points) {
    const day = point.timestamp.slice(0, 10)
    const samples = groups.get(day) ?? []
    samples.push(point)
    groups.set(day, samples)
  }

  return Array.from(groups, ([day, samples]) => {
    const complete = samples.length * generation.interval_minutes === 1440 &&
      samples.every((sample, index) =>
        sample.mw !== null && Date.parse(sample.timestamp) === Date.parse(day) + index * generation.interval_minutes * 60_000,
      )
    const gwh = complete ? samples.reduce((total, sample) => total + (sample.mw ?? 0), 0) * generation.interval_minutes / 60_000 : null
    return { day, gwh }
  }).sort((a, b) => a.day.localeCompare(b.day))
}

type Weather = { hourly: { time: string[]; shortwave_radiation: (number | null)[] } }

export async function irradiance(day: string, signal: AbortSignal) {
  const query = new URLSearchParams({
    latitude: locations.map((item) => item[1]).join(','),
    longitude: locations.map((item) => item[2]).join(','),
    hourly: 'shortwave_radiation',
    timezone: 'GMT',
    start_date: day,
    end_date: new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10),
  })
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`, { signal })
  if (!response.ok) throw new Error('Open-Meteo forecast unavailable.')
  const payload = await response.json() as Weather[]
  if (!Array.isArray(payload) || payload.length !== locations.length)
    throw new Error('Unexpected forecast coverage.')

  return payload.map(({ hourly }, index) => {
    // Open-Meteo timestamps mark the end of the preceding hour.
    const start = hourly.time.indexOf(`${day}T00:00`)
    const values = start < 0 ? [] : hourly.shortwave_radiation.slice(start + 1, start + 25)
    const total = values.length === 24 && values.every((value) => value !== null)
      ? values.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null
    return { city: locations[index][0], kwh_m2: total === null ? null : total / 1000 }
  }).sort((a, b) => (b.kwh_m2 ?? -1) - (a.kwh_m2 ?? -1))
}
