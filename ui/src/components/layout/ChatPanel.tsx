import React, { useEffect, useMemo, useRef, useState } from "react";
import { MessageSquare, Send, Settings, X } from "lucide-react";
import { useKnoxStore } from "@/store/useKnoxStore";
import { KnoxAPI } from "@/services/api";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Input } from "@/components/ui/Input";
import { cn } from "@/lib/cn";
import {
  chatModelReady,
  citationsFromAsk,
  historyTurnsForAsk,
  loadChatHistory,
  saveChatHistory,
  type ChatMessage,
} from "@/lib/chatHistory";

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

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const skipNextSave = useRef(true);
  const ready = chatModelReady(config);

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
    setMessages(loadChatHistory(activeProjectScope));
    setError(null);
  }, [chatOpen, activeProjectScope]);

  useEffect(() => {
    if (!chatOpen) return;
    if (skipNextSave.current) {
      skipNextSave.current = false;
      return;
    }
    saveChatHistory(activeProjectScope, messages);
  }, [chatOpen, activeProjectScope, messages]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, busy]);

  if (!chatOpen) return null;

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
    setMessages(next);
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
      setMessages([
        ...next,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: res.answer,
          citations: citationsFromAsk(res.citations),
          grounded: Boolean(res.grounded),
        },
      ]);
    } catch (err) {
      setMessages(messages);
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
      <div className="h-11 border-b border-border px-3 flex items-center justify-between shrink-0 gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquare className="size-4 text-primary shrink-0" aria-hidden />
          <span className="text-xs font-semibold text-foreground truncate">Knox Chat</span>
        </div>
        <button
          type="button"
          onClick={() => setChatOpen(false)}
          className="size-7 flex items-center justify-center rounded-sm text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          aria-label="Close chat"
        >
          <X className="size-3.5" />
        </button>
      </div>

      {!ready ? (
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
                Ask about recorded decisions. Answers stay grounded in Knox citations.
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
                <div className="text-2xs font-mono uppercase tracking-wide text-muted-foreground mb-1">
                  {msg.role}
                </div>
                <div className="whitespace-pre-wrap">{msg.content}</div>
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
