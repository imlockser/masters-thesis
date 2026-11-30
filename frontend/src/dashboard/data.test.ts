import { expect, it } from 'vitest'
import { dailyGeneration } from './data'

it('integrates full UTC days and keeps missing intervals separate from zero generation', () => {
  const day = Date.UTC(2026, 10, 29)
  const points = Array.from({ length: 48 }, (_, hour) => ({
    timestamp: new Date(day + hour * 3_600_000).toISOString(),
    mw: hour === 30 ? null : hour % 24 === 0 ? 0 : 1000,
  }))
  expect(dailyGeneration({ interval_minutes: 60, points })).toEqual([
    { day: '2026-11-29', gwh: 23 },
    { day: '2026-11-30', gwh: null },
  ])
})
