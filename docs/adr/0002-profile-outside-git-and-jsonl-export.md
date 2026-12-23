# 0002. Store Live Profiles Outside Git with Opt-In JSONL Decision Export

**Status:** Accepted
**Date:** 2026-12-21

## Context

Each repository requires its own isolated RelateDB Parquet Directory Profile to bound in-memory graph size and prevent cross-repository context bleed. Teams also want a way to share settled Decisions inside git without running a central Knox server.

Committing binary Parquet and WAL segments directly into a repository working tree bloats git history and produces unmergeable binary conflicts whenever two developers commit in parallel.

## Decision

1. Store live RelateDB Parquet Directory Profiles outside the repository working tree at `~/.knox/profiles/<repo-id>/` by default.
2. Provide an opt-in, human-diffable export file at `.knox/shared-decisions.jsonl` inside the repository for teams that want git-tracked sharing of `:Action:Decision` records.

## Consequences

- **Positive:** Clean git history, zero binary merge conflicts, predictable per-repo RAM bounding, and optional zero-server team decision sharing.
- **Negative:** Fresh clones must rebuild their local Code Layer (`graphify update .` + `knox import graphify`) and import `.knox/shared-decisions.jsonl` on first setup.
