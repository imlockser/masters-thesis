import { useEffect, useMemo, useRef, useState } from 'react'
import { createChartSpec } from './chartSpec'
import type { Chart, Table } from './artifactData'

function formatTooltip(value: unknown, sanitize: (html: string) => string) {
  if (typeof value !== 'object' || value === null) return sanitize(String(value))
  return '<table>' + Object.entries(value).map(([key, entry]) =>
    `<tr><td class="key">${sanitize(key)}</td><td class="value">${sanitize(String(entry))}</td></tr>`,
  ).join('') + '</table>'
}

export function VegaChart({ chart, table, dark, compact }: {
  chart: Chart
  table: Table
  dark: boolean
  compact: boolean
}) {
  const node = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  const spec = useMemo(
    () => createChartSpec(chart, table, dark, compact, 'container'),
    [chart, table, dark, compact],
  )

  useEffect(() => {
    const element = node.current
    if (!element) return
    let cancelled = false
    let result: Awaited<ReturnType<typeof import('vega-embed').default>> | undefined
    // Give each async render its own node so a stale embed cannot replace a newer chart.
    const viewNode = document.createElement('div')
    element.replaceChildren(viewNode)
    void Promise.all([import('vega-embed'), import('vega')]).then(async ([{ default: embed }, { loader }]) => {
      if (cancelled) return
      const inline = loader()
      const rejectExternal = async () => { throw new Error('Charts use stored table data only.') }
      inline.load = rejectExternal
      inline.sanitize = rejectExternal
      result = await embed(viewNode, spec, {
        mode: 'vega-lite',
        actions: false,
        renderer: 'svg',
        loader: inline,
        tooltip: compact ? false : { theme: dark ? 'dark' : 'light', formatTooltip },
        defaultStyle: false,
      })
      if (cancelled) result.finalize()
      else setFailed(false)
    }).catch(() => {
      if (!cancelled) setFailed(true)
    })
    const observer = new ResizeObserver(() => { void result?.view.resize().runAsync().catch(() => {}) })
    observer.observe(element)
    return () => {
      cancelled = true
      observer.disconnect()
      result?.finalize()
      viewNode.remove()
    }
  }, [spec, compact, dark])

  return (
    <>
      <div ref={node} className="vega-chart" aria-hidden={compact || failed} />
      {failed && <span className="artifact-hint">Chart could not be rendered.</span>}
    </>
  )
}
