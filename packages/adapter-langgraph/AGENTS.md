# @galaxie-ai/adapter-langgraph: coding guidance

## Purpose

Run native LangGraph graphs through core's executor contract, preserving streams,
checkpoint interrupts and resume by interrupt ID or a verified task-derived ID-less identity. Do not build a second graph engine.
See the [README](README.md) and [contracts](../../docs/system-design.md#6-core-runtime-and-contracts).

## Entry points

- `@galaxie-ai/adapter-langgraph` exports `createLangGraphAdapter`, `STREAM_MODES`
  and `requestInteraction`/`requestSurface`/`gateDecision` from [src/index.ts](src/index.ts).
- Exported types include `LangGraphAgent`, `LangGraphHost`, `LangGraphGraph`,
  `LangGraphServices`, `LangGraphChatModel`, `DecisionGate` and `GatedDecision`;
  there are no public subpaths.
- The adapter uses `@langchain/langgraph/web`; keep Node context imports out.

## Do

Use the host's routed model and forward the node config explicitly:

```ts
import type { LangGraphHost } from '@galaxie-ai/adapter-langgraph';
import type { LangGraphRunnableConfig } from '@langchain/langgraph/web';

async function reply(host: LangGraphHost, config: LangGraphRunnableConfig) {
  return host.langchain.chatModel('feedback').invoke('Practice sentence', config);
}
```

The role and provider must already be declared and bound by the host.

- Pass `config` to `requestInteraction(request, config)` or `requestSurface(record, config)`, including after an await. Surface records are reduced plain JSON; core revalidates them.
- Put `host.langchain.decide` and `gateDecision` in separate nodes, storing answers in
  state: an interrupted node re-runs from its start on resume. Gate thresholds and
  interaction text are host-authored; a decision can add a question, never remove a confirmation.
- Several strict four-field requests may pause in one top-level node without a `retryPolicy`, one at a time, with checkpoint-derived ordinal IDs. See [repeated requests](README.md#several-requests-in-one-node). A single ID-less request uses a verified root task and bare resume. See [ID-less limits](README.md#id-less-interrupts). New surface revisions use a later node and a new interrupt ID.
- Compile graphs with `host.langchain.checkpointer()` and call tools through
  `host.capabilities.call(name, input, config)`.
- Pass node `config` to every capability call: its full checkpoint task namespace
  scopes recovery writes. A pending parent task re-executed after a child interrupt
  or restore replays its successful receipt when the host supplies recovery.
- Keep each task's capability call order deterministic. Nested child tasks and
  later tasks have separate scopes. Without recovery, host writes repeat.
- Replace static breakpoints with a separate `requestInteraction` gate node and continue/reject edges: continue reaches work, reject reaches `END`. Keep its prefix deterministic and side-effect free. Continue never replaces `approval: 'confirm'` or host write confirmation coverage.
- Put side effects after interrupts, including effects outside the broker:
  resuming can re-execute the node prefix.
- Preserve native stream behavior; the host must project display data separately.
- Routed `withStructuredOutput` repairs only when the host opts in per role.
  Forward caller config, `jsonSchema` and the one-based `repairAttempt` through
  ordinary routing. Use the original messages, the last invalid reply and the
  fixed instruction; never include validator text. Preserve both repair limits.
- `includeRaw` retains the last reply with `parsed: null` only on fixed `invalid`
  failures. Budget failures and cancellation propagate without another dispatch.

## Never

- Never rely on implicit async context under the synchronous browser shim.
- Never construct an agent-held provider to bypass the model router.
- Never import Node `AsyncLocalStorage` into this browser adapter.
- Never copy spike adapters into packages or tests.
- Never leak prompt, reply, binding-error or credential text into generated errors
  or instrumentation; use fixed failures and the existing trace policy.

## Limits

| LangGraph gap | Outcome | Evidence or alternative |
| --- | --- | --- |
| Parallel interrupts | **Refused** | [Spike N5](../../spikes/parallel-interrupts/README.md#native-probes) could not distinguish a completed no-write sibling from a stale interrupt. Ask before fan-out or serialize pausing branches. |
| Static breakpoints | **Alternative** | [Gate conformance](../../tests/conformance/README.md#static-breakpoint-refusal-and-gate-replacement) covers prepare-time and runtime refusals and the explicit continue/reject gate with reload. |
| ID-less interrupts | **Supported** for one strict root-task question | [ID-less conformance](../../tests/conformance/README.md#id-less-interrupts) exercises task-derived IDs, bare resume and reload. Use complete config instead of throwing `NodeInterrupt` or raw `GraphInterrupt`. |
| Several requests in one node | **Supported** for top-level ID-bearing four-field requests without `retryPolicy` | Deterministic questions are insufficient with retries. [Spike D8](../../spikes/replay-request-digest/README.md#probe-results) shifted the later answer to the earlier question. [Repeated-request conformance](../../tests/conformance/README.md#several-requests-in-one-node) covers ordinal IDs, durability and reopen within the supported shape. |
| LangGraph Python model-chosen tool calls | **Alternative** through checked text | Native tool-call parts and `bind_tools` remain refused. [Python tool-call measurements](../../tests/conformance/README.md#langgraph-python-tool-call-measurements) cover an author-validated text request, a direct broker call and browser reloads. |

Several strict four-field requests in one top-level node without a `retryPolicy`
are supported, with the first raw interrupt ID preserved and later IDs derived
from committed resume values. A node with a `retryPolicy` must ask at most one
question. Determinism is insufficient because the retried attempt continues the
interrupt counter.
Parallel interrupts, repeated child-graph pauses, later-ordinal surface records and
repeated ID-less requests remain unsupported. Hosts answer snapshot pending IDs;
the adapter validates each ID and resumes under the raw engine key.
When an error follows replay of all committed answers, a saved single answer
keeps the bare ID and retries with `null` input. The tested retry that reaches a
second question ends `unsupported`. When the error leaves two or more answers
saved, the adapter refuses the pending read. In the two- and three-question
plain-error probes, throwing immediately after the first replayed answer left
only that answer saved. The run ended `executor_error`, and restore could publish
the later question under the first ID, where dispatch returned `duplicate`.
See [the error and restore limits](README.md#several-requests-in-one-node).
One strict ID-less request on a root checkpoint task is supported, including the
measured body-invoked child with no child namespace; compiled child namespaces are
refused. Exact valid NodeInterrupt/raw GraphInterrupt requests publish once and
fail unsupported on the first answer. The [pause-time discriminator spike](../../spikes/langgraph-nodeinterrupt-pause-time/README.md) records **alternative**: P7/P8 break strict parsing or stream parity, P9/P10 lose restore signals, and P12 verifies the complete-config `requestInteraction` replacement; shipped behavior is unchanged. See [ID-less interrupts](README.md#id-less-interrupts)
for recovery registration and unmeasured repeated child pauses and loop revisits. Prepare refuses compiled `interruptBefore` and `interruptAfter`
on the graph, `graph.config` and discoverable compiled subgraphs, including
unreachable breakpoints. Enumeration failures also fail `unsupported`. An override
prepare cannot see ends the run `unsupported` at its first pause, after earlier
nodes have run. Use an explicit `requestInteraction` gate with continue/reject edges instead of static breakpoints, and `requestInteraction` with complete node config instead of `NodeInterrupt` or raw `GraphInterrupt` (see the [Node spike](../../spikes/static-breakpoints/README.md)). Context installation is
first-writer-wins: Node hosts needing async LangChain context initialize real
`AsyncLocalStorage` before the first `prepare`; the adapter preserves it.
The synchronous shim cannot provide implicit context after an await.

## Tests

Run `pnpm exec vitest run --project node packages/adapter-langgraph/test` for
[unit tests](test/), and `pnpm test tests/conformance/galaxie.test.ts` for Node
and Chromium parity. [Conformance guidance](../../tests/conformance/README.md)
lists explicit-config behavior. Use mocks, preserve all goldens and the
compatibility matrix, and run `pnpm check` before completion.
