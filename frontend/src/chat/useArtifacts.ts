import { useEffect, useMemo, useState } from 'react'
import type { Artifact } from '../api/types'
import { useAccessToken } from '../auth/useAccessToken'

export const artifactRefPattern = /^r\d+_a\d+$/
export type LoadArtifact = (ref: string) => Promise<Artifact>

export function artifactData(artifact: Artifact): Record<string, unknown> {
  let value: unknown = artifact.data
  if (artifact.path) {
    if (!artifact.path.startsWith('/') || /~(?![01])/.test(artifact.path))
      throw new Error('Invalid artifact path.')
    for (const part of artifact.path.slice(1).split('/')) {
      const key = part.replace(/~1/g, '/').replace(/~0/g, '~')
      if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key))
        throw new Error('Artifact data was not found.')
      value = (value as Record<string, unknown>)[key]
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Artifact data must be an object.')
  return value as Record<string, unknown>
}

function createCatalog(chatId: string | null, getAccessToken: () => string | undefined) {
  const endpoint = chatId ? `/agent/chats/${encodeURIComponent(chatId)}/artifacts` : ''
  const cache = new Map<string, Promise<Artifact>>()
  let reads: AbortController | undefined

  async function read(path: string, signal: AbortSignal) {
    const token = getAccessToken()
    if (!endpoint || !token) throw new Error('The artifact is unavailable.')
    const response = await fetch(endpoint + path, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    })
    if (!response.ok) throw new Error('The artifact is unavailable.')
    return response.json()
  }

  const load: LoadArtifact = (ref) => {
    if (!artifactRefPattern.test(ref)) return Promise.reject(new Error('Invalid artifact reference.'))
    const cached = cache.get(ref)
    if (cached) return cached
    reads ??= new AbortController()
    const request = read(`/${ref}`, reads.signal).catch((error) => {
      if (cache.get(ref) === request) cache.delete(ref)
      throw error
    })
    cache.set(ref, request)
    return request
  }

  return {
    load,
    list: (signal: AbortSignal): Promise<string[]> => read('', signal),
    dispose: () => {
      reads?.abort()
      reads = undefined
      cache.clear()
    },
  }
}

export function useArtifacts(chatId: string | null, revision: string) {
  const getAccessToken = useAccessToken()
  const catalog = useMemo(() => createCatalog(chatId, getAccessToken), [chatId, getAccessToken])

  const [snapshot, setSnapshot] = useState<{ catalog: typeof catalog; refs: string[]; failed: boolean }>()
  const [retry, setRetry] = useState(0)

  useEffect(() => () => catalog.dispose(), [catalog])
  useEffect(() => {
    if (!chatId) return
    const controller = new AbortController()
    void catalog.list(controller.signal).then(
      (refs) => {
        if (controller.signal.aborted) return
        setSnapshot({
          catalog,
          refs: refs.filter((ref) => artifactRefPattern.test(ref)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })),
          failed: false,
        })
      },
      () => {
        if (controller.signal.aborted) return
        setSnapshot((previous) => ({
          catalog, refs: previous?.catalog === catalog ? previous.refs : [], failed: true,
        }))
      },
    )
    return () => controller.abort()
  }, [catalog, chatId, revision, retry])

  const current = snapshot?.catalog === catalog ? snapshot : undefined
  return {
    refs: current?.refs ?? [],
    failed: !!current?.failed,
    loading: !!chatId && !current,
    load: catalog.load,
    retry: () => setRetry((value) => value + 1),
  }
}

export function useArtifact(ref: string | undefined, load: LoadArtifact) {
  const [result, setResult] = useState<{ ref: string; load: LoadArtifact; artifact?: Artifact; failed?: boolean }>()
  useEffect(() => {
    if (!ref) return
    let cancelled = false
    void load(ref).then(
      (artifact) => { if (!cancelled) setResult({ ref, load, artifact }) },
      () => { if (!cancelled) setResult({ ref, load, failed: true }) },
    )
    return () => { cancelled = true }
  }, [ref, load])

  return result?.ref === ref && result?.load === load ? result : undefined
}
