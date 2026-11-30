import { Activity, Check, ChevronDown, CircleAlert, Download, LoaderCircle, Sparkles, Wrench } from 'lucide-react'
import { Button, App } from 'antd'
import { Children, isValidElement, memo, useEffect, useRef, useState } from 'react'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { messageText } from '../api/types'
import type { ChatDetails } from '../api/types'
import { InlineChart } from './Artifacts'
import type { RunState } from './run'
import { artifactRefPattern, type LoadArtifact } from './useArtifacts'

function toolName(name: string): string {
  name = name.replace(/^thesis-/, '')
  if (name === 'get_european_solar_generation') return 'European solar generation'
  if (name === 'forecast_solar_irradiance') return 'Solar irradiance forecast'
  if (name === 'forecast_solar_generation') return 'Solar forecast'
  if (name === 'find_best_solar_window') return 'Best solar window'
  if (name === 'get_electricity_prices') return 'Day-ahead electricity prices'
  if (name === 'get_generation_mix') return 'Historical generation mix'
  if (name === 'plot_table') return 'Prepare chart'
  if (name === 'query_table') return 'Query table'
  if (name === 'remember') return 'User memory'
  return name.replaceAll('_', ' ')
}

interface MarkdownNode {
  type: string
  value?: string
  children?: MarkdownNode[]
}

function preserveLineBreaks() {
  function visit(node: MarkdownNode) {
    if (!node.children) return

    node.children = node.children.flatMap((child): MarkdownNode[] => {
      visit(child)
      if (child.type === 'html' && /^<br\s*\/?>$/i.test(child.value ?? ''))
        return [{ type: 'break' }]

      if (child.type !== 'text' || !child.value?.includes('\n')) return [child]

      return child.value.split('\n').flatMap((value, index) =>
        index === 0
          ? [{ type: 'text', value }]
          : [{ type: 'break' }, { type: 'text', value }],
      )
    })
  }

  return visit
}

function chartRef(src?: string) {
  const ref = src?.startsWith('chart:') ? src.slice(6) : ''
  return artifactRefPattern.test(ref) ? ref : undefined
}

interface ChartPresentation {
  loadArtifact?: LoadArtifact
  dark?: boolean
  onOpenArtifact?: (ref: string) => void
}

const Answer = memo(function Answer({ text, loadArtifact, dark = false, onOpenArtifact }: ChartPresentation & { text: string }) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm, preserveLineBreaks]}
        skipHtml
        urlTransform={(url, key) => key === 'src' && chartRef(url) ? url : defaultUrlTransform(url)}
        components={{
          table: ({ children }) => (
            <div className="markdown-table" tabIndex={0} role="region" aria-label="Table">
              <table>{children}</table>
            </div>
          ),
          p: ({ children }) => Children.toArray(children).some(
            (child) => isValidElement<{ src?: string }>(child) && chartRef(child.props.src),
          ) ? <div className="chart-paragraph">{children}</div> : <p>{children}</p>,
          img: ({ src, alt }) => {
            const ref = typeof src === 'string' ? chartRef(src) : undefined
            return ref && loadArtifact && onOpenArtifact
              ? <InlineChart artifactRef={ref} alt={alt ?? ''} load={loadArtifact} dark={dark} onOpen={onOpenArtifact} />
              : <img src={ref ? undefined : src} alt={alt ?? ''} loading="lazy" />
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})

function ToolResult({ name, result }: { name: string; result: string }) {
  const long = result.length > 240 || result.split('\n').length > 2
  const failed = result.startsWith('Tool error:')
  const [expanded, setExpanded] = useState(false)
  const endOfMetadata = result.indexOf('\n\n')
  const preview = result.startsWith('Artifact reference:') && endOfMetadata >= 0
    ? result.slice(endOfMetadata + 2) : result
  return (
    <div className="tool-entry">
      <div className="tool-heading">
        <Wrench size={14} aria-hidden="true" />
        <strong>{toolName(name)}</strong>
        {failed
          ? <span className="tool-status is-error"><CircleAlert size={13} /> Error</span>
          : <span className="tool-status"><Check size={13} /> Done</span>}
      </div>
      {result && <div className={`tool-result${long && !expanded ? ' is-preview' : ''}`}>{long && !expanded ? preview : result}</div>}
      {long && (
        <button type="button" className="tool-toggle" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
          {expanded ? 'Show less' : 'Show full result'} <ChevronDown size={12} />
        </button>
      )}
    </div>
  )
}

function ActivityPanel({ run, active }: { run: RunState; active: boolean }) {
  const [open, setOpen] = useState<boolean>()
  const expanded = open ?? active
  const calls = run.rounds.reduce((count, round) => count + round.tools.length, 0)
  const hasThinking = run.rounds.some((round) => round.thinking)
  const hasNotes = run.rounds.slice(0, -1).some((round) => round.answer)
  if (!active && !hasThinking && !hasNotes && !calls) return null

  return (
    <section className="activity-panel" aria-label="Agent activity">
      <button type="button" className="activity-toggle" onClick={() => setOpen(!expanded)} aria-expanded={expanded}>
        <span className="activity-icon"><Activity size={16} /></span>
        <span>{active ? 'Agent activity' : 'Activity'}</span>
        <span className="activity-summary">{calls > 0 ? `${calls} ${calls === 1 ? 'action' : 'actions'}` : hasThinking ? 'Thinking' : ''}</span>
        <ChevronDown size={15} className="activity-chevron" aria-hidden="true" />
      </button>
      {expanded && (
        <div className="activity-content">
          {run.rounds.map((round, index) => {
            const last = index === run.rounds.length - 1
            const roundAnswer = last ? '' : round.answer
            if (!round.thinking && !roundAnswer && !round.tools.length) return null
            return (
              <div className="activity-round" key={round.attempt}>
                {round.thinking && <div className="thinking-entry">
                  <div className="thinking-title"><Sparkles size={14} /> Thinking</div>
                  <div className="thinking-text">{round.thinking}</div>
                </div>}
                {roundAnswer && <div className="thinking-text">{roundAnswer}</div>}
                {round.tools.map((tool) => <ToolResult key={tool.call_id} name={tool.name} result={tool.result} />)}
              </div>
            )
          })}
          {active && (
            <div className="activity-progress" role="status">
              <LoaderCircle size={15} className="loading-icon" />
              {run.connection === 'reconnecting' ? 'Reconnecting…' : run.phase === 'waiting' ? 'Starting…' : 'Working…'}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function AgentMessage({ text, run, title, question, ...presentation }: ChartPresentation & {
  text: string; run?: RunState; title: string; question: string
}) {
  const { message } = App.useApp()
  const [exporting, setExporting] = useState(false)
  const active = run?.phase === 'waiting' || run?.phase === 'running'
  async function save() {
    if (!presentation.loadArtifact) return
    setExporting(true)
    try {
      const { exportAnswer } = await import('../report/pdf')
      await exportAnswer(title, question, text, presentation.loadArtifact)
    } catch {
      void message.error('The report could not be exported. Please try again.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <article className="message message-assistant">
      <div className="message-label">
        <span className="agent-avatar"><Sparkles size={15} /></span> Agent
        {text && !active && !run?.error && presentation.loadArtifact &&
          <Button className="answer-export" type="text" size="small" icon={<Download size={15} />}
            loading={exporting} onClick={() => void save()}>Save as PDF</Button>}
      </div>
      {run && <ActivityPanel key={`${run.id}:${active}`} run={run} active={active} />}
      {text && <Answer text={text} {...presentation} />}
      {run?.error && <div className="run-error" role="alert"><CircleAlert size={16} />{run.error}</div>}
    </article>
  )
}

export function MessageList({ chat, run, archivedRuns = {}, ...presentation }: ChartPresentation & {
  chat: ChatDetails
  run: RunState | null
  archivedRuns?: Record<number, RunState>
}) {
  const container = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const final = chat.messages.at(-1)
  const savedRun = run?.phase === 'completed' && final?.role === 'assistant' ? final.id : undefined
  const questionAt = (index: number) => {
    const user = chat.messages.slice(0, index).findLast((entry) => entry.role === 'user')
    return user ? messageText({ role: 'user', ...user.payload }) : ''
  }
  const liveText = run?.answer ?? run?.rounds.at(-1)?.answer ?? ''

  useEffect(() => { follow.current = true }, [chat.id])
  useEffect(() => {
    const scroll = container.current
    const content = column.current
    if (!scroll || !content) return
    const scrollIfAtBottom = () => { if (follow.current) scroll.scrollTop = scroll.scrollHeight }
    scrollIfAtBottom()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(scrollIfAtBottom)
    observer.observe(content)
    return () => observer.disconnect()
  }, [chat.id])
  useEffect(() => {
    if (follow.current && container.current) container.current.scrollTop = container.current.scrollHeight
  }, [chat.messages, run])

  return (
    <div ref={container} className="message-scroll" role="log" aria-label="Chat" aria-live="off" onScroll={() => {
      const element = container.current
      if (element) follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 96
    }}>
      <div ref={column} className="message-column">
        {chat.messages.map((entry, index) => {
          const text = messageText({ role: entry.role, ...entry.payload })
          if (entry.role === 'tool') {
            const call = chat.messages.slice(0, index).findLast(
              (item) => item.payload.tool_calls?.some((tool) => tool.id === entry.payload.tool_call_id),
            )?.payload.tool_calls?.find((tool) => tool.id === entry.payload.tool_call_id)
            return call ? <ToolResult key={entry.id} name={call.function.name} result={text} /> : null
          }
          if (entry.role === 'assistant') {
            if (!text) return null
            const associatedRun = entry.id === savedRun ? run ?? undefined : archivedRuns[entry.id]
            return <AgentMessage key={associatedRun?.id ?? entry.id} text={text} run={associatedRun} title={chat.title} question={questionAt(index)} {...presentation} />
          }
          return (
            <article key={entry.id} className="message message-user">
              <span className="message-label">You</span>
              <div className="user-text">{text}</div>
            </article>
          )
        })}
        {run && savedRun === undefined && <AgentMessage key={run.id} text={liveText} run={run} title={chat.title} question={questionAt(chat.messages.length)} {...presentation} />}
      </div>
    </div>
  )
}
