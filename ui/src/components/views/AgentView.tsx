import React, { useState } from "react";

export interface GroundedMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: string[];
  grounded: boolean;
}

export interface AgentViewProps {
  egressEnabled: boolean;
  openDoubts?: { id: string; summary: string }[];
  onAsk?: (question: string, requireRemote: boolean) => Promise<{
    answer: string;
    citations: string[];
    grounded: boolean;
  }>;
  onSelectCitation?: (nodeId: string) => void;
}

export const INSUFFICIENT_EVIDENCE = "Insufficient graph evidence";

export const AgentView: React.FC<AgentViewProps> = ({
  egressEnabled,
  openDoubts = [],
  onAsk,
  onSelectCitation,
}) => {
  const [prompt, setPrompt] = useState("");
  const [useRemote, setUseRemote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<GroundedMessage[]>([]);

  const submit = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    if (useRemote && !egressEnabled) {
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-u`,
          role: "user",
          content: trimmed,
          citations: [],
          grounded: true,
        },
        {
          id: `${Date.now()}-a`,
          role: "assistant",
          content: "Egress Gate is disabled (projects.egress = 0); remote model calls are blocked.",
          citations: [],
          grounded: false,
        },
      ]);
      return;
    }

    setBusy(true);
    setMessages((prev) => [
      ...prev,
      { id: `${Date.now()}-u`, role: "user", content: trimmed, citations: [], grounded: true },
    ]);
    setPrompt("");
    try {
      const result = onAsk
        ? await onAsk(trimmed, useRemote)
        : { answer: INSUFFICIENT_EVIDENCE, citations: [], grounded: false };
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-a`,
          role: "assistant",
          content: result.citations.length > 0 ? result.answer : INSUFFICIENT_EVIDENCE,
          citations: result.citations,
          grounded: result.grounded && result.citations.length > 0,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-4 p-4 text-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
        <div>
          <h2 className="text-base font-semibold">Graph-Grounded Agent Copilot</h2>
          <p className="text-xs text-slate-400">
            Citations required from Code or Decision layer nodes.
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={useRemote}
            disabled={!egressEnabled}
            onChange={(e) => setUseRemote(e.target.checked)}
          />
          <span>Remote BYOK {!egressEnabled && "(egress=0 locked)"}</span>
        </label>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => submit("/architectural-audit")}
          className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs hover:bg-slate-700"
        >
          /architectural-audit
        </button>
        <button
          type="button"
          onClick={() => submit("/session-handover")}
          className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs hover:bg-slate-700"
        >
          /session-handover
        </button>
        {openDoubts.length > 0 && (
          <span className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-200">
            {openDoubts.length} open doubt(s)
          </span>
        )}
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/60 p-3">
        {messages.length === 0 && (
          <p className="text-xs text-slate-500">
            Ask a question grounded in your Knox Decision Layer and Graphify Code Layer.
          </p>
        )}
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`rounded-lg p-3 text-xs ${
              msg.role === "user"
                ? "ml-8 bg-cyan-900/40 border border-cyan-700/40"
                : msg.grounded
                  ? "mr-8 bg-slate-900 border border-slate-700"
                  : "mr-8 bg-amber-950/40 border border-amber-600/40 text-amber-100"
            }`}
          >
            <div className="whitespace-pre-wrap">{msg.content}</div>
            {msg.citations.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {msg.citations.map((cid) => (
                  <button
                    key={cid}
                    type="button"
                    onClick={() => onSelectCitation?.(cid)}
                    className="rounded bg-cyan-500/20 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200 hover:bg-cyan-500/30"
                  >
                    {cid}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(prompt);
        }}
        className="flex gap-2"
      >
        <input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Ask about decisions, callers, or guardrails..."
          className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-medium text-white hover:bg-cyan-500 disabled:opacity-50"
        >
          {busy ? "Thinking..." : "Ask"}
        </button>
      </form>
    </div>
  );
};
