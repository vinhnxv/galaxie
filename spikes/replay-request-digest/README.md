# LangGraph request binding spike

The spike records **alternative**. A graph author can check a question ID echoed in the answer before using that answer. Neither tested adapter mechanism met the shipping criteria. No replay binding ships in the adapter.

## Reproduce

```sh
pnpm install --frozen-lockfile
cd spikes/replay-request-digest
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
```

The root install supplies the actual adapter and core source dependencies. The spike has its own workspace and lock outside the root install and CI. Measured on Node 24.15.0 with Corepack pnpm 11.21.0, LangGraph 1.5.1, LangChain Core 1.2.20, LangGraph checkpoint 1.2.0, Vitest 5.0.5 and TypeScript 7.0.2. All inputs and replies are scripted. Recovery uses the actual core inbox and a fresh `MemorySaver` populated from cloned checkpoint and write storage. No model, browser, IndexedDB or Python replay-binding probe ran.

## Candidates

| Candidate | What the probe implements | Shipping result |
| --- | --- | --- |
| Envelope | Bind the published request to the engine resume value. The helper compares the bound and current requests and returns the original answer on a match. | **Fail.** A raw pause and a helper pause can publish the same request. Raw code receives the envelope, and a graph returning it changes native streams. Committed envelope text also reaches the shipped restored-data hook. The later-ordinal restore failure is independent of these issues. |
| Sidecar | Read the pending task and published request via public graph APIs. Hold its bindings in memory in task/ordinal order and load them before re-entry. Keep the engine resume value unchanged. | **Fail.** A fresh executor loses earlier bindings, including on a null-input retry. When it resumes the next pause, its first loaded binding can align with the wrong call. The tested sidecar has no atomic durable binding store. A durable sidecar integrated with engine checkpoint commits was not built or measured. |
| Author echo | Include a stable question identity in request props. The submitting component echoes that rendered identity in its answer. Author code compares it before acting on the answer. | **Alternative.** The comparison can reject at participating call sites, including after a reopen. It runs after `interrupt()` returns to author code. It cannot make a refusal sticky if the author or a tool catches it, and it has the same later-ordinal restore issue. |

The adapter probes use public checkpoint inspection and graph transformation. Neither writes engine channels nor reads scratchpad state. They compare sorted-key JSON of parsed requests synchronously. Array order matters. For a surface the entire materialized record is compared. An ID-bearing helper and an ID-bearing raw call publish the same four-field value (C3), so that value alone cannot tell the adapter whether wrapping the answer will change what the caller receives.

## Probe results

The tests pass when they reproduce the observation below, including a candidate's failure. Where a mode is listed as “all,” the probe ran in `sync`, `async` and `exit`. Other probes ran in `sync`.

| Probe | Modes | Observed result |
| --- | --- | --- |
| B1, first answer | All | The shipped helper returned the submitted answer to the changed first question, and the run returned it as output. |
| B2, second answer | All | The first answer was replayed unchanged to the changed first question while resuming the second. Both answers reached output. |
| C1, request equality | Sync | Each mechanism accepted an unchanged request and reordered object keys. Each caught changes to `props`, `component`, `surfaceId`, `viewRevision` and array order before application use. The two adapter candidates stopped before the helper returned. Disabling each comparison let the changed request use the same submitted value. The author variant's payload includes the echoed ID. |
| C2, full surface | Sync | Changing only `dataModel.amount`, the child's `text`, or `catalogId` caused refusal despite the same root component and revision. Removing each comparison allowed the value through. The author test supplies the ID of the full published record in the scripted submission. No host catalog or renderer runs in this probe. |
| C3, raw and helper parity | All | The sidecar preserved node-visible answers and compared streams. The envelope preserved these for an unchanged helper request but a raw call got the envelope and emitted it in the result stream. The comparison omits per-fixture native interrupt IDs, which come from distinct sessions, and includes stream paths, modes and the full interrupt value. |
| C4, mixed call order | Sync | At ordinals 0 and 1, a helper shifting to raw delivered the plain submitted answer on the shipped path and with the sidecar, the envelope with the envelope candidate, and the echoed submission with the author pattern. Raw shifting to a guarded helper at either ordinal yielded fixed `unsupported` before application use with all three candidates, while the shipped helper returned the plain answer. See the [exact payload shapes](results/observations.json). |
| C5, skipped question | Sync | When the node skipped its only question or stopped after replaying the first in a two-question sequence, the submitted reject never reached a check. All three variants completed. The shortened sequence retained the first answer. |
| C6, default ToolNode | Sync | A default JS `ToolNode` converted a mismatch into an error tool message. The prototype adapter latches ended the run with fixed `unsupported` afterward, but the author-only check let the run complete when the node handled the tool result. |
| C7, root ID-less helper | All | A real helper pause without `checkpoint_ns` used a task-derived ID and bare resume. The matching request returned the same submission under each candidate. The shipped helper accepted a changed request, while all three checks refused it before application use. |
| C8, ID-less NodeInterrupt | Sync | A valid raw thrown `NodeInterrupt` exposed an ID-less pause and failed `unsupported` on answer, with no call site that can return the value. The two adapter candidates left that result unchanged. |
| C9, swap a helper and raw call in one node | Sync | If the first pause was a helper and raw ran first on resume, raw took the first answer (the envelope, plain submission or echoed submission as in C4) and the helper published at ordinal 1. When the first pause was raw and the helper ran first on resume, all three comparisons refused the shifted answer before application use. The shipped helper took the plain answer and published the raw question at ordinal 1. |
| D1, inbox accepted before engine commit | All | Reopening the checkpoint with an accepted first answer and no committed resume replayed the inbox entry. Each candidate detected the changed request and failed, with no pending publication or delivery. The inbox entry stayed accepted. |
| D2, refusal after earlier commits | All | On live refusal, all variants returned fixed `unsupported`, delivered nothing to the changed first request and left the last answer accepted. Repeated reads and a fresh restore then showed the second or third question under the first question's bare ID. Core marked the accepted last answer consumed because its ID differed. A resubmission under the original ordinal ID was stale, and answering the restored question was duplicate. No further engine run took place. **Fail for all candidates.** |
| D3, legacy committed answer | All | A checkpoint written by the shipped adapter before a scripted error restored and completed with its original answer under both adapter candidates. A different value on retry had no effect. This exercises the shipped single-answer retry and legacy format. |
| D4, caught error and capability | Sync | A real broker-bound scripted read ran after the node caught the mismatch. The prototype adapter latches still ended the run with `unsupported`, leaving the inbox accepted. The author-only check let the run succeed and consume the answer. In the two prototype cases, reload found the engine completed and marked the accepted entry consumed without replay. |
| D5, registration | Sync | The shipped restored-data hook received the envelope including its binding text. The sidecar left registration at the original answer. |
| D6, fresh executor between answers | All | The envelope and author pattern caught the changed first question. The sidecar had just the current second question's binding, used it for the earlier answer, and delivered that answer to a first question changed to match the second. The run succeeded. |
| D7, `null` retry after refusal | All | After a first-answer refusal, restore retried the accepted entry via `null` engine input. The envelope and author pattern refused again. The fresh sidecar had lost its binding and delivered the committed answer to the changed question. |

## Author guidance

Make each question and call order deterministic across resume. For additional checking, put an application-owned question version in the published request's `props.questionId`. Change the ID whenever the question or its meaning changes, including the offered choices. Have the submitting component echo the ID from the rendered request in the answer payload. Use an application ID or a bounded representation that avoids private question text. For a surface, bind the ID to the whole materialized record and carry it through your catalog's action payload.

In the asking node, validate the action and payload shape, then compare the echoed ID against the expectation computed for the current request. On a missing or mismatched ID, throw a fixed error before branching or calling any capability. The [author probe](src/candidates.ts) uses `GalaxieError('unsupported', ...)`. The check is voluntary and neither authenticates an answer nor covers calls that skip it. Keep failures uncaught and, when asking in a JS tool, use `ToolNode` with `{ handleToolErrors: false }`. A caught error can still let node or tool code proceed (C6, D4).

Ask a decision that must hold in an earlier dedicated node and persist it in graph state before doing dependent work. Use explicit continue/reject edges as in the [gate conformance cases](../../tests/conformance/README.md#static-breakpoint-refusal-and-gate-replacement). A replayed node can skip a question entirely and silently discard a reject (C5). Only the broker's host approval on a capability bound with `approval: 'confirm'` gates that write regardless of the graph's replay. Keep effects outside the broker after the relevant pause or in a completed node, and do not treat an interrupt answer as host approval. See [ADR-0012](../../docs/adr/0012-security-baseline.md).
