import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  chatModelReady,
  chatStorageKey,
  historyTurnsForAsk,
  loadChatHistory,
  saveChatHistory,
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
    assert.equal(chatStorageKey(null), "knox.chat.v1.global");
    assert.equal(chatStorageKey("D:/Projects/Knox"), "knox.chat.v1.D:/Projects/Knox");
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
});
