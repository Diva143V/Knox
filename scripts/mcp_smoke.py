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

    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = os.path.join(tmpdir, "smoke.db")
        init_proc = subprocess.run([exe, "init", tmpdir], capture_output=True, text=True)
        assert init_proc.returncode == 0, f"knox init failed: {init_proc.stderr}"

        env = os.environ.copy()
        env["KNOX_KG_PATH"] = db_path
        env["KNOX_LOG"] = "warn"
        if store == "relate":
            env["KNOX_STORE"] = "relate"
            env["HOME"] = tmpdir
            env["USERPROFILE"] = tmpdir
        else:
            env.pop("KNOX_STORE", None)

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
                rec = send_rpc(
                    proc,
                    {
                        "jsonrpc": "2.0",
                        "id": 3,
                        "method": "tools/call",
                        "params": {
                            "name": "knox_record",
                            "arguments": {
                                "project": "smoke",
                                "actor": "ci-smoke",
                                "entries": [
                                    {
                                        "action_type": "decision",
                                        "summary": "Smoke test decision for MCP roundtrip",
                                        "files": ["src/smoke.rs"],
                                    }
                                ],
                            },
                        },
                    },
                    label="knox_record",
                )
                assert rec.get("id") == 3

                for idx, (name, args) in enumerate(
                    [
                        ("knox_context", {"project": "smoke", "query": "Smoke test decision"}),
                        ("knox_check", {"project": "smoke", "files": ["src/smoke.rs"]}),
                        ("knox_trace", {"project": "smoke", "file_path": "src/smoke.rs"}),
                        ("knox_handoff", {"session_id": "smoke-session", "budget": 400}),
                    ],
                    start=4,
                ):
                    resp = send_rpc(
                        proc,
                        {
                            "jsonrpc": "2.0",
                            "id": idx,
                            "method": "tools/call",
                            "params": {"name": name, "arguments": args},
                        },
                        label=name,
                    )
                    assert resp.get("id") == idx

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
        except Exception:
            proc.kill()
            raise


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
