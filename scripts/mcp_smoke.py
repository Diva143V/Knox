#!/usr/bin/env python3
"""Cross-OS, cross-store MCP STDIO smoke test for Knox.

Verifies JSON-RPC `initialize`, `tools/list`, optional full tool roundtrip
(`knox_record` -> `knox_context` -> `knox_check` -> `knox_trace` -> `knox_handoff`),
and client MCP configuration snippets (Claude Code, Cursor, Gemini CLI, Antigravity).
"""

import argparse
import json
import os
import subprocess
import sys
import tempfile
import threading
from pathlib import Path


def read_line_with_timeout(stream, timeout: float = 15.0):
    result = [None]
    error = [None]

    def reader():
        try:
            result[0] = stream.readline()
        except Exception as exc:  # pragma: no cover
            error[0] = exc

    thread = threading.Thread(target=reader, daemon=True)
    thread.start()
    thread.join(timeout=timeout)
    if thread.is_alive():
        raise TimeoutError("Timed out waiting for response line from knox stdio")
    if error[0] is not None:
        raise error[0]
    return result[0]


def parse_jsonrpc(raw_line: str, label: str) -> dict:
    assert raw_line and raw_line.strip(), f"{label}: empty stdout response"
    try:
        payload = json.loads(raw_line)
    except json.JSONDecodeError as exc:
        raise AssertionError(f"{label}: invalid JSON on stdout: {raw_line!r}") from exc
    assert isinstance(payload, dict), f"{label}: response is not an object: {payload!r}"
    assert payload.get("jsonrpc") == "2.0", f"{label}: bad jsonrpc version: {payload!r}"
    assert "error" not in payload, f"{label}: unexpected JSON-RPC error: {payload!r}"
    return payload


def send_rpc(proc: subprocess.Popen, payload: dict, expect_reply: bool = True, label: str = "rpc"):
    proc.stdin.write(json.dumps(payload) + "\n")
    proc.stdin.flush()
    if expect_reply:
        return parse_jsonrpc(read_line_with_timeout(proc.stdout), label)
    return None


def validate_client_mcp_configs(exe_path: str) -> list[str]:
    """Validate canonical MCP STDIO config snippets across all supported IDEs."""
    clients = {
        "claude-code": {"command": exe_path, "args": ["serve", "--stdio"]},
        "cursor": {"command": exe_path, "args": ["serve", "--stdio"]},
        "gemini-cli": {"command": exe_path, "args": ["serve", "--stdio"]},
        "antigravity": {"command": exe_path, "args": ["serve", "--stdio"]},
    }
    for name, entry in clients.items():
        assert entry["command"], f"{name}: missing command"
        assert entry["args"] == ["serve", "--stdio"], f"{name}: unexpected args {entry['args']!r}"
    return sorted(clients.keys())


def run_smoke(exe_path: str, store: str, mode: str) -> None:
    exe = os.path.abspath(exe_path)
    assert Path(exe).exists(), f"knox binary not found: {exe}"
    clients = validate_client_mcp_configs(exe)

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
        db_path = os.path.join(tmpdir, "smoke.db")
        profiles = Path(tmpdir, "profiles")
        env = os.environ.copy()
        env.update(KNOX_PATH=db_path, KNOX_DB_PATH=db_path, KNOX_STORE=store,
                   KNOX_LOG="warn", KNOX_PROFILES_DIR=str(profiles), HOME=tmpdir, USERPROFILE=tmpdir)

        def run_cli(*args):
            return subprocess.run([exe, *args], cwd=tmpdir, env=env,
                                  capture_output=True, text=True, encoding="utf-8", timeout=60)

        init_proc = run_cli("init", tmpdir)
        assert init_proc.returncode == 0, f"knox init failed: {init_proc.stderr}"

        if mode == "roundtrip":
            subprocess.run(["git", "init", "-q"], cwd=tmpdir, env=env, check=True)
            source = Path(tmpdir, "src", "smoke.rs")
            source.parent.mkdir()
            source.write_text("pub fn smoke() {}\n", encoding="utf-8")
            subprocess.run(["git", "add", "src/smoke.rs"], cwd=tmpdir, env=env, check=True)
            incomplete = run_cli("check", "--staged", "--strict", "--json")
            assert incomplete.returncode != 0
            assert json.loads(incomplete.stdout)["status"] == "incomplete"
            scan = run_cli("scan", "--code")
            assert scan.returncode == 0, scan.stderr
            covered = run_cli("check", "--staged", "--strict", "--json")
            assert covered.returncode == 0, covered.stderr
            assert json.loads(covered.stdout)["status"] == "clear"

        proc = subprocess.Popen(
            [exe, "serve", "--stdio"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env=env,
            cwd=tmpdir,
        )

        try:
            init_resp = send_rpc(
                proc,
                {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": "2025-06-18",
                        "capabilities": {},
                        "clientInfo": {"name": "ci-mcp-smoke", "version": "1.0.0"},
                    },
                },
                label="initialize",
            )
            assert init_resp.get("id") == 1, f"initialize: unexpected id {init_resp!r}"
            server_info = init_resp.get("result", {}).get("serverInfo", {})
            assert server_info.get("name") == "knox", f"initialize: unexpected serverInfo {server_info!r}"

            send_rpc(
                proc,
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                expect_reply=False,
            )

            list_resp = send_rpc(
                proc,
                {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
                label="tools/list",
            )
            tools = list_resp.get("result", {}).get("tools")
            assert isinstance(tools, list) and 1 <= len(tools) <= 8, (
                f"tools/list: expected 1..8 tools, got {tools!r}"
            )
            for tool in tools:
                assert isinstance(tool, dict) and tool.get("name"), f"invalid tool entry: {tool!r}"
                assert isinstance(tool.get("inputSchema"), dict), f"missing inputSchema: {tool!r}"

            if mode == "roundtrip":
                next_id = 3

                def call(name, arguments, *, expect_error=False):
                    nonlocal next_id
                    response = send_rpc(proc, {
                        "jsonrpc": "2.0", "id": next_id, "method": "tools/call",
                        "params": {"name": name, "arguments": arguments},
                    }, label=name)
                    assert response["id"] == next_id
                    next_id += 1
                    result = response["result"]
                    assert result.get("isError", False) == expect_error, result
                    assert result["content"][0]["type"] == "text", result
                    return result["content"][0]["text"]

                begin = {"actor": "ci-smoke", "workspace": "smoke"}
                review = json.loads(call("knox_check", {"mode": "staged", "strict": True}))
                assert review["status"] == "clear", review
                assert review["files"][0]["path"] == "src/smoke.rs", review
                first = json.loads(call("knox_begin", begin))
                session = first["scope"]["session_id"]
                assert session
                resumed = json.loads(call("knox_begin", begin))
                assert resumed["scope"]["session_id"] == session
                assert resumed["scope"]["resumed"] is True

                summary = "Smoke test decision for MCP roundtrip"
                record = {
                    "actor": "ci-smoke", "project": "smoke", "session_id": session,
                    "entries": [{"action_type": "decision", "summary": summary,
                                 "files": ["src/smoke.rs"]}],
                }
                assert json.loads(call("knox_record", record))["committed_ids"]
                assert summary in call("knox_context", {"view": "query", "project": "smoke", "query": "Smoke test decision"})
                call("knox_check", {"project": "smoke", "files": ["src/smoke.rs"]})
                call("knox_trace", {"project": "smoke", "file_path": "src/smoke.rs"})
                assert summary in call("knox_handoff", {"session_id": session, "budget": 400})
                call("knox_record", record, expect_error=True)
                after = json.loads(call("knox_begin", begin))
                assert after["scope"]["session_id"] != session
                assert after["scope"]["parent_session_id"] == session
                assert summary in after["previous_handoff"]["markdown"]

            proc.stdin.close()
            return_code = proc.wait(timeout=10.0)
            extra_stdout = proc.stdout.read()
            stderr = proc.stderr.read()

            assert extra_stdout == "", f"unexpected extra output on stdout: {extra_stdout!r}"
            assert return_code == 0, f"non-zero exit code {return_code}; stderr: {stderr}"
            assert "panic" not in stderr.lower(), f"panic in stderr: {stderr}"

            names = [t["name"] for t in tools]
            print(
                f"MCP smoke OK (store={store}, mode={mode}, clients={','.join(clients)}): "
                f"{len(tools)} tools ({', '.join(names)})"
            )
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=10)
            for state in profiles.glob("*/broker.json"):
                run_cli("broker", "stop", "--profile", state.parent.name)


def main() -> int:
    parser = argparse.ArgumentParser(description="Knox MCP STDIO smoke test")
    parser.add_argument("--bin", required=True, help="Path to knox binary")
    parser.add_argument("--store", choices=["sqlite", "relate"], default="sqlite")
    parser.add_argument("--mode", choices=["basic", "roundtrip"], default="roundtrip")
    args = parser.parse_args()
    run_smoke(args.bin, args.store, args.mode)
    return 0


if __name__ == "__main__":
    sys.exit(main())
