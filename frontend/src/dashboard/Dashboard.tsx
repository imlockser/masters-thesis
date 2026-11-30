import { Alert, Button, Select, Spin } from 'antd'
import { ArrowUpRight, Download, Globe2, Sun } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useAccessToken } from '../auth/useAccessToken'
import type { Chart, Table } from '../chat/artifactData'
import { VegaChart } from '../chat/VegaChart'
import { areaName, dailyGeneration, type Generation, irradiance, reportingAreas } from './data'

const fmt = new Intl.NumberFormat('en', { maximumFractionDigits: 1 })
const options = reportingAreas.map((value) => ({ value, label: areaName(value) }))
const solarChart: Chart = {
  source: '', title: 'Reported solar generation', mark: { type: 'bar', size: 22 },
  encoding: {
    x: { field: 'day', type: 'temporal', title: 'Date (UTC)', axis: { format: '%d %b' } },
    y: { field: 'gwh', type: 'quantitative', title: 'Generation (GWh)' },
  },
}
const weatherChart: Chart = {
  source: '', title: 'Forecast horizontal irradiation', mark: 'bar',
  encoding: {
    y: { field: 'city', type: 'nominal', sort: '-x', title: null },
    x: { field: 'kwh_m2', type: 'quantitative', title: 'Irradiation (kWh/m²)' },
  },
}

export function Dashboard({ dark }: { dark: boolean }) {
  const token = useAccessToken()
  const [country, setCountry] = useState('eu')
  const [generation, setGeneration] = useState<{ country: string; value?: Generation }>()
  const [weather, setWeather] = useState<Awaited<ReturnType<typeof irradiance>> | null>()
  const [exportStatus, setExportStatus] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [today] = useState(() => new Date().toISOString().slice(0, 10))

  useEffect(() => {
    const controller = new AbortController()
    const access = token()
    void fetch(`/solar/generation?country=${country}`, {
      headers: { Authorization: `Bearer ${access ?? ''}` }, signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) throw new Error('Generation unavailable.')
      const value = await response.json() as Generation
      if (!controller.signal.aborted) setGeneration({ country, value })
    }).catch(() => {
      if (!controller.signal.aborted) setGeneration({ country })
    })
    return () => controller.abort()
  }, [country, token])

  useEffect(() => {
    const controller = new AbortController()
    void irradiance(today, controller.signal).then((value) => {
      if (!controller.signal.aborted) setWeather(value)
    }).catch(() => {
      if (!controller.signal.aborted) setWeather(null)
    })
    return () => controller.abort()
  }, [today])

  const current = generation?.country === country ? generation : undefined
  const daily = useMemo(() => current?.value ? dailyGeneration(current.value) : [], [current])
  const solar: Table = useMemo(() => ({ columns: ['day', 'gwh'], rows: daily }), [daily])
  const cities: Table = useMemo(() => ({ columns: ['city', 'kwh_m2'], rows: weather ?? [] }), [weather])
  const complete = daily.filter((entry) => entry.gwh !== null)
  const latest = complete.at(-1)
  const brightest = weather?.[0]
  const name = areaName(country)
  const metrics = [
    { label: 'Latest complete day', value: latest?.gwh == null ? '—' : `${fmt.format(latest.gwh)} GWh`, detail: latest?.day ?? 'Reported solar generation' },
    { label: 'Seven-day generation', value: complete.length === 7 ? `${fmt.format(complete.reduce((total, day) => total + (day.gwh ?? 0), 0))} GWh` : '—', detail: `${complete.length} of 7 UTC days complete` },
    { label: 'Highest forecast irradiation', value: brightest?.kwh_m2 == null ? '—' : `${fmt.format(brightest.kwh_m2)} kWh/m²`, detail: brightest?.city ?? 'Selected European cities' },
  ]

  async function exportPdf() {
    setExportStatus('loading')
    try {
      const { exportDashboard } = await import('../report/pdf')
      await exportDashboard(name, today, metrics, [
        ...(complete.length ? [{ chart: solarChart, table: solar }] : []),
        ...(weather?.some((row) => row.kwh_m2 !== null) ? [{ chart: weatherChart, table: cities }] : []),
      ])
      setExportStatus('idle')
    } catch {
      setExportStatus('failed')
    }
  }

  return (
    <main className="solar-dashboard">
      <header className="dashboard-heading">
        <div>
          <div className="dashboard-kicker"><Globe2 size={15} /> European solar observatory</div>
          <h1>Solar energy in Europe</h1>
          <p>Grid generation and solar resource forecasts across reporting areas.</p>
        </div>
        <Button icon={<Download size={16} />} loading={exportStatus === 'loading'}
          disabled={!complete.length && !weather?.some((row) => row.kwh_m2 !== null)} onClick={() => void exportPdf()}>Export PDF</Button>
      </header>
      {exportStatus === 'failed' && <Alert type="error" title="Could not export the dashboard. Please try again." />}
      <div className="dashboard-metrics">
        {metrics.map((metric) => <article className="dashboard-metric" key={metric.label}>
          <span>{metric.label}</span><strong>{metric.value}</strong><small>{metric.detail}</small>
        </article>)}
      </div>
      <div className="dashboard-panels">
        <section className="dashboard-panel">
          <header><div><h2>Reported solar generation</h2><p>Last seven completed UTC days</p></div>
            <Select aria-label="Reporting area" value={country} options={options} onChange={setCountry} showSearch={{ optionFilterProp: 'label' }} />
          </header>
          {!current ? <div className="dashboard-state"><Spin /></div>
            : complete.length ? <VegaChart chart={solarChart} table={solar} dark={dark} compact={false} />
            : <div className="dashboard-state">{current.value ? `No complete daily data is available for ${name}.` : `Energy-Charts is temporarily unavailable for ${name}.`}</div>}
          <footer><a href="https://api.energy-charts.info/" target="_blank" rel="noreferrer">Fraunhofer ISE Energy-Charts <ArrowUpRight size={13} /></a></footer>
        </section>
        <section className="dashboard-panel">
          <header><div><h2>Solar resource forecast</h2><p>Horizontal irradiation at selected cities · {today} UTC</p></div><Sun size={22} aria-hidden="true" /></header>
          {weather === undefined ? <div className="dashboard-state"><Spin /></div>
            : weather?.some((row) => row.kwh_m2 !== null) ? <VegaChart chart={weatherChart} table={cities} dark={dark} compact={false} />
            : <div className="dashboard-state">Solar irradiance forecasts are temporarily unavailable.</div>}
          <footer><a href="https://open-meteo.com/en/docs" target="_blank" rel="noreferrer">Open-Meteo <ArrowUpRight size={13} /></a></footer>
        </section>
      </div>
    </main>
  )
}
