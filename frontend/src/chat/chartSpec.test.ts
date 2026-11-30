import { expect, it } from 'vitest'
import { parse } from 'vega'
import { compile } from 'vega-lite'
import { createChartSpec } from './chartSpec'

it.each([false, true])('compiles the stored solar forecast format without a custom axis format (compact=%s)', (compact) => {
  const chart = {
    source: 'r409_a1', title: 'Forecast solar generation', mark: 'line',
    encoding: {
      x: { field: 'timestamp', type: 'temporal', title: 'Time (UTC)' },
      y: { field: 'generation_mw', type: 'quantitative', title: 'Solar Generation (MW)' },
    },
  }
  const table = { columns: ['timestamp', 'generation_mw'], rows: [
    { timestamp: '2026-11-30T08:00:00+00:00', generation_mw: 6235 },
    { timestamp: '2026-11-30T09:00:00+00:00', generation_mw: 7435 },
  ] }
  const { spec } = compile(createChartSpec(chart, table, false, compact, 500))
  expect(() => parse(spec)).not.toThrow()
  expect(spec.scales).toContainEqual(expect.objectContaining({ type: 'utc' }))
})
