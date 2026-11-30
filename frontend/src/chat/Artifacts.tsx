import { ChartNoAxesCombined, Expand, FileJson, FolderOpen, Table2 } from 'lucide-react'
import { Button, Modal, Spin } from 'antd'
import { useMemo, useState } from 'react'
import type { Artifact } from '../api/types'
import { readChart, readTable, type Chart, type Table } from './artifactData'
import { VegaChart } from './VegaChart'
import { type LoadArtifact, type useArtifacts, useArtifact } from './useArtifacts'

function parse<T>(artifact: Artifact | undefined, reader: (artifact: Artifact) => T) {
  if (!artifact) return undefined
  try {
    return reader(artifact)
  } catch {
    return undefined
  }
}

function ChartView({ chart, load, dark, compact }: { chart: Chart; load: LoadArtifact; dark: boolean; compact: boolean }) {
  const source = useArtifact(chart.source, load)
  const table = useMemo(() => parse(source?.artifact, readTable), [source?.artifact])
  if (table) return <VegaChart chart={chart} table={table} dark={dark} compact={compact} />
  return <div className={`artifact-chart-placeholder${compact ? ' is-preview' : ''}`}>{source ? 'Source table unavailable' : <Spin size="small" />}</div>
}

export function InlineChart({ artifactRef, alt, load, dark, onOpen }: {
  artifactRef: string
  alt: string
  load: LoadArtifact
  dark: boolean
  onOpen: (ref: string) => void
}) {
  const result = useArtifact(artifactRef, load)
  const chart = useMemo(() => parse(result?.artifact, readChart), [result?.artifact])
  return (
    <figure className="inline-chart">
      <figcaption className="inline-chart-heading">
        <span className="artifact-symbol"><ChartNoAxesCombined size={17} /></span>
        <strong>{chart && chart.title !== 'Chart' ? chart.title : alt || 'Chart'}</strong>
        <Button type="text" aria-label="Expand chart" icon={<Expand size={16} />} onClick={() => onOpen(artifactRef)} />
      </figcaption>
      {chart ? (
        <ChartView chart={chart} load={load} dark={dark} compact={false} />
      ) : (
        <div className="artifact-chart-placeholder">{result ? 'Chart unavailable' : <Spin size="small" />}</div>
      )}
    </figure>
  )
}

function tableTitle(table: Table): string {
  if (table.columns.includes('price_eur_per_mwh')) return 'Day-ahead electricity prices'
  if (table.columns.includes('source') && table.columns.includes('generation_mw')) return 'Generation by source'
  if (table.columns.includes('energy_mwh')) return 'Solar generation forecast'
  return 'Data table'
}

function ArtifactCard({ artifactRef, load, dark, onOpen }: {
  artifactRef: string
  load: LoadArtifact
  dark: boolean
  onOpen: (ref: string) => void
}) {
  const result = useArtifact(artifactRef, load)
  const chart = useMemo(() => parse(result?.artifact, readChart), [result?.artifact])
  const table = useMemo(() => parse(result?.artifact, readTable), [result?.artifact])
  const title = chart?.title ?? (table ? tableTitle(table) : result?.failed ? 'Unavailable artifact' : 'Tool data')
  if (!result) return <div className="artifact-skeleton" aria-label="Loading artifact" />
  return (
    <button className="artifact-card" onClick={() => onOpen(artifactRef)}>
      <span className="artifact-card-heading">
        <span className="artifact-symbol">
          {chart ? <ChartNoAxesCombined size={16} /> : table ? <Table2 size={16} /> : <FileJson size={16} />}
        </span>
        <span className="artifact-card-copy">
          <strong>{title}</strong>
          <small>{chart ? 'Chart' : table ? `Table · ${table.rows.length.toLocaleString()} rows` : artifactRef}</small>
        </span>
        <Expand size={13} className="artifact-expand" aria-hidden="true" />
      </span>
      {chart && <div className="artifact-preview" aria-hidden="true"><ChartView chart={chart} load={load} dark={dark} compact /></div>}
    </button>
  )
}

export function ArtifactPanel({ catalog, dark, onOpen }: {
  catalog: ReturnType<typeof useArtifacts>
  dark: boolean
  onOpen: (ref: string) => void
}) {
  const [limit, setLimit] = useState(8)
  return (
    <section className="artifact-panel" aria-label="Artifacts">
      <header className="artifact-panel-header">
        <div className="artifact-panel-heading">
          <FolderOpen size={18} aria-hidden="true" />
          <h2>Artifacts</h2>
          {catalog.refs.length > 0 && <span className="artifact-count">{catalog.refs.length}</span>}
        </div>
        </header>
      <div className="artifact-list">
        {catalog.loading && <div className="artifact-empty"><Spin size="small" /></div>}
        {catalog.failed && <div className="artifact-empty"><span>Artifacts unavailable.</span><Button size="small" onClick={catalog.retry}>Retry</Button></div>}
        {!catalog.loading && !catalog.failed && catalog.refs.length === 0 && (
          <div className="artifact-empty">
            <span className="artifact-empty-icon"><ChartNoAxesCombined size={20} /></span>
            <strong>No artifacts yet</strong>
            <span>Tables and charts appear here as the agent creates them.</span>
          </div>
        )}
        {catalog.refs.slice(0, limit).map((ref) => <ArtifactCard key={ref} artifactRef={ref} load={catalog.load} dark={dark} onOpen={onOpen} />)}
        {catalog.refs.length > limit && <Button type="text" onClick={() => setLimit((value) => value + 8)}>Show more</Button>}
      </div>
    </section>
  )
}

function ArtifactTable({ table }: { table: Table }) {
  const [page, setPage] = useState(0)
  const size = 25
  const count = Math.ceil(table.rows.length / size)
  return (
    <>
      <div className="markdown-table artifact-table" tabIndex={0} role="region" aria-label="Artifact data">
        <table>
          <thead><tr>{table.columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
          <tbody>{table.rows.slice(page * size, (page + 1) * size).map((row, index) => (
            <tr key={page * size + index}>{table.columns.map((column) => (
              <td key={column}>{row[column] == null ? '—' : typeof row[column] === 'object' ? JSON.stringify(row[column]) : String(row[column])}</td>
            ))}</tr>
          ))}</tbody>
        </table>
      </div>
      {count > 1 && <div className="artifact-pagination">
        <span>{page * size + 1}–{Math.min((page + 1) * size, table.rows.length)} of {table.rows.length.toLocaleString()} rows</span>
        <Button size="small" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
        <Button size="small" disabled={page + 1 === count} onClick={() => setPage(page + 1)}>Next</Button>
      </div>}
    </>
  )
}

export function ArtifactViewer({ artifactRef, load, dark, onClose }: {
  artifactRef?: string
  load: LoadArtifact
  dark: boolean
  onClose: () => void
}) {
  const result = useArtifact(artifactRef, load)
  const chart = useMemo(() => parse(result?.artifact, readChart), [result?.artifact])
  const table = useMemo(() => parse(result?.artifact, readTable), [result?.artifact])
  return (
    <Modal
      title={chart?.title ?? (table ? tableTitle(table) : 'Artifact')}
      open={!!artifactRef}
      onCancel={onClose}
      footer={null}
      width={900}
      className="artifact-viewer"
      destroyOnHidden
    >
      {artifactRef && <div className="artifact-viewer-meta">{artifactRef}</div>}
      {chart ? <ChartView chart={chart} load={load} dark={dark} compact={false} />
        : table ? <ArtifactTable key={artifactRef} table={table} />
        : result?.artifact ? <pre className="artifact-json">{JSON.stringify(result.artifact.data, null, 2)}</pre>
        : <div className="artifact-chart-placeholder">{result ? 'Artifact unavailable' : <Spin />}</div>}
    </Modal>
  )
}
