# Architecture Decision Records

Each ADR records one decision for galaxie: the context, the decision, the alternatives, the consequences and how the decision will be verified. The project brief ([`../galaxie-project-brief.md`](../galaxie-project-brief.md)) summarizes the decisions; the ADRs hold the reasoning.

## Statuses

- **Proposed:** the working default. A spike or milestone must confirm or revise it.
- **Accepted:** decided. Changing it needs a new ADR that supersedes it.
- **Superseded by ADR-NNNN:** replaced; kept for history.
- **Rejected:** considered and not adopted; kept so the question is not reopened without new evidence.

## Rules

- Until M1 starts, any ADR may be revised in place. Each revision adds a dated entry to a **Revisions** line in the header.
- After M1 starts, an Accepted ADR's decision changes only through a new ADR that marks the old one Superseded. New evidence may still be appended to its Verification section.
- A Proposed ADR may be edited as evidence arrives. Record the evidence in its Verification section.
- Every ADR names the test, spike or metric that verifies it.
- File names are `NNNN-short-kebab-title.md`. ADRs are written in English.

## Index

| ADR | Title | Status |
| --- | --- | --- |
| [0001](0001-langgraph-adapter-not-engine.md) | Run LangGraph.js through an adapter; no new engine | Accepted |
| [0002](0002-trusted-first-execution.md) | Trusted-first execution in v0.1 | Accepted |
| [0003](0003-executor-execution-context.md) | Executor on the main thread in the MVP | Proposed |
| [0004](0004-interrupt-as-pending-interaction-source.md) | Checkpoint interrupt is the source of truth for pending interactions | Proposed |
| [0005](0005-indexeddb-checkpoint-saver.md) | IndexedDB checkpoint saver for LangGraph.js | Proposed |
| [0006](0006-model-providers-and-routing.md) | Model providers, destination classes and per-role routing | Accepted |
| [0007](0007-typed-ui-registry-for-mvp.md) | Typed UI registry with headless reference components | Proposed |
| [0008](0008-code-first-agent-definition.md) | Code-first agent definition, generated manifest | Proposed |
| [0009](0009-multi-tab-ownership.md) | Multi-tab ownership with Web Locks and a fencing epoch | Proposed |
| [0010](0010-mvp-scope-cuts.md) | MVP scope cuts | Proposed |
| [0011](0011-mcp-via-controlled-servers.md) | MCP and remote tools through servers the project controls | Accepted |
| [0012](0012-security-baseline.md) | Mandatory security baseline | Accepted |
| [0013](0013-typescript-first-implementation.md) | TypeScript-first implementation language | Accepted |
| [0014](0014-data-labels-and-argument-shapes.md) | Run-level data labels and argument shapes | Proposed |
| [0015](0015-licensing-agpl-with-commercial-license.md) | License: AGPL-3.0 with a commercial license | Superseded by ADR-0024 |
| [0016](0016-parity-demonstrations-and-otel-traces.md) | Parity is the verdict, metrics are demonstrations, traces are OpenTelemetry spans | Accepted |
| [0017](0017-framework-neutral-contracts.md) | Framework-neutral contracts, with an adapter per framework | Accepted |
| [0018](0018-python-agents-through-pyodide.md) | Python agents through Pyodide in a worker, with policy kept in JavaScript | Proposed |
| [0019](0019-in-browser-retrieval.md) | Browser-built retrieval in a maintained example | Proposed |
| [0020](0020-google-adk-through-an-adapter.md) | Google ADK (JavaScript) through an executor adapter that owns the Runner | Accepted |
| [0021](0021-in-browser-onnx-chat-provider.md) | In-browser ONNX chat models through a Transformers.js provider with a Worker-side runtime seam | Proposed |
| [0022](0022-google-adk-python-through-the-pyodide-adapter.md) | Google ADK (Python) through the Pyodide adapter, with an explicit wheel list | Proposed |
| [0023](0023-google-adk-go-through-a-wasm-worker.md) | Google ADK (Go) through a WebAssembly Worker, with policy kept in JavaScript | Proposed |
| [0024](0024-apache-2-0-license-and-dco.md) | License: Apache-2.0, with the Developer Certificate of Origin | Accepted |
| [0025](0025-adk-recipes-demo.md) | ADK recipe demonstrations through a separate browser host | Proposed |
| [0026](0026-adapter-kit-package.md) | Shared adapter helpers in a non-adapter package | Accepted |
| [0027](0027-a2ui-surfaces.md) | A2UI surfaces with host-owned catalogs and policy | Accepted |
| [0028](0028-decision-model-role.md) | Decision model roles through the model router | Accepted |
| [0029](0029-reconcile-hook-for-unknown-outcome-writes.md) | Optional reconcile hook for unknown-outcome writes | Proposed |
| [0030](0030-several-engine-pauses-published-one-at-a-time.md) | Several engine pauses published one at a time | Accepted |
| [0031](0031-declarative-host-configuration.md) | Declarative host configuration for agent wiring | Proposed |
| [0032](0032-development-text-on-agent-root-spans.md) | Development text on agent root spans | Proposed |
| [0033](0033-brokered-node-and-model-spans.md) | Node and model spans at brokered executor boundaries | Proposed |
| [0034](0034-surfaces-in-multi-pause-sets-and-later-ordinals.md) | Surface records in multi-pause sets and at later ordinals | Proposed |

## Template

```markdown
# ADR-NNNN: Title

- **Status:** Proposed | Accepted | Superseded by ADR-NNNN | Rejected
- **Date:** YYYY-MM-DD
- **Related:** brief §x.y, ADR-NNNN

## Context

## Decision

## Alternatives considered

## Consequences

## Verification
```
