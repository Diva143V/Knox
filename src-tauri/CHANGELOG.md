# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.1.1](https://github.com/Diva143V/Knox/releases/tag/knox-desktop-v2.1.1) - 2026-12-24

### Added

- *(chat,graph)* add flow arrows, calm nodes, think toggle, media upload, and smart seed retrieval
- implement Knox core engine, Tauri IPC commands, and web UI components
- *(desktop)* add Tauri v2 Windows auto-updater and About tab UI
- *(vnext)* fix Windows scan/MCP paths and add Knox chat panel
- advance RelateDB migration, storage parity, and UI refresh
- *(gateway)* add multi-user auth, admin API, and HTTP transport; split relate adapters; add people and explain commands; expand live trace UI
- *(vnext)* integrate relate 1.7.0, broker store, HS256/RFC9728 gateway, live code layer, and review fixes
- *(ui)* add Scan Code Layer IPC action and Recent Observability Spans table (P3.2)
- *(vnext)* add native tree-sitter Code Layer, Graphify checkpoint, and P0 seam fixes
- *(vnext)* add KnoxStore seam, broker, Graphify bridge, gateway crate, and dual-layer UI
- *(backend)* add check_local_daemons and ask_knox commands
- *(ipc)* implement set_project_egress, ProjectDto egress queries, and masked secret resolution
- *(storage,desktop)* storage hygiene, stray DB consolidation IPC, and single-storage UI enforcement
- *(settings,models)* add model configuration panel and live connection IPC
- *(workspace,tauri)* connected workspace hero card and native file explorer launch
- *(cli)* Release v2.1.0 — CLI ask and check subcommands, tool count alignment, and migration release notes
- *(desktop-ui)* Tauri IPC command contracts and frontend service synchronization
- *(telemetry)* Workstream C — Diagnostics, query telemetry and health verification
- complete Phase 5 ingest + cutover (2.0.0)
- add KG search dropdown with direct zoom, editable nodes & relations, MCP update tool, and real-time sync
- *(desktop)* expose database maintenance and persistent config ipc commands
- *(cognitive)* implement user doubts lifecycle, micro-decisions, and continuous cognitive capture
- *(ingest)* generalize ingest into Universal Multi-Agent Ingestion Studio
- *(workspace)* make timeout and global mode badges interactive live controls
- *(mcp)* maximize MCP engine with 14 tools, relations, and token-compact digests
- multi-project KG hierarchy, action narrative inspector, official logo & desktop icons
- *(binary)* consolidate into single unified knox.exe hybrid binary with CLI and GUI support
- *(installer)* bump to v1.2.1, default NSIS setup wizard with uninstaller, and in-app onboarding wizard
- *(desktop)* implement Tauri v2 desktop shell crate and IPC command handlers

### Fixed

- *(desktop)* make Windows in-app updates fail closed and ship as 2.1.1
- close ticket 02/03 FAIL gaps and 06/07/08 partials
- resolve static code audit defects and rebrand to Decision Intelligence
- *(ipc)* eliminate lock-order inversion deadlock in storage and config commands
- *(tauri,ingest,doctor,ui)* offload tauri ipc to spawn_blocking, cap ingest size, add knox.md staleness check, and polish ui tokens
- close A1-A9 protocol and scope bugs
- *(cli)* rebind console handles, protect MCP stdio pipes, harden UI storage, and add knox.cmd launcher

### Other

- Merge remote-tracking branch 'origin/knox-v2'
- *(08)* split monolithic views, narrow WebView capabilities, sync IPC docs
- *(05)* move thoughts, query FTS, model probe, and hook status into knox commands
- *(04)* typed Tauri inputs and thinner IPC adapters
- *(03)* separate commands from MCP transport and typed tool IO
- *(01)* centralize MCP config ops in knox commands
- *(02)* contain raw SQL and action hydration in src/storage
- Fix loose ends from A1/A8 audit pass
- Fix A1/A8 test and type errors
- Complete operational schema migration workflow
- Implement defect-report reliability fixes across core, MCP, and UI
- apply cargo fmt across workspace
- Merge branch 'pr-3' into main: incorporate collapsible toolbars, UI test suite, and theme sync
- format codebase with cargo fmt
