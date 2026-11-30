import type { TopLevelSpec } from 'vega-lite'
import type { Chart, Table } from './artifactData'

const lights = ['#176f62', '#bc7048', '#546d9a', '#9c8439', '#866485', '#4c8597']
const darks = ['#70cbb6', '#e8a27b', '#9eafe5', '#d7b767', '#ca9dc7', '#79b6cb']
const unsafe = new Set(['expr', 'signal', 'url', 'href', 'image', 'on', 'cursor', 'test'])

function safeOptions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeOptions)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !unsafe.has(key)).map(([key, child]) => [key, safeOptions(child)]),
  )
}

function chartEncoding(chart: Chart, compact: boolean): Record<string, unknown> {
  const encoding = safeOptions(chart.encoding) as Record<string, unknown>
  if (compact) delete encoding.tooltip
  for (const channel of ['x', 'y', 'color']) {
    const field = encoding[channel] as Record<string, unknown> | undefined
    if (!field || typeof field !== 'object' || Array.isArray(field)) continue
    if (field.type === 'temporal') {
      if (typeof field.timeUnit === 'string' && !field.timeUnit.startsWith('utc')) {
        field.timeUnit = { unit: field.timeUnit, utc: true }
      } else if (field.timeUnit && typeof field.timeUnit === 'object') {
        field.timeUnit = { ...field.timeUnit, utc: true }
      }
      const scale = field.scale as Record<string, unknown> | null | undefined
      if (scale !== null && (!scale?.type || scale.type === 'time')) {
        field.scale = { ...scale, type: 'utc' }
        if (typeof field.title === 'string')
          field.title = field.title.replace(/\b[A-Z][a-z]+\/[A-Z][\w]+\b/g, 'UTC')
      }
    }
    if (compact && channel === 'color') field.legend = null
    if (compact && channel !== 'color') field.axis = null
  }
  return encoding
}

export function createChartSpec(chart: Chart, table: Table, dark: boolean, compact: boolean, width: number | 'container'): TopLevelSpec {
  const ink = dark ? '#b3c0b8' : '#4f625a'
  const grid = dark ? '#34413a' : '#e4eae3'
  const palette = dark ? darks : lights
  const encoding = chartEncoding(chart, compact)
  const mark = typeof chart.mark === 'string' ? { type: chart.mark } : safeOptions(chart.mark) as Record<string, unknown>
  const point = !compact && (mark.type === 'line' || mark.type === 'area')
    ? { point: { filled: true, size: 30, opacity: table.rows.length > 90 ? 0.01 : 0.85 } }
    : {}
  return {
    $schema: 'https://vega.github.io/schema/vega-lite/v6.json',
    description: chart.title,
    background: 'transparent',
    data: { values: table.rows },
    width,
    height: compact ? 80 : 258,
    padding: compact ? 3 : 8,
    autosize: { type: 'fit', contains: 'padding' },
    mark: {
      color: palette[0],
      ...point,
      ...mark,
      tooltip: compact ? null : mark.tooltip ?? { content: 'encoding' },
    },
    encoding,
    config: {
      font: 'Manrope Variable, system-ui, sans-serif',
      view: { stroke: null },
      axis: {
        domain: false,
        gridColor: grid,
        gridOpacity: 0.85,
        labelColor: ink,
        titleColor: ink,
        tickColor: grid,
        labelFontSize: 11,
        labelLimit: 125,
        labelPadding: 6,
        titleFontSize: 11,
        titleFontWeight: 500,
        titlePadding: 10,
        ...(compact ? { labels: false, ticks: false, title: null, grid: false } : {}),
      },
      axisX: { tickCount: 6, labelOverlap: 'greedy' },
      legend: {
        labelColor: ink,
        titleColor: ink,
        labelFontSize: 11,
        titleFontSize: 11,
        titlePadding: 6,
        labelLimit: 130,
        ...(compact ? { disable: true } : { orient: 'bottom', columns: 3 }),
      },
      line: { strokeWidth: compact ? 2 : 2.6 },
      area: { opacity: 0.32, line: true },
      bar: { cornerRadiusEnd: 3 },
      range: { category: palette },
    },
  } as unknown as TopLevelSpec
}

export async function chartSVG(chart: Chart, table: Table): Promise<string> {
  const [{ compile }, { View, parse }] = await Promise.all([import('vega-lite'), import('vega')])
  const { spec } = compile(createChartSpec(chart, table, false, false, 660))
  const view = new View(parse(spec), { renderer: 'none' })
  try {
    return await view.toSVG()
  } finally {
    view.finalize()
  }
}
