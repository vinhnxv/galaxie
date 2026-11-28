# ADR-0034: Surface records in multi-pause sets and at later ordinals

- **Status:** Proposed
- **Date:** 2026-11-28
- **Related:** ADR-0004, ADR-0012, ADR-0027, ADR-0030

## Context

[ADR-0027](0027-a2ui-surfaces.md#trusted-envelope-and-identity) gives the host control of the region and A2UI identity. Core exposes one pending interaction per run and owns the revision counter. The first accepted creation is revision 1, and each accepted batch advances it by one. Deletion and recreation retain the counter so delayed events cannot target new content under an old revision.

On live publication, [core](../../packages/core/src/agent-instance.ts) validates the catalog, region, URL policy and payload, then checks that the revision is the successor of the last one seen for that A2UI ID. On restore it registers strings from the pending materialized record and saved answers before URL validation. It seeds revision continuity from the pending surface, if any. An ordinary pending interaction therefore supplies no revision history for an earlier surface. The [core surface tests](../../packages/core/test/surfaces.test.ts) cover successive revisions, stale actions, the restored pin and registration.

[ADR-0030 Q3](0030-several-engine-pauses-published-one-at-a-time.md#decisions-on-the-open-questions-2026-11-14) keeps surfaces in a multi-pause set and at later ordinals refused. [Parallel spike C10](../../spikes/parallel-interrupts/README.md#core-proofs) records fixed `unsupported` with no surface publication. Parallel pauses also lack reliable proof that a no-state-write sibling finished (N5). The [LangGraph ordinal reader](../../packages/adapter-langgraph/src/ordinal.ts) admits an ordinal-zero surface on the supported ID-bearing path, and registers committed resume values before publishing pending state. Neither the ordinal nor the projected root component establishes revision continuity or gives a task ownership of a region.

## Alternatives considered

| Option | Revision continuity | Region ownership | Restore and data registration |
| --- | --- | --- | --- |
| Keep the current refusal | Put each successive surface revision in a separate node with a new interrupt identity. Live publication still requires exactly +1. | The host grants the region. One pending record occupies it per run. | Core validates the pending record and seeds its revision. Recovery across an intervening ordinary pause cannot infer earlier revisions. |
| Admit a first surface at a later ordinal in one top-level task | Permit only a proven initial revision 1 for a fresh host-allocated A2UI ID. Earlier pauses in the task are ordinary requests. A successor, recreation or ambiguous history remains refused. | A single committed task may use only its host-bound region. Another task or conflicting region claim fails before publication. | Derive the same answerable ordinal and first-creation proof from committed state after reload. Register relevant restored answers and the full surface record before URL policy. |
| Serialize surfaces from several tasks and support existing surface IDs | Persist checkpoint-authoritative revision and deletion evidence for each surface. Prove consumption before choosing the next record. | The host must supply a deterministic ordering and arbitration rule for competing region claims. Two tasks from the same base revision cannot both advance it. | Restore arbitration, identity, revision and answer membership from the same committed state. Validate and register restored data before any candidate is published or replayed. |

## Proposed decision

Keep all multi-pause sets refused while the parallel-completion ambiguity remains. Investigate the single-task option first. Admit a later ordinal only on the existing top-level, ID-bearing repeated-request path, with proof that the trusted binding owns the region and the record creates a fresh A2UI ID at revision 1. Require a proof that survives reload even if the last pending interaction was an ordinary request. A missing revision map entry, an ordinal and an author-supplied revision number are insufficient evidence of first creation.

Keep the engine checkpoint authoritative. If the adapter cannot establish the binding and first-creation proof from public APIs and committed state, retain the current refusal. Surface updates, deletion and recreation at a later ordinal would require separate revision-history evidence. This proposal leaves the one-pending-interaction contract in place.

Limit the investigation to the [supported sequential asking shape](../../packages/adapter-langgraph/README.md#several-requests-in-one-node). No checkpoint signal has been shown that distinguishes a re-invoked question from an ordinary later question. The retry exclusion may be enforceable only as author guidance.

## Consequences

Current behavior remains in place until first creation can be proved across reload and the host binding establishes ownership of the region. The narrow option keeps later-ordinal updates, deletion and recreation outside the admitted shape. Surface records in multi-pause sets stay refused, so authors keep using a separate node with a new interrupt ID per surface revision. The proposal needs no core contract change.

## Verification

- Keep the C10 and N5 oracles. Live and restored multi-pause sets, later-ordinal successors, stale records, competing region claims and cases with missing first-creation proof must fail before publication or dispatch.
- Add Node and Chromium conformance for an ordinary question followed by revision 1 in the same top-level task, checking live/reloaded identity, host-bound region and catalog, and the unmodified LangGraph stream. Cover `sync`, `async` and `exit` and reopen IndexedDB before and after committing the answer. Reject stale actions and preserve inbox deduplication at each boundary.
- Restore from an ordinary pause after an earlier surface used or deleted that ID. Reject reuse at revision 1. Also cover a valid restored revision, attempted skip/repeat of its successor, and a different host-issued ID in the same region.
- Place an earlier private answer in a restored surface URL and place private strings in its non-root components and data model. Verify registration occurs before URL checking and before resumed outbound capability calls. Preserve the catalog, payload, action, label and URL controls of [ADR-0012](0012-security-baseline.md) and ADR-0027.
- Establish that changed questions cannot silently receive old decisions in the admitted shape, including when the re-executed node changes the full materialized record. Use the [replay binding spike](../../spikes/replay-request-digest/README.md) as the baseline.
- Exercise the [supported sequential shape](../../packages/adapter-langgraph/README.md#several-requests-in-one-node) and the retry, answer-shift, swallowed-pause and cached-node cases from D8 through D13. Establish which exclusions, including retries, can be verified from committed state and which depend on author guidance.
