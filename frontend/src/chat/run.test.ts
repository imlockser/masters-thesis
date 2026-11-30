import { expect, it } from 'vitest'
import type { AgentEvent } from '../api/types'
import { applyEvent, startRun } from './run'

it('drops provisional deltas from a retried round and ignores replayed offsets and stale attempts', () => {
  const attempt = { round: 1, attempt_id: 'first' }
  const retry = { round: 1, attempt_id: 'retry' }
  const events: AgentEvent[] = [
    { ...attempt, id: 0, kind: 'round_started' },
    { ...attempt, id: 1, kind: 'thinking', text: 'Old thinking' },
    { ...attempt, id: 2, kind: 'answer', text: 'Provisional answer' },
    { ...retry, id: 3, kind: 'round_started' },
    { ...attempt, id: 4, kind: 'answer', text: 'Stale answer' },
    { ...retry, id: 5, kind: 'thinking', text: 'New thinking' },
    { ...retry, id: 5, kind: 'thinking', text: 'Replay' },
    { ...retry, id: 6, kind: 'answer', text: 'New answer' },
  ]

  const state = events.reduce(applyEvent, startRun('id', '/events'))
  expect(state.cursor).toBe(6)
  expect(state.rounds).toEqual([{
    round: 1, attempt: 'retry', thinking: 'New thinking', answer: 'New answer', tools: [],
  }])
})

it('keeps completed tool actions and extracts the final answer from durable output', () => {
  const first = { round: 1, attempt_id: 'first' }
  const next = { round: 2, attempt_id: 'next' }
  const tool = {
    ...first, id: 1, kind: 'tool_call', call_id: 'tool-1', name: 'plot_table', arguments: {}, result: 'Prepared',
  } as const
  const events: AgentEvent[] = [
    { ...first, id: 0, kind: 'round_started' },
    tool,
    { ...tool, id: 2 },
    { ...next, id: 3, kind: 'round_started' },
    { ...next, id: 4, kind: 'answer', text: 'Stream preview' },
    {
      id: 5, kind: 'done', duration_sec: 3, rounds: 2, usage: null,
      output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Earlier' }] },
        { type: 'function_call_output' },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Final answer' }] },
      ],
    },
  ]
  const state = events.reduce(applyEvent, startRun('id', '/events'))
  expect(state.rounds[0].tools).toEqual([tool])
  expect(state.answer).toBe('Final answer')
  expect(state.phase).toBe('completed')
  expect(state.artifactRevision).toBe(5)
})

it('opens a failed turn for inspection while ignoring subsequent frames', () => {
  const initial = startRun('id', '/events')
  const failed = applyEvent(initial, { id: 0, kind: 'failed', message: 'Upstream error' })
  expect(failed.phase).toBe('failed')
  expect(applyEvent(failed, { id: 1, kind: 'round_started', round: 1, attempt_id: 'attempt' })).toBe(failed)
})
