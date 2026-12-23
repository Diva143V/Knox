import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  chatModelReady,
  chatStorageKey,
  cycleChatSession,
  historyTurnsForAsk,
  legacyChatStorageKey,
  loadChatArchive,
  loadChatHistory,
  saveChatArchive,
  saveChatHistory,
  selectChatSession,
  startNewChat,
  updateActiveSession,
  type ChatMessage,
} from "../lib/chatHistory.ts";
import type { KnoxConfig } from "../types/knox.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key: string, value: string) {
      data[key] = value;
    },
    data,
  };
}

const baseConfig: KnoxConfig = {
  kg_path: "~/.knox/knox.db",
  session_timeout_seconds: 1800,
  global_mode: true,
  model_profile: "off",
  model_api_key_masked: null,
  embedding_model: null,
  chat_model: null,
  allow_cloud_egress: false,
  stray_db_prompted: false,
};

describe("Knox chat panel persistence and model readiness", () => {
  it("scopes stored transcripts by project and starts empty for new users", () => {
    const storage = memoryStorage();
    assert.equal(chatStorageKey(null), "knox.chat.v2.global");
    assert.equal(chatStorageKey("D:/Projects/Knox"), "knox.chat.v2.D:/Projects/Knox");
    assert.equal(legacyChatStorageKey("proj-a"), "knox.chat.v1.proj-a");
    assert.deepEqual(loadChatHistory("proj-a", storage), []);

    const messages: ChatMessage[] = [
      {
        id: "m1",
        role: "user",
        content: "What store holds the Code Layer?",
        citations: [],
        grounded: false,
      },
    ];
    saveChatHistory("proj-a", messages, storage);
    assert.deepEqual(loadChatHistory("proj-a", storage), messages);
    assert.deepEqual(loadChatHistory("proj-b", storage), []);
  });

  it("migrates a v1 transcript into a named session", () => {
    const messages: ChatMessage[] = [
      {
        id: "m1",
        role: "user",
        content: "Where is the Decision Layer stored?",
        citations: [],
        grounded: false,
      },
    ];
    const storage = memoryStorage({
      [legacyChatStorageKey("proj-a")]: JSON.stringify(messages),
    });
    const archive = loadChatArchive("proj-a", storage);
    assert.equal(archive.sessions.length, 1);
    assert.equal(archive.sessions[0]?.title, "Where is the Decision Layer stored?");
    assert.deepEqual(archive.sessions[0]?.messages, messages);
    assert.deepEqual(loadChatHistory("proj-a", storage), messages);
  });

  it("starts a new chat without losing the previous transcript", () => {
    const storage = memoryStorage();
    const messages: ChatMessage[] = [
      {
        id: "m1",
        role: "user",
        content: "First conversation",
        citations: [],
        grounded: false,
      },
    ];
    saveChatHistory("proj-a", messages, storage);
    const started = startNewChat(loadChatArchive("proj-a", storage), 2_000);
    saveChatArchive("proj-a", started, storage);

    const afterNew = loadChatArchive("proj-a", storage);
    assert.equal(afterNew.sessions.length, 2);
    assert.deepEqual(loadChatHistory("proj-a", storage), []);
    assert.equal(
      afterNew.sessions.find((session) => session.messages[0]?.content === "First conversation")
        ?.title,
      "First conversation"
    );

    const restored = selectChatSession(
      afterNew,
      afterNew.sessions.find((session) => session.messages.length > 0)!.id
    );
    saveChatArchive("proj-a", restored, storage);
    assert.deepEqual(loadChatHistory("proj-a", storage), messages);

    const cycled = cycleChatSession(restored, 1);
    assert.notEqual(cycled.activeId, restored.activeId);
    assert.deepEqual(
      cycled.sessions.find((session) => session.id === cycled.activeId)?.messages,
      []
    );
  });

  it("keeps the current empty chat instead of stacking unused sessions", () => {
    const archive = loadChatArchive("proj-a", memoryStorage());
    const again = startNewChat(archive);
    assert.equal(again.sessions.length, 1);
    assert.equal(again.activeId, archive.activeId);
  });

  it("treats missing cloud keys and the off profile as not chat-ready", () => {
    assert.equal(chatModelReady(null), false);
    assert.equal(chatModelReady(baseConfig), false);
    assert.equal(
      chatModelReady({ ...baseConfig, model_profile: "cloud", model_api_key_masked: null }),
      false
    );
    assert.equal(
      chatModelReady({
        ...baseConfig,
        model_profile: "cloud",
        model_api_key_masked: "••••1234",
      }),
      true
    );
    assert.equal(chatModelReady({ ...baseConfig, model_profile: "local" }), true);
  });

  it("sends only the latest twelve turns as ask history", () => {
    const messages: ChatMessage[] = Array.from({ length: 14 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `turn-${i}`,
      citations: [],
      grounded: false,
    }));
    const history = historyTurnsForAsk(messages);
    assert.equal(history.length, 12);
    assert.equal(history[0]?.content, "turn-2");
    assert.equal(history[11]?.content, "turn-13");
  });

  it("persists the assistant model name and still loads older messages without one", () => {
    const storage = memoryStorage();
    const withModel: ChatMessage[] = [
      {
        id: "a1",
        role: "assistant",
        content: "Knox memory for this question points to one recorded decision: Use RelateDB. [ref:act-1]",
        citations: [{ action_id: "act-1", summary: "Use RelateDB", file: null }],
        grounded: true,
        model: "extractive-fallback (models off)",
      },
    ];
    saveChatHistory("proj-a", withModel, storage);
    assert.equal(loadChatHistory("proj-a", storage)[0]?.model, "extractive-fallback (models off)");

    const legacyStorage = memoryStorage({
      [chatStorageKey("proj-b")]: JSON.stringify({
        activeId: "chat-legacy",
        sessions: [
          {
            id: "chat-legacy",
            title: "Older chat",
            updatedAt: 1,
            messages: [
              {
                id: "a-old",
                role: "assistant",
                content: "Older dump without a model field",
                citations: [],
                grounded: false,
              },
            ],
          },
        ],
      }),
    });
    const loaded = loadChatHistory("proj-b", legacyStorage);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]?.content, "Older dump without a model field");
    assert.equal(loaded[0]?.model, undefined);
  });

  it("renames the active session from the first user question", () => {
    const archive = loadChatArchive("proj-a", memoryStorage());
    const updated = updateActiveSession(archive, [
      {
        id: "m1",
        role: "user",
        content: "How does Code Layer scanning work in Knox desktop?",
        citations: [],
        grounded: false,
      },
    ]);
    assert.equal(
      updated.sessions[0]?.title,
      "How does Code Layer scanning work in Knox des..."
    );
  });
});
