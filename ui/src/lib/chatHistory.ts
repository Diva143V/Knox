import type { AskCitationDto, AskTurn, KnoxConfig } from "@/types/knox";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: AskCitationDto[];
  grounded: boolean;
}

const STORAGE_PREFIX = "knox.chat.v1.";

export function chatStorageKey(projectScope: string | null | undefined): string {
  const scope = (projectScope ?? "").trim() || "global";
  return `${STORAGE_PREFIX}${scope}`;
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

export function loadChatHistory(
  projectScope: string | null | undefined,
  storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage
): ChatMessage[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(chatStorageKey(projectScope));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isChatMessage);
  } catch {
    return [];
  }
}

export function saveChatHistory(
  projectScope: string | null | undefined,
  messages: ChatMessage[],
  storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage
): void {
  if (!storage) return;
  storage.setItem(chatStorageKey(projectScope), JSON.stringify(messages));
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

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as Partial<ChatMessage>;
  return (
    typeof msg.id === "string" &&
    (msg.role === "user" || msg.role === "assistant") &&
    typeof msg.content === "string" &&
    Array.isArray(msg.citations) &&
    typeof msg.grounded === "boolean"
  );
}
