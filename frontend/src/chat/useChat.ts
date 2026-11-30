import { useCallback, useEffect, useRef, useState } from 'react'
import { isTerminal, listenToRun } from '../api/events'
import { useRpc, RpcError } from '../api/rpc'
import type { Chat, ChatDetails } from '../api/types'
import { useAccessToken } from '../auth/useAccessToken'
import { applyEvent, startRun } from './run'
import type { RunState } from './run'

interface Submission {
  request_id: string
  chat_id: string | null
  content: string
  created_chat?: Chat
}

export function chatTitle(content: string): string {
  const title = content.trim().replace(/\s+/g, ' ')
  const characters = Array.from(title)
  if (characters.length <= 80) return title

  const preview = characters.slice(0, 79).join('')
  const boundary = preview.lastIndexOf(' ')
  return `${boundary > preview.length / 2 ? preview.slice(0, boundary) : preview}…`
}

export function useChat() {
  const rpc = useRpc()
  const getAccessToken = useAccessToken()
  const [chats, setChats] = useState<Chat[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [chat, setChat] = useState<ChatDetails | null>(null)
  const [run, setRun] = useState<RunState | null>(null)
  const [archivedRuns, setArchivedRuns] = useState<Record<number, RunState>>({})
  const [loadingList, setLoadingList] = useState(true)
  const [loadingChat, setLoadingChat] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const selected = useRef<string | null>(null)
  const loadVersion = useRef(0)
  const retrySubmission = useRef<Submission | null>(null)

  const selectChat = useCallback((id: string | null) => {
    if (selected.current === id && id !== null) return

    selected.current = id
    loadVersion.current++
    retrySubmission.current = null
    setSelectedId(id)
    setChat(null)
    setRun(null)
    setArchivedRuns({})
    setError(null)
    setSending(false)
    setLoadingChat(!!id)
  }, [])

  const refreshList = useCallback(async (signal?: AbortSignal) => {
    const items = await rpc('ListChats', {}, signal)
    setChats(items)
  }, [rpc])

  const loadChat = useCallback(
    async (id: string, signal?: AbortSignal, keepRun = false) => {
      const version = ++loadVersion.current
      const current = () =>
        selected.current === id &&
        loadVersion.current === version &&
        !signal?.aborted

      try {
        const details = await rpc('GetChat', { chat_id: id }, signal)
        if (!current()) return

        let active = null
        if (details.active_run_id) {
          const last = details.messages.at(-1)
          if (
            last?.role !== 'user' ||
            typeof last.payload.content !== 'string'
          ) {
            throw new Error('The active request could not be recovered.')
          }

          // Reusing the run ID also recovers a request whose original enqueue was not confirmed.
          const confirmed = await rpc(
            'SendMessage',
            {
              request_id: details.active_run_id,
              chat_id: id,
              content: last.payload.content,
            },
            signal,
          )
          active = startRun(confirmed.run_id, confirmed.events_url)
        }
        if (!current()) return

        setChat(details)
        if (!keepRun || active) setRun(active)
        setError(null)
      } catch (cause) {
        if (current())
          setError(
            cause instanceof Error
              ? cause.message
              : 'The chat could not be loaded.',
          )
      } finally {
        if (current()) setLoadingChat(false)
      }
    },
    [rpc],
  )

  useEffect(() => {
    const controller = new AbortController()
    // oxlint-disable-next-line react/set-state-in-effect -- State updates follow asynchronous network responses.
    void refreshList(controller.signal)
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error
              ? cause.message
              : 'Chats could not be loaded.',
          )
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingList(false)
      })

    return () => controller.abort()
  }, [refreshList])

  useEffect(() => {
    if (!selectedId || chat?.id === selectedId) return
    const controller = new AbortController()
    // oxlint-disable-next-line react/set-state-in-effect -- State updates follow asynchronous network responses.
    void loadChat(selectedId, controller.signal)
    return () => controller.abort()
  }, [selectedId, chat?.id, loadChat])

  const runId = run?.id
  const runUrl = run?.url
  const streamActive = run?.phase === 'waiting' || run?.phase === 'running'

  useEffect(() => {
    if (!streamActive || !runId || !runUrl || !selectedId) return

    return listenToRun(
      runUrl,
      getAccessToken,
      (event) => {
        if (selected.current !== selectedId) return
        setRun((previous) =>
          previous?.id === runId ? applyEvent(previous, event) : previous,
        )
        if (isTerminal(event)) {
          setLoadingChat(true)
          void loadChat(selectedId, undefined, true)
        }
      },
      (connection) => {
        if (selected.current === selectedId)
          setRun((previous) => previous?.id === runId ? { ...previous, connection } : previous)
      },
      (message) => {
        if (selected.current !== selectedId) return
        setRun((previous) => previous?.id === runId ? { ...previous, phase: 'failed' } : previous)
        setError(message)
      },
    )
  }, [streamActive, runId, runUrl, selectedId, loadChat, getAccessToken])

  async function submit(pending: Submission): Promise<boolean> {
    const sourceChat = selected.current
    const sourceVersion = loadVersion.current
    const current = () => selected.current === sourceChat && loadVersion.current === sourceVersion
    setSending(true)
    setError(null)
    retrySubmission.current = pending

    try {
      if (!pending.chat_id) {
        pending.created_chat = await rpc('CreateChat', { title: chatTitle(pending.content) })
        pending.chat_id = pending.created_chat.id
      }

      if (chat?.id === pending.chat_id && chat.title === 'New chat' && chat.messages.length === 0)
        await renameChat(pending.chat_id, chatTitle(pending.content))

      const started = await rpc('SendMessage', {
        request_id: pending.request_id,
        chat_id: pending.chat_id,
        content: pending.content,
      })
      if (pending.created_chat) {
        const created = pending.created_chat
        setChats((items) => items.some((item) => item.id === created.id) ? items : [created, ...items])
      }
      if (!current()) return false

      if (sourceChat === null && pending.created_chat) {
        selectChat(pending.chat_id)
        setChat({ ...pending.created_chat, messages: [] })
        setLoadingChat(false)
      }

      retrySubmission.current = null
      setChat((current) => {
        if (!current || current.id !== pending.chat_id) return current
        if (current.active_run_id === started.run_id) return current

        return {
          ...current,
          active_run_id: started.run_id,
          messages: [
            ...current.messages,
            {
              id: -Date.now(),
              chat_id: current.id,
              role: 'user',
              payload: { content: pending.content },
              created_at: new Date().toISOString(),
            },
          ],
        }
      })
      const last = chat?.messages.at(-1)
      if (run?.phase === 'completed' && last?.role === 'assistant' && chat?.id === pending.chat_id)
        setArchivedRuns((previous) => ({ ...previous, [last.id]: run }))
      setRun(startRun(started.run_id, started.events_url))
      return true
    } catch (cause) {
      if (current()) {
        if (cause instanceof RpcError && cause.code !== -32603) {
          retrySubmission.current = null
          if (cause.code === -32003 && sourceChat) {
            setLoadingChat(true)
            await loadChat(sourceChat)
          }
        }
        setError(
          cause instanceof Error
            ? cause.message
            : 'The message could not be sent.',
        )
      }
      return false
    } finally {
      if (current() || selected.current === pending.chat_id) setSending(false)
    }
  }

  async function send(content: string): Promise<boolean> {
    if (!content.trim() || busy || loadingList) return false
    const chatID = selected.current
    const previous = retrySubmission.current
    const pending =
      previous && previous.content === content &&
      (previous.chat_id === chatID || (chatID === null && previous.created_chat))
        ? previous
        : { request_id: crypto.randomUUID(), chat_id: chatID, content }
    return submit(pending)
  }

  async function retry(): Promise<boolean> {
    if (retrySubmission.current && (selectedId === null || retrySubmission.current.chat_id === selectedId))
      return submit(retrySubmission.current)
    if (selectedId) {
      setLoadingChat(true)
      await loadChat(selectedId)
    } else {
      try {
        await refreshList()
        if (selected.current === null) setError(null)
      } catch (cause) {
        setError(
          cause instanceof Error ? cause.message : 'Chats could not be loaded.',
        )
      }
    }
    return false
  }

  async function renameChat(id: string, title: string) {
    const updated = await rpc('RenameChat', { chat_id: id, new_title: title })
    setChats((items) => items.map((item) => (item.id === id ? updated : item)))
    setChat((current) =>
      current?.id === id ? { ...current, title: updated.title } : current,
    )
  }

  async function deleteChat(id: string) {
    await rpc('DeleteChat', { chat_id: id })
    const remaining = chats.filter((item) => item.id !== id)
    setChats(remaining)
    if (selected.current === id) selectChat(remaining[0]?.id ?? null)
  }

  async function deleteAllChats() {
    await rpc('DeleteAllChats', {})
    setChats([])
    selectChat(null)
  }

  const busy =
    sending ||
    loadingChat ||
    streamActive

  return {
    chats,
    chat,
    run,
    archivedRuns,
    selectedId,
    loadingList,
    loadingChat,
    sending,
    error,
    busy,
    selectChat,
    newChat: () => selectChat(null),
    renameChat,
    deleteChat,
    deleteAllChats,
    send,
    retry,
  }
}
