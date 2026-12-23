# RFC-XXXX: <Short Descriptive Title>

- **Status:** Draft | Review | Accepted | Superseded
- **Author:** <name>
- **Date:** YYYY-MM-DD
- **Related ADR:** `docs/adr/NNNN-*.md` (if applicable)
- **Glossary Terms:** Link exact canonical terms from [GLOSSARY.md](../../GLOSSARY.md)

## 1. Summary

One paragraph explaining what is changing and why.

## 2. Reasoning & Constraints

- What problem does this solve?
- What alternatives were rejected?
- What non-negotiable guardrails apply (`projects.egress`, single-writer broker, `<= 8` MCP tools, net-token neutrality)?

## 3. Seam & Interface Design

- What module(s) and interface(s) change?
- Does this add a seam? If so, name the **two or more real adapters** that vary across it.
- Exact inputs, outputs, invariants, and error modes (avoid copying transient file paths).

## 4. Verification & Exit Gate

- How will external behavior be tested at the highest seam?
- What benchmark or CI gate proves completion?

## 5. Rollback Plan

How do users safely revert if this change misbehaves?
