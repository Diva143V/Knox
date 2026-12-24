import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Brain,
  ChevronLeft,
  ChevronRight,
  FileText,
  History,
  Image as ImageIcon,
  MessageSquare,
  Paperclip,
  Plus,
  Send,
  Settings,
  Square,
  X,
} from "lucide-react";
import { useKnoxStore } from "@/store/useKnoxStore";
import { KnoxAPI } from "@/services/api";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Input } from "@/components/ui/Input";
import { HopTraceView } from "@/components/chat/HopTraceView";
import { cn } from "@/lib/cn";
import { renderGroundedAnswerText } from "@/lib/groundedAnswer";
import type { ChatAttachment, HopEdge, ReasoningStepDto } from "@/types/knox";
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
    pendingChatPrompt,
    clearPendingChatPrompt,
    config,
    activeProjectScope,
    actions,
    setSelectedAction,
    setActiveTab,
    openSettings,
    requestChatTrace,
  } = useKnoxStore();

  const [archive, setArchive] = useState<ChatArchive>(() => loadChatArchive(null));
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [liveHops, setLiveHops] = useState<ReasoningStepDto[]>([]);
  const [hopDepth, setHopDepth] = useState<string>("auto");
  const [enableThinking, setEnableThinking] = useState<boolean>(() => {
    try {
      return localStorage.getItem("knox.chat.think") === "1";
    } catch {
      return false;
    }
  });
  const [attachments, setAttachments] = useState<
    { attachment: ChatAttachment; previewUrl?: string; sizeLabel: string }[]
  >([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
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
    if (pendingChatPrompt) {
      setPrompt(pendingChatPrompt);
      clearPendingChatPrompt();
    }
  }, [chatOpen, activeProjectScope, pendingChatPrompt, clearPendingChatPrompt]);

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
  }, [messages, busy, liveHops, historyOpen]);

  useEffect(() => {
    if (!chatOpen || !busy) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void KnoxAPI.subscribeAskHops((step) => {
      if (disposed) return;
      setLiveHops((prev) => [...prev, step]);
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch((err) => {
        if (!disposed) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [chatOpen, busy]);

  if (!chatOpen) return null;

  const replaceActiveMessages = (nextMessages: ChatMessage[]) => {
    setArchive((current) => updateActiveSession(current, nextMessages));
  };

  const switchArchive = (updater: (current: ChatArchive) => ChatArchive) => {
    setHistoryOpen(false);
    setPrompt("");
    setError(null);
    setArchive(updater);
  };

  const handleNewChat = () => {
    if (busy) return;
    switchArchive((current) => startNewChat(current));
  };

  const handleSelectSession = (sessionId: string) => {
    if (busy) return;
    switchArchive((current) => selectChatSession(current, sessionId));
  };

  const handleCycle = (direction: -1 | 1) => {
    if (!canCycle) return;
    switchArchive((current) => cycleChatSession(current, direction));
  };

  const toggleThinking = () => {
    setEnableThinking((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("knox.chat.think", next ? "1" : "0");
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;

    const remaining = Math.max(0, 4 - attachments.length);
    if (remaining === 0) {
      setError("You can attach up to 4 files per message.");
      return;
    }

    const added: { attachment: ChatAttachment; previewUrl?: string; sizeLabel: string }[] = [];
    for (const file of files.slice(0, remaining)) {
      const sizeLabel =
        file.size >= 1024 ? `${Math.round(file.size / 1024)} KB` : `${file.size} B`;
      if (file.type.startsWith("image/")) {
        if (file.size > 5 * 1024 * 1024) {
          setError(`Image "${file.name}" exceeds the 5 MB limit.`);
          continue;
        }
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result ?? ""));
          reader.onerror = () => reject(reader.error ?? new Error("Failed to read image"));
          reader.readAsDataURL(file);
        });
        const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] ?? "" : dataUrl;
        added.push({
          attachment: {
            name: file.name,
            mime_type: file.type || "image/png",
            kind: "image",
            content: base64,
          },
          previewUrl: dataUrl,
          sizeLabel,
        });
      } else {
        if (file.size > 256 * 1024) {
          setError(`Document "${file.name}" exceeds the 256 KB text limit.`);
          continue;
        }
        const text = await file.text();
        added.push({
          attachment: {
            name: file.name,
            mime_type: file.type || "text/plain",
            kind: "text",
            content: text,
          },
          sizeLabel,
        });
      }
    }
    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added]);
    }
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const submit = async () => {
    const question = prompt.trim();
    if ((!question && attachments.length === 0) || busy || !ready) return;
    const sentAttachments = attachments.map((item) => item.attachment);
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: question || "(attached media)",
      citations: [],
      grounded: false,
      attachmentNames: sentAttachments.length > 0 ? sentAttachments.map((a) => a.name) : undefined,
    };
    const next = [...messages, userMsg];
    replaceActiveMessages(next);
    setBusy(true);
    setLiveHops([]);
    setError(null);
    try {
      const parsedMaxHops = hopDepth === "auto" ? null : Number(hopDepth);
      const res = await KnoxAPI.askKnox(
        question || "Analyze the attached files.",
        activeProjectScope ?? null,
        null,
        historyTurnsForAsk(messages),
        Number.isFinite(parsedMaxHops) ? parsedMaxHops : null,
        "auto",
        enableThinking,
        sentAttachments
      );
      setPrompt("");
      setAttachments([]);
      replaceActiveMessages([
        ...next,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: res.answer,
          citations: citationsFromAsk(res.citations),
          grounded: Boolean(res.grounded),
          model: res.model,
          reasoningTrace: res.reasoning_trace ?? [],
          graphEdges: res.graph_edges ?? [],
          hopsExecuted: res.hops_executed ?? 0,
          strategy: res.strategy,
          stoppedReason: res.stopped_reason,
          thinking: res.thinking ?? undefined,
        },
      ]);
    } catch (err) {
      replaceActiveMessages(messages);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setLiveHops([]);
    }
  };

  const handleStopReasoning = () => {
    void KnoxAPI.cancelAskKnox().catch((err) => {
      setError(err instanceof Error ? err.message : String(err));
    });
  };

  const handleShowTraceOnGraph = (
    steps: ReasoningStepDto[],
    edges: HopEdge[],
    autoPlay: boolean
  ) => {
    requestChatTrace(steps, edges, autoPlay);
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
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => handleCycle(-1)}
            disabled={!canCycle}
            className="size-7 rounded-sm"
            aria-label="Previous chat"
          >
            <ChevronLeft className="size-3.5" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => handleCycle(1)}
            disabled={!canCycle}
            className="size-7 rounded-sm"
            aria-label="Next chat"
          >
            <ChevronRight className="size-3.5" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setHistoryOpen((open) => !open)}
            className={cn("size-7 rounded-sm", historyOpen && "text-foreground bg-muted")}
            aria-label="Chat history"
            aria-pressed={historyOpen}
          >
            <History className="size-3.5" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={handleNewChat}
            disabled={busy}
            className="size-7 rounded-sm"
            aria-label="New chat"
          >
            <Plus className="size-3.5" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setChatOpen(false)}
            className="size-7 rounded-sm"
            aria-label="Close chat"
          >
            <X className="size-3.5" aria-hidden />
          </Button>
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
                {msg.role === "assistant" && msg.thinking && (
                  <details className="mb-2 rounded border border-border bg-card/60 px-2 py-1 text-3xs">
                    <summary className="cursor-pointer font-mono text-muted-foreground hover:text-foreground select-none flex items-center gap-1">
                      <Brain className="size-3 text-primary" aria-hidden />
                      Thinking
                    </summary>
                    <p className="mt-1 whitespace-pre-wrap font-mono text-muted-foreground leading-snug">
                      {msg.thinking}
                    </p>
                  </details>
                )}
                {msg.role === "user" && msg.attachmentNames && msg.attachmentNames.length > 0 && (
                  <div className="mb-1.5 flex flex-wrap gap-1">
                    {msg.attachmentNames.map((name) => (
                      <span
                        key={name}
                        className="inline-flex items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-3xs text-muted-foreground"
                      >
                        <Paperclip className="size-2.5" aria-hidden />
                        {name}
                      </span>
                    ))}
                  </div>
                )}
                <div className="whitespace-pre-wrap">
                  {msg.role === "assistant"
                    ? renderGroundedAnswerText(msg.content, (actionId) => {
                        void openCitation(actionId);
                      })
                    : msg.content}
                </div>
                {msg.role === "assistant" &&
                  msg.reasoningTrace &&
                  msg.reasoningTrace.length > 0 && (
                    <HopTraceView
                      steps={msg.reasoningTrace}
                      edges={msg.graphEdges ?? []}
                      hopsExecuted={msg.hopsExecuted}
                      strategy={msg.strategy}
                      stoppedReason={msg.stoppedReason}
                      onShowOnGraph={handleShowTraceOnGraph}
                      onNodeClick={(id) => void openCitation(id)}
                    />
                  )}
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
            {busy && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">Reasoning across graph…</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleStopReasoning}
                    className="h-6 px-2 text-3xs gap-1"
                    aria-label="Stop reasoning"
                  >
                    <Square className="size-2.5 fill-current" aria-hidden />
                    Stop
                  </Button>
                </div>
                {liveHops.length > 0 && (
                  <HopTraceView
                    steps={liveHops}
                    edges={liveHops.flatMap((h) => h.edges_added)}
                    live
                    onNodeClick={(id) => void openCitation(id)}
                  />
                )}
              </div>
            )}
            {error && (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            )}
            <div ref={endRef} />
          </div>
          <div className="border-t border-border">
            {attachments.length > 0 && (
              <div className="px-3 pt-2 flex flex-wrap gap-1.5">
                {attachments.map((item, idx) => (
                  <div
                    key={`${item.attachment.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded border border-border bg-card px-1.5 py-1 text-3xs font-mono max-w-[180px]"
                  >
                    {item.previewUrl ? (
                      <img
                        src={item.previewUrl}
                        alt={item.attachment.name}
                        className="size-5 rounded-sm object-cover shrink-0"
                      />
                    ) : item.attachment.kind === "image" ? (
                      <ImageIcon className="size-3.5 text-primary shrink-0" aria-hidden />
                    ) : (
                      <FileText className="size-3.5 text-muted-foreground shrink-0" aria-hidden />
                    )}
                    <span className="truncate">{item.attachment.name}</span>
                    <button
                      type="button"
                      onClick={() => removeAttachment(idx)}
                      className="text-muted-foreground hover:text-danger shrink-0"
                      aria-label={`Remove ${item.attachment.name}`}
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.txt,.md,.json,.csv,.log,.rs,.ts,.tsx,.js,.jsx,.py,.toml,.yaml,.yml"
              className="hidden"
              onChange={(e) => {
                void handleFilesSelected(e);
              }}
            />
            <div className="px-3 pt-2 flex items-center gap-1.5">
              <select
                value={hopDepth}
                onChange={(e) => setHopDepth(e.target.value)}
                aria-label="Hop depth"
                title="Reasoning hop limit (Auto lets the agent decide)"
                className="h-7 rounded-md border border-border bg-background px-1.5 text-3xs font-mono text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0"
              >
                <option value="auto">Auto hops</option>
                <option value="1">1 hop</option>
                <option value="2">2 hops</option>
                <option value="4">4 hops</option>
                <option value="6">6 hops</option>
                <option value="10">10 hops</option>
              </select>
              <button
                type="button"
                onClick={toggleThinking}
                aria-pressed={enableThinking}
                title={enableThinking ? "Thinking mode ON (click to disable)" : "Thinking mode OFF (click to enable)"}
                className={cn(
                  "h-7 px-2 rounded-md border text-3xs font-mono inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0",
                  enableThinking
                    ? "border-primary bg-primary/15 text-primary font-semibold"
                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                )}
              >
                <Brain className="size-3" aria-hidden />
                {enableThinking ? "Think: ON" : "Think: OFF"}
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy || attachments.length >= 4}
                aria-label="Attach image or document"
                title="Attach images or documents"
                className="h-7 px-2 rounded-md border border-border bg-background text-muted-foreground hover:text-foreground disabled:opacity-50 text-3xs font-mono inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Paperclip className="size-3" aria-hidden />
                Attach
              </button>
            </div>
            <form
              className="p-3 pt-2 flex items-center gap-1.5"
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
          </div>
        </>
      )}
    </aside>
  );
};
