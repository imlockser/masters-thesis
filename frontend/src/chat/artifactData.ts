import type { Artifact } from '../api/types'
import { artifactData, artifactRefPattern } from './useArtifacts'

export interface Table {
  columns: string[]
  rows: Record<string, unknown>[]
}

export function readTable(artifact: Artifact): Table {
  const data = artifactData(artifact)
  const fields = (data.schema as { fields?: { name: string }[] } | undefined)?.fields
  if (artifact.kind !== 'table' || !Array.isArray(fields) || !Array.isArray(data.data))
    throw new Error('Invalid table artifact.')
  return { columns: fields.map((field) => field.name), rows: data.data }
}

export interface Chart {
  source: string
  title: string
  mark: unknown
  encoding: Record<string, unknown>
}

export function readChart(artifact: Artifact): Chart {
  const data = artifactData(artifact)
  const spec = data.spec as { title?: unknown; mark?: unknown; encoding?: Record<string, unknown> } | undefined
  if (artifact.kind !== 'chart' || typeof data.artifact_ref !== 'string' ||
    !artifactRefPattern.test(data.artifact_ref) || !spec?.mark || !spec.encoding)
    throw new Error('Invalid chart artifact.')
  return {
    source: data.artifact_ref,
    title: typeof spec.title === 'string' && spec.title.trim() ? spec.title.trim() : 'Chart',
    mark: spec.mark,
    encoding: spec.encoding,
  }
}
