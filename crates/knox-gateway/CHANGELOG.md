# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.1.1](https://github.com/Diva143V/Knox/releases/tag/knox-gateway-v2.1.1) - 2026-12-24

### Added

- advance RelateDB migration, storage parity, and UI refresh
- *(vnext)* complete local code for OIDC discovery, MCP matrix, signing guards, and live-bench mock
- *(gateway)* add live HTTPS JwksCache with TTL refresh and cooldown
- *(gateway,ui)* wire KNOX_ORG_PROFILES, teammate knox_check sync, and People /admin UI
- *(vnext)* fix audit blockers, track ADRs/RFCs, add RS256 JWKS verifier, and wire overlay/record contracts
- *(gateway)* add multi-user auth, admin API, and HTTP transport; split relate adapters; add people and explain commands; expand live trace UI
- *(vnext)* integrate relate 1.7.0, broker store, HS256/RFC9728 gateway, live code layer, and review fixes
- *(gateway)* add concurrent server binary, persistent SyncStore, and TokenVerifier seam (P2)
- *(vnext)* add KnoxStore seam, broker, Graphify bridge, gateway crate, and dual-layer UI

### Fixed

- *(gateway,update)* harden transcript ingest and scope imports
- *(mcp)* restore knox_update transcript ingest on RelateDB and gateway
- *(desktop)* make Windows in-app updates fail closed and ship as 2.1.1
