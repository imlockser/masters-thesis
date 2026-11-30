export interface Chat {
  id: string
  user_id: string
  title: string
  created_at: string
}

export interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface Message {
  role: 'user' | 'assistant' | 'tool'
  content?: string | { type: string; text?: string }[] | null
  tool_calls?: ToolCall[]
  tool_call_id?: string
}

export interface StoredMessage {
  id: number
  chat_id: string
  role: Message['role']
  payload: Omit<Message, 'role'>
  created_at: string
}

export interface ChatDetails extends Chat {
  messages: StoredMessage[]
  active_run_id?: string
}

export interface StartedRun {
  run_id: string
  events_url: string
}

export interface Artifact {
  kind: 'table' | 'chart' | 'unknown'
  data: Record<string, unknown>
  path?: string | null
}

export interface TokenUsage {
  input_tokens: number
  output_tokens: number
  total_tokens: number
  cached_tokens: number | null
}

interface Attempt {
  round: number
  attempt_id: string
}

export type AgentToolEvent = Attempt & {
  kind: 'tool_call'
  name: string
  arguments: Record<string, unknown>
  call_id: string
  result: string
}

export type AgentEvent = { id: number } & (
  | (Attempt & { kind: 'round_started' })
  | (Attempt & { kind: 'thinking' | 'answer'; text: string })
  | AgentToolEvent
  | { kind: 'done'; output: ResponseItem[]; rounds: number; duration_sec: number; usage: TokenUsage | null }
  | { kind: 'failed'; message: string; round?: number; attempt_id?: string; usage?: TokenUsage | null }
)

export interface ResponseItem {
  type?: string
  role?: string
  content?: { type: string; text?: string }[] | string
}

export function messageText(message: Message): string {
  if (typeof message.content === 'string') return message.content

  return (
    message.content
      ?.filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('\n') ?? ''
  )
}
