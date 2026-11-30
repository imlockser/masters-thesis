import type { AgentEvent, AgentToolEvent, ResponseItem } from '../api/types'

export interface RunRound {
  round: number
  attempt: string
  thinking: string
  answer: string
  tools: AgentToolEvent[]
}

export interface RunState {
  id: string
  url: string
  cursor: number
  phase: 'waiting' | 'running' | 'completed' | 'failed'
  connection: 'open' | 'reconnecting'
  rounds: RunRound[]
  answer?: string
  artifactRevision: number
  error?: string
}

export function startRun(id: string, url: string): RunState {
  return {
    id,
    url,
    cursor: -1,
    phase: 'waiting',
    connection: 'open',
    rounds: [],
    artifactRevision: -1,
  }
}

function finalAnswer(output: ResponseItem[]): string {
  const messages: string[] = []
  for (const item of [...output].reverse()) {
    if (item?.type === 'function_call_output') break
    if (item?.type !== 'message' || item.role !== 'assistant' || !Array.isArray(item.content)) continue
    const text = item.content.filter((part) => part?.type === 'output_text').map((part) => part.text ?? '').join('')
    if (text) messages.unshift(text)
  }
  return messages.join('\n')
}

export function applyEvent(state: RunState, event: AgentEvent): RunState {
  if (event.id <= state.cursor || state.phase === 'completed' || state.phase === 'failed') return state
  const next = { ...state, cursor: event.id }

  switch (event.kind) {
    case 'done':
      return { ...next, phase: 'completed', answer: finalAnswer(event.output), artifactRevision: event.id }
    case 'failed':
      return { ...next, phase: 'failed', artifactRevision: event.id, error: 'The agent could not complete this request. You can send another message.' }
    case 'round_started': {
      const previous = next.rounds.find((round) => round.round === event.round)
      if (previous?.attempt === event.attempt_id) return next
      return {
        ...next,
        phase: 'running',
        rounds: [
          ...next.rounds.filter((round) => round.round < event.round),
          { round: event.round, attempt: event.attempt_id, thinking: '', answer: '', tools: [] },
        ],
      }
    }
    default: {
      const round = next.rounds.at(-1)
      if (round?.round !== event.round || round.attempt !== event.attempt_id) return next

      let updated: RunRound
      if (event.kind === 'tool_call') {
        if (round.tools.some((tool) => tool.call_id === event.call_id)) return next
        updated = { ...round, tools: [...round.tools, event] }
        next.artifactRevision = event.id
      } else {
        updated = { ...round, [event.kind]: round[event.kind] + event.text }
      }
      return { ...next, rounds: [...next.rounds.slice(0, -1), updated] }
    }
  }
}
