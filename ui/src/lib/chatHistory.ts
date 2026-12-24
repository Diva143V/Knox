import type {
  AskCitationDto,
  AskTurn,
  HopEdge,
  KnoxConfig,
  ReasoningStepDto,
} from "@/types/knox";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: AskCitationDto[];
  grounded: boolean;
  model?: string;
  reasoningTrace?: ReasoningStepDto[];
  graphEdges?: HopEdge[];
  hopsExecuted?: number;
  strategy?: string;
  stoppedReason?: string;
  thinking?: string;
  attachmentNames?: string[];
}

export interface ChatSession {
  id: string;
  title: string;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface ChatArchive {
  activeId: string;
  sessions: ChatSession[];
}

const LEGACY_PREFIX = "knox.chat.v1.";
const STORAGE_PREFIX = "knox.chat.v2.";
const MAX_SESSIONS = 30;

type WritableStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): WritableStorage | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

function scopeId(projectScope: string | null | undefined): string {
  return (projectScope ?? "").trim() || "global";
}

export function chatStorageKey(projectScope: string | null | undefined): string {
  return `${STORAGE_PREFIX}${scopeId(projectScope)}`;
}

export function legacyChatStorageKey(projectScope: string | null | undefined): string {
  return `${LEGACY_PREFIX}${scopeId(projectScope)}`;
}

export function chatModelReady(config: KnoxConfig | null | undefined): boolean {
  if (!config) return false;
  const profile = (config.model_profile || "off").trim().toLowerCase();
  if (profile === "off") return false;
  if (profile === "cloud") {
    return Boolean(config.model_api_key_masked && config.model_api_key_masked.trim());
  }
  return profile === "local" || profile === "mock";
}

export function createChatSession(now = Date.now()): ChatSession {
  return {
    id: `chat-${now}-${Math.random().toString(36).slice(2, 8)}`,
    title: "New chat",
    updatedAt: now,
    messages: [],
  };
}

export function sessionTitle(messages: ChatMessage[]): string {
  const firstUser = messages.find((m) => m.role === "user" && m.content.trim());
  if (!firstUser) return "New chat";
  const text = firstUser.content.trim().replace(/\s+/g, " ");
  return text.length > 48 ? `${text.slice(0, 45)}...` : text;
}

export function emptyChatArchive(now = Date.now()): ChatArchive {
  const session = createChatSession(now);
  return { activeId: session.id, sessions: [session] };
}

export function activeChatSession(archive: ChatArchive): ChatSession {
  return archive.sessions.find((session) => session.id === archive.activeId) ?? archive.sessions[0]!;
}

export function loadChatHistory(
  projectScope: string | null | undefined,
  storage: WritableStorage | null = defaultStorage()
): ChatMessage[] {
  return activeChatSession(loadChatArchive(projectScope, storage)).messages;
}

export function saveChatHistory(
  projectScope: string | null | undefined,
  messages: ChatMessage[],
  storage: WritableStorage | null = defaultStorage()
): void {
  const archive = loadChatArchive(projectScope, storage);
  saveChatArchive(projectScope, updateActiveSession(archive, messages), storage);
}

export function loadChatArchive(
  projectScope: string | null | undefined,
  storage: WritableStorage | null = defaultStorage()
): ChatArchive {
  if (!storage) return emptyChatArchive();
  try {
    const raw = storage.getItem(chatStorageKey(projectScope));
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      const archive = normalizeArchive(parsed);
      if (archive) return archive;
    }
    const legacy = storage.getItem(legacyChatStorageKey(projectScope));
    if (legacy) {
      const parsed = JSON.parse(legacy) as unknown;
      if (Array.isArray(parsed)) {
        const messages = parsed.filter(isChatMessage);
        if (messages.length > 0) {
          const session = createChatSession();
          session.messages = messages;
          session.title = sessionTitle(messages);
          const archive = { activeId: session.id, sessions: [session] };
          try {
            storage.setItem(chatStorageKey(projectScope), JSON.stringify(archive));
          } catch (writeErr) {
            console.warn("Failed to persist migrated chat history:", writeErr);
          }
          return archive;
        }
      }
    }
  } catch {
    return emptyChatArchive();
  }
  return emptyChatArchive();
}

export function saveChatArchive(
  projectScope: string | null | undefined,
  archive: ChatArchive,
  storage: Pick<Storage, "setItem"> | null = defaultStorage()
): void {
  if (!storage) return;
  storage.setItem(chatStorageKey(projectScope), JSON.stringify(normalizeArchive(archive) ?? emptyChatArchive()));
}

export function updateActiveSession(
  archive: ChatArchive,
  messages: ChatMessage[],
  now = Date.now()
): ChatArchive {
  const sessions = archive.sessions.map((session) =>
    session.id === archive.activeId
      ? {
          ...session,
          messages,
          title: sessionTitle(messages),
          updatedAt: now,
        }
      : session
  );
  return pruneArchive({ ...archive, sessions });
}

export function startNewChat(archive: ChatArchive, now = Date.now()): ChatArchive {
  const current = activeChatSession(archive);
  if (current.messages.length === 0) {
    return archive;
  }
  const session = createChatSession(now);
  return pruneArchive({
    activeId: session.id,
    sessions: [session, ...archive.sessions],
  });
}

export function selectChatSession(archive: ChatArchive, sessionId: string): ChatArchive {
  if (!archive.sessions.some((session) => session.id === sessionId)) {
    return archive;
  }
  return { ...archive, activeId: sessionId };
}

export function cycleChatSession(archive: ChatArchive, direction: -1 | 1): ChatArchive {
  const ordered = orderedSessions(archive);
  if (ordered.length < 2) return archive;
  const index = ordered.findIndex((session) => session.id === archive.activeId);
  const next = ordered[(index + direction + ordered.length) % ordered.length];
  return next ? { ...archive, activeId: next.id } : archive;
}

export function orderedSessions(archive: ChatArchive): ChatSession[] {
  return [...archive.sessions].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function historyTurnsForAsk(messages: ChatMessage[]): AskTurn[] {
  return messages
    .filter((m) => m.content.trim().length > 0)
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content }));
}

export function citationsFromAsk(citations: AskCitationDto[] | undefined): AskCitationDto[] {
  return (citations ?? []).map((c) => ({
    action_id: c.action_id,
    summary: c.summary,
    file: c.file ?? null,
  }));
}

function pruneArchive(archive: ChatArchive): ChatArchive {
  const ordered = orderedSessions(archive);
  const kept = ordered.slice(0, MAX_SESSIONS);
  const activeId = kept.some((session) => session.id === archive.activeId)
    ? archive.activeId
    : kept[0]?.id ?? archive.activeId;
  return { activeId, sessions: kept };
}

function normalizeArchive(value: unknown): ChatArchive | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<ChatArchive>;
  if (!Array.isArray(raw.sessions) || typeof raw.activeId !== "string") return null;
  const sessions = raw.sessions.filter(isChatSession);
  if (sessions.length === 0) return null;
  const activeId = sessions.some((session) => session.id === raw.activeId)
    ? raw.activeId
    : sessions[0]!.id;
  return pruneArchive({ activeId, sessions });
}

function isChatSession(value: unknown): value is ChatSession {
  if (!value || typeof value !== "object") return false;
  const session = value as Partial<ChatSession>;
  return (
    typeof session.id === "string" &&
    typeof session.title === "string" &&
    typeof session.updatedAt === "number" &&
    Array.isArray(session.messages) &&
    session.messages.every(isChatMessage)
  );
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as Partial<ChatMessage>;
  return (
    typeof msg.id === "string" &&
    (msg.role === "user" || msg.role === "assistant") &&
    typeof msg.content === "string" &&
    Array.isArray(msg.citations) &&
    typeof msg.grounded === "boolean" &&
    (msg.model === undefined || typeof msg.model === "string") &&
    (msg.reasoningTrace === undefined || Array.isArray(msg.reasoningTrace)) &&
    (msg.graphEdges === undefined || Array.isArray(msg.graphEdges)) &&
    (msg.hopsExecuted === undefined || typeof msg.hopsExecuted === "number") &&
    (msg.strategy === undefined || typeof msg.strategy === "string") &&
    (msg.stoppedReason === undefined || typeof msg.stoppedReason === "string") &&
    (msg.thinking === undefined || typeof msg.thinking === "string") &&
    (msg.attachmentNames === undefined || Array.isArray(msg.attachmentNames))
  );
}
