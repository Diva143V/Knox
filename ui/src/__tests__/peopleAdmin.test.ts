import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildAdminRequest,
  normalizeGatewayUrl,
  parseAdminAuditResponse,
  parseAdminMembersResponse,
  parseAdminTokensResponse,
} from "../components/modals/settings/peopleAdmin.ts";

describe("peopleAdmin gateway helpers", () => {
  it("normalizes valid http/https gateway URLs and rejects invalid schemes", () => {
    assert.equal(normalizeGatewayUrl("https://knox.example.com///"), "https://knox.example.com");
    assert.equal(normalizeGatewayUrl("http://127.0.0.1:8787/"), "http://127.0.0.1:8787");
    assert.throws(() => normalizeGatewayUrl(""));
    assert.throws(() => normalizeGatewayUrl("ftp://knox.example.com"));
    assert.throws(() => normalizeGatewayUrl("not-a-url"));
  });

  it("builds authenticated admin request specs", () => {
    const getReq = buildAdminRequest("http://127.0.0.1:8787/", "tok-123", "admin/members");
    assert.equal(getReq.url, "http://127.0.0.1:8787/admin/members");
    assert.equal(getReq.method, "GET");
    assert.equal(getReq.headers.Authorization, "Bearer tok-123");
    assert.equal(getReq.body, undefined);

    const postReq = buildAdminRequest("https://gw.acme.dev", "tok-123", "/admin/members", {
      method: "POST",
      body: { subject: "alice", role: "admin" },
    });
    assert.equal(postReq.method, "POST");
    assert.equal(postReq.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(postReq.body ?? "{}"), { subject: "alice", role: "admin" });

    assert.throws(() => buildAdminRequest("http://127.0.0.1:8787", "   ", "/admin/members"));
  });

  it("parses members, tokens, and audit payloads defensively", () => {
    const members = parseAdminMembersResponse({
      members: [{ subject: "alice", display_name: "Alice", org: "acme", role: "admin", teams: [], active: true }, null],
    });
    assert.equal(members.length, 1);
    assert.equal(members[0].subject, "alice");

    const tokens = parseAdminTokensResponse({
      tokens: [{ id: "tok_1", label: "ci", subject: "alice", org: "acme", scopes: ["read"], teams: [], revoked: false }],
    });
    assert.equal(tokens.length, 1);
    assert.equal(tokens[0].id, "tok_1");

    const audit = parseAdminAuditResponse({
      audit: [{ actor: "alice", action: "member.upsert", target: "bob" }],
    });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, "member.upsert");

    assert.deepEqual(parseAdminMembersResponse(null), []);
    assert.deepEqual(parseAdminTokensResponse({}), []);
    assert.deepEqual(parseAdminAuditResponse("invalid"), []);
  });
});
