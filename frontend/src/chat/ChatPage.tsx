import {
  BarChartOutlined,
  ClockCircleOutlined,
  MenuOutlined,
  RiseOutlined,
  SunOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons'
import {
  Alert,
  App,
  Button,
  Drawer,
  type GetRef,
  Grid,
  Input,
  Layout,
  Modal,
  Spin,
  Typography,
} from 'antd'
import { PanelRight } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import type { Chat } from '../api/types'
import { ArtifactPanel, ArtifactViewer } from './Artifacts'
import { ChatActions, ChatSidebar } from './ChatSidebar'
import { MessageInput } from './MessageInput'
import { MessageList } from './MessageList'
import { useArtifacts } from './useArtifacts'
import { useChat } from './useChat'

const sidebarWidth = 272

const prompts = [
  {
    title: 'Solar forecast', detail: 'Today’s solar resource', icon: <SunOutlined />,
    text: 'Forecast hourly solar irradiance in Madrid today and show it as a line chart.',
  },
  {
    title: 'Best solar hours', detail: 'Peak two-hour window', icon: <ClockCircleOutlined />,
    text: 'Which two consecutive hours tomorrow have the highest forecast solar irradiance in Rome?',
  },
  {
    title: 'Cross-country comparison', detail: 'Spain and France', icon: <RiseOutlined />,
    text: 'Compare reported solar generation in Spain and France for the latest complete UTC day, with charts.',
  },
  {
    title: 'European solar report', detail: 'EU weekly generation', icon: <BarChartOutlined />,
    text: 'Prepare a concise report on reported European Union solar generation over the last seven complete UTC days. Include a chart and explain the main changes.',
  },
]

export function ChatPage({ dark, onToggleTheme, visible = true }: {
  dark: boolean
  onToggleTheme: () => void
  visible?: boolean
}) {
  const state = useChat()
  const { message, modal } = App.useApp()
  const screens = Grid.useBreakpoint()
  const [drawer, setDrawer] = useState(false)
  const [artifactsOpen, setArtifactsOpen] = useState(false)
  const [focused, setFocused] = useState<{ chatId: string | null; ref: string }>()
  const artifactRevision = state.run && state.run.artifactRevision >= 0
    ? `${state.run.id}:${state.run.artifactRevision}`
    : ''
  const artifacts = useArtifacts(state.selectedId, artifactRevision)
  const openArtifact = useCallback((ref: string) => {
    setArtifactsOpen(false)
    setFocused({ chatId: state.selectedId, ref })
  }, [state.selectedId])
  const [openChatMenuId, setOpenChatMenuId] = useState<string | null>(null)
  const [mutating, setMutating] = useState(false)
  const [deletingAll, setDeletingAll] = useState(false)
  const deletePending = useRef(false)
  const messageInput = useRef<GetRef<typeof Input.TextArea>>(null)
  const [renaming, setRenaming] = useState<Chat | null>(null)
  const [title, setTitle] = useState('')
  const [input, setInput] = useState({ chatId: state.selectedId, value: '' })
  const draft = input.chatId === state.selectedId ? input.value : ''
  const setDraft = (value: string) =>
    setInput({ chatId: state.selectedId, value })

  async function mutate(action: () => Promise<void>) {
    setMutating(true)
    try {
      await action()
    } catch (cause) {
      void message.error(
        cause instanceof Error ? cause.message : 'The operation failed.',
      )
    } finally {
      setMutating(false)
    }
  }

  function openRename(chat: Chat) {
    setRenaming(chat)
    setTitle(chat.title)
  }

  function confirmDelete(chat?: Chat) {
    const confirmation = modal.confirm({
      title: chat ? `Delete “${chat.title}”?` : 'Delete all chats?',
      content: chat
        ? 'The chat history will be permanently deleted. This cannot be undone.'
        : 'All your chats and messages will be permanently deleted. This cannot be undone.',
      okText: chat ? 'Delete' : 'Delete all chats',
      okButtonProps: { danger: true },
      closable: true,
      mask: { closable: true },
      onOk: async () => {
        if (deletePending.current) return
        deletePending.current = true
        setDeletingAll(!chat)
        confirmation.update({
          closable: false,
          keyboard: false,
          mask: { closable: false },
          cancelButtonProps: { disabled: true },
        })
        try {
          if (chat) await state.deleteChat(chat.id)
          else await state.deleteAllChats()
        } catch (cause) {
          void message.error(
            cause instanceof Error
              ? cause.message
              : 'Chats could not be deleted.',
          )
          throw cause
        } finally {
          deletePending.current = false
          setDeletingAll(false)
          confirmation.update({
            closable: true,
            keyboard: true,
            mask: { closable: true },
            cancelButtonProps: { disabled: false },
          })
        }
      },
    })
  }

  const active =
    state.run?.phase === 'waiting' || state.run?.phase === 'running'
  const activeChatId = active ? state.selectedId : null
  const loading = state.loadingChat || state.loadingList
  const conversation = state.chat && (state.chat.messages.length > 0 || state.run) ? state.chat : null
  const showWelcome = !loading && !conversation
  const inputDisabled = !visible || state.busy || state.loadingList || (!!state.selectedId && !state.chat)
  const sidebar = (
    <ChatSidebar
      dark={dark}
      onToggleTheme={onToggleTheme}
      chats={state.chats}
      selectedId={state.selectedId}
      activeChatId={activeChatId}
      loading={state.loadingList}
      mutating={mutating}
      deletingAll={deletingAll}
      onSelect={(id) => {
        state.selectChat(id)
        setDrawer(false)
      }}
      onCreate={() => {
        state.newChat()
        setInput({ chatId: null, value: '' })
        setDrawer(false)
      }}
      onRename={openRename}
      onDelete={(chat) => confirmDelete(chat)}
      onDeleteAll={() => {
        setDrawer(false)
        confirmDelete()
      }}
    />
  )
  return (
    <Layout className="app-layout">
      {screens.lg ? (
        <Layout.Sider width={sidebarWidth} theme="light" className="sidebar">
          {sidebar}
        </Layout.Sider>
      ) : (
        <Drawer
          aria-label="Chats"
          closable={false}
          placement="left"
          open={drawer}
          onClose={() => setDrawer(false)}
          size={sidebarWidth}
          styles={{ body: { padding: 0 } }}
        >
          {sidebar}
        </Drawer>
      )}

      <Layout className="conversation-layout">
        {(!screens.lg || !screens.xl || conversation) && (
          <header className="conversation-header">
            {!screens.lg && (
              <Button
                type="text"
                icon={<MenuOutlined />}
                aria-label="Open chats"
                onClick={() => setDrawer(true)}
              />
            )}
            {conversation && (
              <h1 className="conversation-heading">
                <ChatActions
                  chat={conversation}
                  deleteDisabled={activeChatId === conversation.id}
                  onRename={openRename}
                  onDelete={confirmDelete}
                  placement="bottomLeft"
                  classNames={{ root: 'framed-menu-popup' }}
                  minWidth={0}
                  autoFocus
                  disabled={mutating}
                  open={openChatMenuId === conversation.id}
                  onOpenChange={(open) => setOpenChatMenuId(open ? conversation.id : null)}
                >
                  <Button
                    className="conversation-menu-trigger"
                    type="text"
                    aria-haspopup="menu"
                    aria-expanded={openChatMenuId === conversation.id}
                    title={conversation.title}
                  >
                    <span className="conversation-title">{conversation.title}</span>
                    <span className="chevron" aria-hidden="true" />
                  </Button>
                </ChatActions>
              </h1>
            )}
            {!screens.xl && (
              <Button type="text" className="open-artifacts" icon={<PanelRight size={18} />}
                aria-label="Open artifacts" title="Artifacts" onClick={() => setArtifactsOpen(true)} />
            )}
          </header>
        )}

        {state.error && (
          <div className="error-banner">
            <Alert
              type="error"
              showIcon
              title="Something went wrong"
              description={state.error}
              action={
                <Button
                  size="small"
                  loading={state.sending || state.loadingChat}
                  onClick={() => {
                    void state.retry().then((sent) => {
                      if (sent) setDraft('')
                    })
                  }}
                >
                  Retry
                </Button>
              }
            />
          </div>
        )}

        <main className={`conversation-main${showWelcome ? ' conversation-start' : ''}`}>
          {loading && !conversation ? (
            <div className="centered">
              <Spin delay={300} description="Loading chat…" style={{ color: 'var(--ant-color-text-secondary)' }} />
            </div>
          ) : conversation ? (
            <MessageList
              chat={conversation}
              run={state.run}
              archivedRuns={state.archivedRuns}
              dark={dark}
              loadArtifact={artifacts.load}
              onOpenArtifact={openArtifact}
            />
          ) : (
            <div className="welcome">
              <span className="welcome-mark" aria-hidden="true"><ThunderboltOutlined /></span>
              <Typography.Title level={1} className="welcome-title">
                Explore Europe’s solar energy
              </Typography.Title>
              <Typography.Paragraph type="secondary">
                Solar generation, irradiance forecasts, and cross-country comparisons.
              </Typography.Paragraph>
            </div>
          )}

          {showWelcome && (
            <section className="welcome-prompts" aria-labelledby="quick-start-heading">
              <h2 id="quick-start-heading">Quick start</h2>
              <div className="prompt-grid">
                {prompts.map((prompt) => (
                  <Button
                    key={prompt.title}
                    className="prompt-button"
                    disabled={inputDisabled}
                    onClick={() => {
                      setDraft(prompt.text)
                      messageInput.current?.focus({ cursor: 'end' })
                    }}
                  >
                    <span className="prompt-icon" aria-hidden="true">{prompt.icon}</span>
                    <span className="prompt-copy">
                      <strong>{prompt.title}</strong>
                      <span>{prompt.detail}</span>
                    </span>
                  </Button>
                ))}
              </div>
            </section>
          )}
          <MessageInput
            key={state.selectedId ?? 'draft'}
            inputRef={messageInput}
            value={draft}
            onChange={setDraft}
            disabled={inputDisabled}
            sending={state.sending}
            onSend={() => {
              if (draft.trim() && !state.busy)
                void state.send(draft).then((sent) => {
                  if (sent) setDraft('')
                })
            }}
          />
        </main>
      </Layout>

      {screens.xl ? (
        <Layout.Sider width={sidebarWidth} className="artifacts-sidebar" theme="light">
          <ArtifactPanel key={state.selectedId} catalog={artifacts} dark={dark} onOpen={openArtifact} />
        </Layout.Sider>
      ) : (
        <Drawer title="Artifacts" placement="right" size={sidebarWidth} open={artifactsOpen}
          onClose={() => setArtifactsOpen(false)} className="artifacts-drawer" styles={{ body: { padding: 0 } }}>
          <ArtifactPanel key={state.selectedId} catalog={artifacts} dark={dark} onOpen={openArtifact} />
        </Drawer>
      )}

      <ArtifactViewer artifactRef={focused?.chatId === state.selectedId ? focused?.ref : undefined}
        load={artifacts.load} dark={dark} onClose={() => setFocused(undefined)} />

      <Modal
        title="Rename chat"
        open={!!renaming}
        onCancel={() => setRenaming(null)}
        okText="Save"
        confirmLoading={mutating}
        okButtonProps={{ disabled: !title.trim() }}
        onOk={() => {
          void mutate(async () => {
            if (renaming) await state.renameChat(renaming.id, title)
            setRenaming(null)
          })
        }}
      >
        <Input
          aria-label="Chat title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={120}
        />
      </Modal>
    </Layout>
  )
}
