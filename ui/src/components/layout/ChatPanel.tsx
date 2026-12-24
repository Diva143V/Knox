import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  History,
  MessageSquare,
  Plus,
  Send,
  Settings,
  X,
} from "lucide-react";
import { useKnoxStore } from "@/store/useKnoxStore";
import { KnoxAPI } from "@/services/api";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Input } from "@/components/ui/Input";
import { cn } from "@/lib/cn";
import { renderGroundedAnswerText } from "@/lib/groundedAnswer";
import {
  activeChatSession,
  chatModelReady,
  citationsFromAsk,
  cycleChatSession,
  historyTurnsForAsk,
  loadChatArchive,
  orderedSessions,
  saveChatArchive,
  selectChatSession,
  startNewChat,
  updateActiveSession,
  type ChatArchive,
  type ChatMessage,
} from "@/lib/chatHistory";

function formatSessionTime(updatedAt: number): string {
  return new Date(updatedAt).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const ChatPanel: React.FC = () => {
  const {
    chatOpen,
    setChatOpen,
    config,
    activeProjectScope,
    actions,
    setSelectedAction,
    setActiveTab,
    openSettings,
  } = useKnoxStore();

  const [archive, setArchive] = useState<ChatArchive>(() => loadChatArchive(null));
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const skipNextSave = useRef(true);
  const ready = chatModelReady(config);
  const activeSession = activeChatSession(archive);
  const messages = activeSession.messages;
  const sessions = useMemo(() => orderedSessions(archive), [archive]);
  const canCycle = sessions.length > 1 && !busy;

  const actionById = useMemo(() => {
    const map = new Map(actions.map((a) => [a.id, a]));
    return map;
  }, [actions]);

  useEffect(() => {
    if (!chatOpen) {
      skipNextSave.current = true;
      return;
    }
    skipNextSave.current = true;
    setArchive(loadChatArchive(activeProjectScope));
    setError(null);
    setHistoryOpen(false);
  }, [chatOpen, activeProjectScope]);

  useEffect(() => {
    if (!chatOpen) return;
    if (skipNextSave.current) {
      skipNextSave.current = false;
      return;
    }
    saveChatArchive(activeProjectScope, archive);
  }, [chatOpen, activeProjectScope, archive]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, busy, historyOpen]);

  if (!chatOpen) return null;

  const replaceActiveMessages = (nextMessages: ChatMessage[]) => {
    setArchive((current) => updateActiveSession(current, nextMessages));
  };

  const handleNewChat = () => {
    if (busy) return;
    setHistoryOpen(false);
    setPrompt("");
    setError(null);
    setArchive((current) => startNewChat(current));
  };

  const handleSelectSession = (sessionId: string) => {
    if (busy) return;
    setHistoryOpen(false);
    setPrompt("");
    setError(null);
    setArchive((current) => selectChatSession(current, sessionId));
  };

  const handleCycle = (direction: -1 | 1) => {
    if (!canCycle) return;
    setHistoryOpen(false);
    setPrompt("");
    setError(null);
    setArchive((current) => cycleChatSession(current, direction));
  };

  const submit = async () => {
    const question = prompt.trim();
    if (!question || busy || !ready) return;
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: question,
      citations: [],
      grounded: false,
    };
    const next = [...messages, userMsg];
    replaceActiveMessages(next);
    setBusy(true);
    setError(null);
    try {
      const res = await KnoxAPI.askKnox(
        question,
        activeProjectScope ?? null,
        null,
        historyTurnsForAsk(messages)
      );
      setPrompt("");
      replaceActiveMessages([
        ...next,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: res.answer,
          citations: citationsFromAsk(res.citations),
          grounded: Boolean(res.grounded),
          model: res.model,
        },
      ]);
    } catch (err) {
      replaceActiveMessages(messages);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const openCitation = async (actionId: string) => {
    let match = actionById.get(actionId) ?? null;
    if (!match) {
      try {
        match = await KnoxAPI.getAction(actionId);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    if (!match) {
      setError("That citation is no longer in the current graph.");
      return;
    }
    setChatOpen(false);
    setSelectedAction(match);
    setActiveTab("graph");
  };

  return (
    <aside
      className={cn(
        "shrink-0 border-l border-border bg-sidebar flex flex-col z-40 overflow-hidden",
        "w-[min(100vw-3.5rem,24rem)] xl:w-96 2xl:w-[420px]",
        "fixed right-0 top-9 bottom-0 xl:static xl:top-auto xl:bottom-auto xl:h-full"
      )}
      aria-label="Knox chat"
    >
      <div className="h-11 border-b border-border px-2 flex items-center justify-between shrink-0 gap-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <MessageSquare className="size-4 text-primary shrink-0" aria-hidden />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-foreground truncate">Knox Chat</div>
            <div className="text-3xs text-muted-foreground truncate">{activeSession.title}</div>
          </div>
        </div>
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => handleCycle(-1)}
            disabled={!canCycle}
            className="size-7 flex items-center justify-center rounded-sm text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            aria-label="Previous chat"
          >
            <ChevronLeft className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => handleCycle(1)}
            disabled={!canCycle}
            className="size-7 flex items-center justify-center rounded-sm text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            aria-label="Next chat"
          >
            <ChevronRight className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setHistoryOpen((open) => !open)}
            className={cn(
              "size-7 flex items-center justify-center rounded-sm text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
              historyOpen && "text-foreground bg-muted"
            )}
            aria-label="Chat history"
            aria-pressed={historyOpen}
          >
            <History className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={handleNewChat}
            disabled={busy}
            className="size-7 flex items-center justify-center rounded-sm text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            aria-label="New chat"
          >
            <Plus className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setChatOpen(false)}
            className="size-7 flex items-center justify-center rounded-sm text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            aria-label="Close chat"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>

      {historyOpen ? (
        <div className="flex-1 overflow-y-auto p-3 space-y-2" aria-label="Saved chats">
          <p className="text-2xs text-muted-foreground">
            Switch between saved chats for this project. Use the arrows to step through history.
          </p>
          {sessions.map((session) => {
            const isActive = session.id === archive.activeId;
            return (
              <button
                key={session.id}
                type="button"
                onClick={() => handleSelectSession(session.id)}
                disabled={busy}
                className={cn(
                  "w-full text-left rounded-md border px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                  isActive
                    ? "border-primary bg-card text-foreground"
                    : "border-border bg-background text-foreground hover:border-primary"
                )}
                aria-current={isActive ? "true" : undefined}
              >
                <div className="text-xs font-medium truncate">{session.title}</div>
                <div className="mt-1 flex items-center justify-between gap-2 text-3xs text-muted-foreground">
                  <span>
                    {session.messages.length} message{session.messages.length === 1 ? "" : "s"}
                  </span>
                  <span>{formatSessionTime(session.updatedAt)}</span>
                </div>
              </button>
            );
          })}
        </div>
      ) : !ready ? (
        <div className="flex-1 p-4 flex flex-col gap-3 justify-center">
          <p className="text-sm text-foreground">No chat model is configured.</p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Add a local or cloud model in Settings. Cloud chat uses the existing Settings API key.
          </p>
          <Button type="button" variant="primary" onClick={() => openSettings("model")}>
            <Settings className="size-3.5" aria-hidden />
            Open Settings → Model
          </Button>
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {messages.length === 0 && (
              <p className="text-xs text-muted-foreground">
                Ask about recorded decisions. Use New chat to start another conversation, or open
                history to return to an earlier one.
              </p>
            )}
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={cn(
                  "rounded-md border px-3 py-2 text-xs leading-relaxed",
                  msg.role === "user"
                    ? "border-border bg-card text-foreground"
                    : "border-border-subtle bg-background text-foreground"
                )}
              >
                <div className="text-2xs font-mono uppercase tracking-wide text-muted-foreground mb-1 flex items-center justify-between gap-2">
                  <span>{msg.role}</span>
                  {msg.role === "assistant" && msg.model ? (
                    <span className="normal-case tracking-normal truncate">{msg.model}</span>
                  ) : null}
                </div>
                <div className="whitespace-pre-wrap">
                  {msg.role === "assistant"
                    ? renderGroundedAnswerText(msg.content, (actionId) => {
                        void openCitation(actionId);
                      })
                    : msg.content}
                </div>
                {msg.citations.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {msg.citations.map((cit) => (
                      <button
                        key={cit.action_id}
                        type="button"
                        onClick={() => void openCitation(cit.action_id)}
                        className="w-full text-left rounded border border-border bg-card px-2 py-1 hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate">{cit.summary}</span>
                          <Badge variant="secondary" className="text-3xs">
                            {cit.action_id.slice(0, 8)}
                          </Badge>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {busy && <p className="text-xs text-muted-foreground">Thinking…</p>}
            {error && (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            )}
            <div ref={endRef} />
          </div>
          <form
            className="p-3 border-t border-border flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ask Knox…"
              aria-label="Ask Knox"
              className="flex-1 text-xs"
            />
            <Button type="submit" variant="primary" disabled={busy} loading={busy} aria-label="Send chat message">
              {!busy && <Send className="size-3.5" aria-hidden />}
            </Button>
          </form>
        </>
      )}
    </aside>
  );
};
