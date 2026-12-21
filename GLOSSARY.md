# Knox Domain Glossary

Canonical domain terminology for Knox. Every term here defines a concept independent of storage engines, transports, or UI frameworks.

## Core Entities

**Profile**
An isolated memory space scoped to a single repository. A Profile prevents context bleed between unrelated codebases and defines its own privacy policy.

**Project**
The logical identity of a repository inside a Profile, including its canonical remote identifier and Egress policy.

**Session**
A bounded span of engineering work performed by a single actor (human or agent) within a Profile, starting at task pickup and ending at Handoff.

**Action**
An atomic, immutable engineering event recorded in a Profile's causal history (for example: an edit, a commit, a decision, a doubt, or a guardrail check). Every specialized event is a subtype of Action.

**Decision**
An Action that commits to an architectural or design choice, capturing the chosen path, its rationale, and the alternatives considered and rejected.

**Doubt**
An Action capturing an unresolved question, risk, or ambiguity that needs verification before it is closed or superseded.

**Guardrail**
A declarative constraint scoped to files, symbols, or patterns that proposed work is checked against before execution.

**Handoff**
The act of closing a Session and producing a compact, budgeted digest of settled Decisions, open Doubts, and changed files for the next Session.

## Code & Decision Layers

**Decision Layer**
The causal history of a Profile: Sessions, Actions, Decisions, Doubts, and Guardrails. Explains *why* the codebase is the way it is.

**Code Layer**
The structural representation of a repository derived from deterministic static analysis: files, symbols, subsystems, call paths, and imports. Explains *what* exists in the codebase.

**Bridge Edge**
A relationship connecting a node in the Decision Layer to a node in the Code Layer (for example, a Decision governing a specific symbol).

**Provenance**
The origin classification attached to a fact or relationship: `EXTRACTED` when observed directly from deterministic source analysis, or `INFERRED` when derived heuristically or by a model.

**Bi-Temporal Invalidation**
Closing a superseded or removed fact (including a Decision or a Code Symbol no longer present in static analysis) by recording its invalidation time (`closedAt`) and linking any replacing fact with a `SUPERSEDES` edge, rather than deleting or overwriting history.

**Code File**
A normalized repository-relative source file node in the Code Layer.

**Code Symbol**
A deterministic structural symbol (function, method, class, type, or module) in the Code Layer identified by its normalized file path and symbol name.

**Subsystem**
A cluster of densely connected Code Files and Code Symbols representing a logical area of the codebase.

**Insufficient Graph Evidence**
The explicit grounded fallback state when neither the Decision Layer nor the Code Layer contains supporting nodes to answer a query.

## Privacy, Identity & Economics

**Egress Gate**
The per-Project privacy setting that forbids outbound network communication (external model providers or remote sync) unless explicitly enabled.

**Shared Decision Export**
An opt-in, human-diffable export of team Decisions intended to be tracked in version control alongside source code.

**Schema Tax**
Prompt tokens consumed on every agent turn simply to advertise available tool definitions.

**Write Tax**
Input and output tokens consumed when an agent explicitly pushes a structured write inside an active conversation.

**Net Tokens Saved**
Tokens avoided by scoped graph retrieval minus Schema Tax, Write Tax, and returned retrieval payload. Can be negative on short, single-file tasks.
