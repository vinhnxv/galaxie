# @galaxie-ai/adapter-langgraph

A native LangGraph executor adapter for galaxie, using the browser `/web` entry,
checkpoint-backed pending interactions and interrupt-ID resume.

## Install

```sh
pnpm add @galaxie-ai/adapter-langgraph @langchain/core@~1.2.20 @langchain/langgraph@~1.5.1
```

[package.json](package.json) records the LangChain and LangGraph peers. To work on this
package, use Node 24 and pnpm 11: run `pnpm install --frozen-lockfile` and `pnpm build`
at the repository root. Workspace consumers use `@galaxie-ai/adapter-langgraph: workspace:*`.

## Minimal model-free graph

```ts
import { createLangGraphAdapter, type LangGraphAgent } from '@galaxie-ai/adapter-langgraph';
import { createRuntime, defineAgentDefinition } from '@galaxie-ai/core';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph/web';
import { z } from 'zod';

const state = Annotation.Root({ value: Annotation<number> });
const agent: LangGraphAgent = (host) => new StateGraph(state)
  .addNode('increment', ({ value }) => ({ value: value + 1 }))
  .addEdge(START, 'increment')
  .addEdge('increment', END)
  .compile({ checkpointer: host.langchain.checkpointer() });
const definition = defineAgentDefinition({
  id: 'docs/counter', version: '0.0.0', executor: 'langgraph-js',
  input: z.object({ value: z.number() }),
});
const runtime = createRuntime({ appId: 'counter-app', executors: [createLangGraphAdapter()] });
const instance = await runtime.create(definition, {
  principalScope: 'demo-learner', agent, services: { chatModels: {} },
});
await instance.prepare();
const { runId } = await instance.start({ value: 0 });
```

`start()` returns before execution finishes. Observe `instance.events(runId)`
and `instance.getSnapshot()`; keep the runtime alive until host teardown, then
`await runtime.dispose()`. Model nodes use `host.langchain.chatModel(role)` with
the node's explicit config. After an await, interactions use
`requestInteraction(request, config)`.

Routed invoke and stream calls forward the lease's `maxTokens` output limit,
including tool-bound calls, structured output and repairs. A lower caller
`maxTokens` wins; other call options are preserved. Supported providers retain any
lower constructor limit. Built-in AI has no output-token limit and ignores this
value. Actual usage may still differ from the reservation. Coverage uses mocks,
fake engines and injected fetch only; no real provider limit behavior is measured.
See [provider limits](../models/README.md#output-token-limits).

## Decision roles

Declare `models: { triage: { modality: 'decision' } }` in the agent definition.
The host supplies a decision descriptor and route through `CreateOptions.models`,
and registers its implementation by provider ID in `services.decisionModels`:

```ts
import type { LangGraphServices } from '@galaxie-ai/adapter-langgraph';
import type { ModelRouting } from '@galaxie-ai/core';
import { MockDecisionModel } from '@galaxie-ai/models/mock';

const services: LangGraphServices = {
  chatModels: {},
  decisionModels: {
    localDecision: new MockDecisionModel([
      { answers: { route: { value: 'ask' } }, usage: { inputTokens: 4, outputTokens: 0 } },
    ]),
  },
};
const models: ModelRouting = {
  providers: {
    localDecision: {
      modality: 'decision', destination: 'in-browser', features: [],
      pricing: { inputPerToken: 0, outputPerToken: 0 },
    },
  },
  roles: { triage: { providers: ['localDecision'], allow: ['in-browser'], maxTokens: 64 } },
};
// Supply services and models when creating the instance. Inside a graph node:
const answers = await host.langchain.decide('triage', {
  state: { message: 'Example state' },
  questions: {
    route: { type: 'choice', instructions: 'Choose the next route.', options: { ask: 'Ask', answer: 'Answer' } },
  },
}, config);
```

Forward node `config` explicitly, including after an await. Each attempt uses one
ordinary model lease with the active run's sticky labels, consent, cancellation
and token/cost budgets. Preparation requires a decision implementation for each
routed decision descriptor; `credential: true` requires a per-call factory
`({ credential }) => decisionModel`. `chatModel` refuses decision roles, and
`decide` refuses text or unknown roles with `unavailable`.

The request and every answer pass core's
[decision validation](../core/README.md#decision-roles). Both complete values pass
the run's payload budget. The complete answer JSON passes
`checkOutput(json, { final: true })` before delivery; blocked or failed hooks
prevent delivery, and an absent hook retains the text path's `unset` outcome.
Completed calls with invalid answers settle reported usage once before any repair;
attempts that throw charge the reservation once. Route `repairAttempts` defaults
to zero. When enabled, invalid answers with a `raw` string can request a new lease
with `repairAttempt: n`, consuming the shared run repair budget. The selected
decision provider receives `repair: { attempt: n, reply: previousRaw }`; no validator
text is included. Routing, labels, consent and budgets are rechecked for each lease,
which may select another decision provider. Leases never overlap or fall back to
text. Exhaustion fails with fixed `invalid`; missing raw text, malformed results,
provider errors, cancellation, budget failures and blocked or failed output hooks
stop the loop. Generated `raw` passes `checkOutput` before answer validation and
is never returned or stored. Custom executors supplying `RunRequest` directly must supply
its `payload` callback to use decisions; the adapter fails closed without it.

The [structured-output decision provider](../models/README.md#structured-output-decisions)
reuses an available chat model without a nested text lease. Dedicated models,
media, extraction and automatic batching remain outside this implementation.

## Confidence-gated decisions

`gateDecision(answers, gate, config)` adds a registered interaction when any checked
answer lacks confidence or has confidence strictly below the host's threshold.
Equality passes. `threshold` must be finite and in [0, 1]; it comes only from trusted
host configuration, never state, model output or tool output. The host must calibrate
confidence on its own questions and domains before enabling a threshold (ADR-0028).
`questions` optionally restricts the check to named answers; the default checks every
answered question. An empty selection, duplicate or absent name fails with fixed
`invalid`, as does an invalid threshold or non-object interaction.

No confidence always asks, even at threshold zero. Malformed confidence on hand-built
answers counts as missing, and confidence accessors are never invoked. The
structured-output decision provider supplies no confidence, even if its generated
JSON volunteers one, so a gate over that provider always asks. Answers returned by
the gate are detached and frozen.

Keep the decision call and gate in **separate graph nodes**, storing the answers in
graph state. LangGraph re-runs an interrupted node from its start on resume;
combining inference and the gate in one node leases the model again. This helper
does not work around native node re-execution.

```ts
import { gateDecision } from '@galaxie-ai/adapter-langgraph';
import type { DecisionResult, ViewRevision } from '@galaxie-ai/core';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph/web';

const state = Annotation.Root({
  message: Annotation<string>,
  answers: Annotation<DecisionResult['answers']>,
  continue: Annotation<boolean>,
});
// Inside the agent factory; triage and tests.DecisionAsk/v1 are host-bound.
const graph = new StateGraph(state)
  .addNode('decide', async ({ message }, config) => ({
    answers: await host.langchain.decide('triage', {
      state: { message },
      questions: { proceed: { type: 'boolean', instructions: 'May the agent continue?' } },
    }, config),
  }))
  .addNode('gate', ({ answers }, config) => {
    const result = gateDecision(answers, {
      threshold: 0.7, // Host-calibrated configuration, never read from state.
      interaction: {
        component: 'tests.DecisionAsk/v1',
        props: { text: 'Would you like to continue?' },
        surfaceId: 'decision',
        viewRevision: 'v1' as ViewRevision,
      },
    }, config);
    return { continue: result.asked
      ? result.submission?.action === 'continue'
      : result.answers['proceed']?.value === true };
  })
  .addEdge(START, 'decide')
  .addEdge('decide', 'gate')
  .addEdge('gate', END)
  .compile({ checkpointer: host.langchain.checkpointer() });
```

The gate returns `{ answers, asked: false }` when confidence passes, or
`{ answers, asked: true, submission }` after the host dispatches a valid action to
the pending question. The interaction must be host-authored and contain no answers,
state or model text. The helper only adds a question: it never removes, skips or
satisfies capability confirmations, host confirmations, approvals or consent prompts,
and never calls a capability. A confident model decision can still be influenced by
untrusted state; required confirmations remain with the broker.

## Model-chosen capability tools

`host.langchain.capabilityTool(name: string, spec: CapabilityToolSpec)` returns a
LangChain `StructuredToolInterface`. The spec has `description`, a Zod object
schema as `parameters` (for example `z.object(...)`), and optional `toolName`. The
function name defaults to the capability name with punctuation replaced by `_`.
The capability must be declared by the agent and bound by the host.

```ts
const search = host.langchain.capabilityTool('docs.search@1', {
  description: 'Search the host document collection.',
  parameters: z.object({ query: z.string() }),
});
const model = host.langchain.chatModel('assistant').bindTools!([search]);
// Inside a node, forward its explicit config to the model and tools.
const reply = await model.invoke(history, config);
```

`bindTools(tools, kwargs?)` stores declarations on a routed runnable. Each call
requires `tool-calling` during provider selection and then calls the selected
provider's `bindTools`. A role with no provider that declares the feature fails
`unavailable`, as for structured output; a selected provider whose chat model
has no `bindTools` fails `unsupported`. Both fail before provider dispatch. An output-safety block on generated tool arguments fails
`denied` before the tools run. No alternate provider is tried after dispatch.

Execute the chosen calls with a native tool loop, for example
`new ToolNode([search], { handleToolErrors: false })` from
`@langchain/langgraph/prebuilt`, forwarding node config. The helper returns broker
`denied` and `invalid` failures as `{ error: <fixed message> }`, which LangChain
serializes into a `ToolMessage`; other failures propagate and must end the run.
Disable `ToolNode`'s general error handling as above so it does not turn fatal
broker failures into model observations.

Every call goes through the existing broker's labels, grants, validation,
budgets and effect IDs. The helper checks the host binding before offering a
tool to a provider and before invoking it. Only a `read` binding, or a binding
of another kind with `approval: 'confirm'` and a configured host confirmation
registry, is offered; a capability with no broker binding is refused too, and the
call fails with fixed `invalid`. Two declarations with one tool name in the same
`bindTools` call also fail `invalid`. Only `instance.respond(id, 'approve')` approves
the broker's frozen real arguments. Model text or tool output cannot approve it.
Host code owns rendering the confirmation and authorizing backend operations.
A declined confirmation comes back to the model as the fixed `denied` text, and a
model may request the same write again; each request produces a new confirmation,
bounded by the run's tool-call budget, so set that budget for agents that offer
writes.

With recovery, the forwarded full checkpoint namespace and deterministic
per-task call order preserve write receipts across resume, including concurrent
`ToolNode` calls. Ask questions in a [dedicated sequential node](#several-requests-in-one-node).
Without recovery, writes can repeat. Custom tools outside this
helper do not get its write-offering check; see the
[documented limits](../../docs/unsupported.md#execution-and-langgraph). Raw graph
streams and checkpoints can contain arguments and tool results and must not be
used as display data.

The added [tool-loop tests](../../tests/conformance/langgraph-tools.test.ts) target
Node and Chromium with deterministic mock models only. No real-model
tool-calling or injection-resistance result is claimed.

See [coding guidance](AGENTS.md), [explicit context rules and parity](../../tests/conformance/README.md)
and [runtime contracts](../../docs/system-design.md#6-core-runtime-and-contracts).
Parallel interrupts remain unsupported. Use `requestInteraction` with the complete node
config instead of `NodeInterrupt` or raw `GraphInterrupt`; the
[Node spike](../../spikes/static-breakpoints/README.md) records the original design evidence.

## Replacing static breakpoints

Compiled `interruptBefore` and `interruptAfter` settings are refused at prepare with
`GalaxieError('unsupported', 'The graph must not use compiled static breakpoints.')`.
The check includes `graph.config` overrides and discoverable compiled subgraphs.
Non-empty arrays, `'*'` and unexpected non-nullish values are refused; absent,
nullish and empty-array settings are accepted. Enumeration failures use the same
fixed error. No node runs and no checkpoint is written. This also refuses a graph
whose breakpoint node would never be reached, even if it previously completed.
Core exposes its own fixed `unsupported` message through `instance.prepare()`.
An override hidden inside a wrapper cannot be inspected at prepare: its first
pause ends the run `unsupported`, after any preceding nodes have run.

Replace the breakpoint with a gate in its own node, before the work node:

```ts
const request = {
  surfaceId: 'main',
  viewRevision: 'r1',
  component: 'app.Gate/v1',
  props: { question: 'Continue?' },
};

// The graph state declares a decision field; the host binds continue/reject actions.
builder
  .addNode('gate', async (_state, config) => {
    await Promise.resolve();
    return { decision: requestInteraction(request, config).action };
  })
  .addEdge('prepare', 'gate')
  .addConditionalEdges('gate', ({ decision }) => decision === 'reject' ? END : 'work');
```

Keep the gate's prefix deterministic and side-effect free: it re-executes on
resume. `continue` reaches work; `reject` reaches `END` with no work. Both actions
can use a null payload. A gate after a node replaces an after-breakpoint by
changing topology; there is no compile-time toggle. The conformance cases cover
a gate before work, not the after-node shape. Continue and reject survive reload
with memory checkpoints on Node/Chromium and reopened IndexedDB in Chromium;
a completed reject restores no pending interaction.

Keep gate nodes and their parent nodes uncached; see [Keep asking nodes uncached](#keep-asking-nodes-uncached).
Keep every retry policy off their parent nodes and parent graphs; see [retry limits](#keep-retries-out-of-asking-tasks).

A gate's `continue` is never a write approval. Writes still require
`approval: 'confirm'` and host confirmation coverage. See the
[gate and refusal evidence](../../tests/conformance/README.md#static-breakpoint-refusal-and-gate-replacement).
Code is Apache-2.0 (see [LICENSE](../../LICENSE)).

## Materialized surface interrupts

Use `requestSurface(record, config)` for a reduced `galaxie.surface/1` plain JSON
record, built with core's `materializeSurface`. Pass node config explicitly, including
after an await. The adapter reads this record from the checkpoint and core validates
it against host-bound catalogs, regions, limits and URL/private-value policy before
publication or restore. The resume value stays exactly `{ action, payload }`.

One surface interrupt per node still applies. Advance a surface revision by resuming and
reducing the next batch against the previous record in a later node, then interrupt
with a new ID. Pending interrupts cannot be updated in place. `requestInteraction`
and existing four-field checkpoints are unchanged.


## Several requests in one node

Several requests in one task are supported only when all of these conditions hold:

- Add one top-level node with default node options. Use `compile({ checkpointer })`
  with `checkpointer` as the only compile option. The recovery conformance cases
  and baseline replay spike set `sync`, `async` or `exit` separately with
  `.withConfig({ durability })`.
  Use no node options such as `retryPolicy`, `cachePolicy` or `errorHandler`, no
  `setNodeDefaults`, and no compiled-graph retry or cache settings. The node calls
  `requestInteraction(request, config)` with strict, ID-bearing four-field requests.
- It calls them one after another, in the same order and with the same question
  content on every execution of the task, including replay after reload.
- The calls run without any surrounding logic that swallows the thrown pause,
  retries or re-invokes the calls, replaces them with a fallback, handles a node
  error and continues, or runs the calls concurrently.

Other repeated-request shapes are unsupported. The adapter can let one run and
apply an answer to a question the person never saw. Use a dedicated sequential
node to ask questions.

The repeated-request graphs measured here hold only the asking node between `START` and `END`. Other nodes running in the same superstep as the asking node are unmeasured.

The host sees one pending question at a time. The first interaction keeps its raw
engine ID. Later questions use `<raw>:1`, `<raw>:2`, and so on, counting only that
task's committed resume values. Repeated reads and restore derive the same ID
from the checkpoint. The adapter checks the submitted ID against the current
pending question, then resumes LangGraph under the raw engine key.
Forged or already-answered IDs fail with the fixed `unsupported` error before node
execution. Hosts must answer `snapshot.run.pending`, not infer answerable IDs from
raw stream updates, which retain their native IDs and payloads.

Each resume re-executes the node from its start and replays earlier answers in call
order. One node asking two questions executes its prefix three times. The separate
two-branch experiment in [ADR-0030](../../docs/adr/0030-several-engine-pauses-published-one-at-a-time.md)
counted five total prefix executions; parallel interrupts remain refused in this
adapter, and those counts are not latency measurements. Keep effects after the
interrupts or in a completed node. Keep question construction deterministic across
re-execution and reload. Cancelling mid-sequence can leave earlier answers applied.
See [replay binding and the author-side check](#replay-binding-and-the-author-side-check).

Every committed resume value in the latest checkpoint's pending writes is passed
to `registerRestoredData` before pending publication or replay. Reads with saved
values fail `unsupported` without that hook. A completed task's stale interrupt is
refused rather than published as another question. Earlier answers already folded
into graph state remain outside this adapter's registration scope.

Parallel interrupts, repeated child-graph pauses, surface records at ordinal one
or later, and repeated ID-less requests remain refused with fixed `unsupported`.
A surface record at ordinal zero retains its existing path. Loop revisits of a
repeating node, real models and the Python driver remain unmeasured. See the
[native Node, galaxie Node and Chromium evidence](../../tests/conformance/README.md#several-requests-in-one-node),
including all three durability modes and reopened IndexedDB at both pauses.

### Let the pause reach LangGraph

A pause is a thrown `GraphInterrupt`. In any catch around a question, rethrow the
error when `isGraphInterrupt(error)` is true. In the [spike](../../spikes/replay-request-digest/README.md#probe-results),
a catch that used a default reject swallowed the first pause. The second question
was shown twice, and its approval reached the first question. The rethrow control
published both questions in order. Keep `withFallbacks()` off asking nodes and
question calls. The tested non-asking fallback caught the pause and completed
without showing the question. A fallback taken after a plain error is unmeasured.
A per-node `errorHandler` on an asking node is unsupported here and unmeasured.

Keep asking calls out of `Promise.all`, parallel runnables, and a `ToolNode` that
executes more than one asking tool call from the same message. In the `Promise.all`
and `ToolNode` probes, changing completion order on replay moved an approval to an
unshown question. The stable-order controls kept both answers with their displayed
questions. Parallel runnables were unmeasured separately.

### Keep asking nodes uncached

Keep asking nodes, and every parent node that contains them as a subgraph, uncached, even for a single question. A shared cache can reuse an earlier session's answer without publishing the question. D13 measured a directly asking node; the spike did not measure a cached parent node.
In [D13](../../spikes/replay-request-digest/README.md#probe-results),
an `InMemoryCache` shared across sessions reused earlier answers for the same node
input. With either a node `cachePolicy` or one inherited from `setNodeDefaults`,
the second session executed no asking node and published no question. The no-cache
control asked again and stored the second session's answers.

### Keep retries out of asking tasks

Question calls must not be invoked again within one task outside LangGraph's
normal checkpoint replay on resume. Do not wrap an asking node or a question call
in `Runnable.withRetry()` or a try/catch retry loop, even for a single question or
when a catch rethrows the pause. Deterministic questions are insufficient.
Outside the several-requests shape, a node that makes the question call itself may have a `retryPolicy` only when it asks at most one question, whether the policy is set on the node, inherited from `setNodeDefaults` or set on the compiled graph that holds the node. Keep every retry policy off parent nodes and parent graphs that contain an asking node as a subgraph, even for a single question. A retry there runs the child graph's question calls again and can drop a new reject and apply an old approval. The spike did not measure a retry on a parent node or parent graph. Put work that needs retries in a separate node of the same graph, after the asking node.

In the [shipped-adapter probes](../../spikes/replay-request-digest/README.md#probe-results)
under `sync`, `async` and `exit`, a node policy or a try/catch retry continued the
task's interrupt counter and delivered the second answer to the first question.
`withRetry()` retried the interrupt itself, so the first question appeared twice
and the second received an answer without being shown. With one question, both the
loop and `withRetry()` dropped a new reject and applied the old approval even with
the author-side ID check.

Even with one question, a `retryPolicy` cannot recover from the tested error
immediately after the answer is replayed. The second attempt pauses again and the
live run ends `unsupported` before using the answer. A fresh restore replayed the
accepted answer and succeeded after that transient error cleared.

### Restoring after an error

For an otherwise admissible ID-bearing pause, an errored task with zero or one
saved resume value keeps the bare ID. A pending read fails `unsupported` with
two or more saved values. Retrying a saved answer sends `null` input without
appending another resume value. A further interrupt in that retry ends
`unsupported` because its identity is ambiguous.

An error before all earlier answers have replayed can shorten the saved list.
Throwing a plain error immediately after the first replayed answer on the last
resume of a two- or three-question node ended `executor_error` and left only that
answer saved. Restore published the later question under the first ID, where
dispatch returned `duplicate`. The three-question control that threw after two
replayed answers failed restore without publishing.

### Replay binding and the author-side check

The [request binding spike](../../spikes/replay-request-digest/README.md) records **alternative** for both single and repeated requests. The adapter does not bind an answer to the displayed request. For an author-side check, derive `props.questionId` from every field whose change must be refused. Have the submitting component echo the rendered ID and validate the action, payload and ID before using the answer. The check refuses a changed question ID. Changed content under the same ID still receives the old answer.

Surface delivery of an ID is unmeasured. The probe scripted the submission without a catalog or renderer. If trying this pattern, compute the ID over the materialized record excluding the field that carries it and allow it in the action payload schema.

If a helper becomes a raw `interrupt()` during replay, the raw call receives the unchecked submission, including any echoed ID. If a raw call becomes a guarded helper asking a changed question, the mismatched ID was refused at ordinals zero and one. A separate probe refused a missing ID at a helper. If the node skips a question, the submitted reject can be silently discarded. Use a dedicated gate before dependent work with explicit [continue/reject edges](../../tests/conformance/README.md#static-breakpoint-refusal-and-gate-replacement). In that conformance case, reject reached `END` without running the work. Only a capability bound with `approval: 'confirm'` gates a write independently of graph replay.

Keep the author refusal uncaught. A scripted broker-bound read still ran after the node caught it. A default JS `ToolNode` turned it into an error message and let the node continue. With `handleToolErrors: false`, the probe ended `unsupported`.

With recovery, a single-question ID refusal leaves the answer accepted in the inbox. Each of three fresh restores retried and refused it again while the ID stayed changed, without re-asking (D7). A refusal at the first replayed answer while answering a later question can restore the later question under the first ID, where dispatch returns `duplicate` (D2).

After reload, an instance created with the saved session ID accepts only `restore()`. The host must create a new session to ask the changed question. The original live instance can still start a new run. Adding the check while sessions are paused would refuse missing IDs, and changing its expected ID would refuse old ones. Changing the check across a paused deployment was unmeasured. Keep old question versions answerable, gate the check by graph or question version, drain paused sessions before changing the check, or plan a start-over path.

## ID-less interrupts

A single `requestInteraction` whose runnable config lost `checkpoint_ns` now pauses
instead of ending `unsupported` (a behavior change from 0.1.0). It must carry the
strict four-field request and belong to one root checkpoint task without a child
checkpoint namespace. Identity is `idless:<taskId>:<committedResumeCount>`; the
supported ordinal is zero. The adapter re-reads that identity before sending a
bare `{ action, payload }` resume, rather than an interrupt-ID map. Different ID-less nodes
can pause in sequence. An ID-bearing pause followed by an ID-less pause is refused
before publishing the latter. Always pass the complete node config; stripping namespaces
is not recommended.

A child invoked inside a node body can expose the same single pause on its parent
task with no child checkpoint namespace. The measured child completes after one
answer: parent and gate bodies each run twice, and the effect after the pause runs
once. A **compiled child** with a checkpoint namespace is refused before publication.

The fixed `unsupported` error also refuses multiple/mixed interrupts, unfinished
fan-out siblings, malformed IDs (`null`, empty or non-string), non-request values,
ID-less surface records, uncorroborated checkpoints and a second ID-less call in one node.
Forged `idless:` identities cannot reach graph execution. Core still checks stale
identity, action, payload and duplicate submissions.

`NodeInterrupt` or raw `GraphInterrupt` carrying an exact valid request cannot be
distinguished from the supported shape at pause time: it publishes once and ends
`unsupported` on the first answer. String-valued `NodeInterrupt` is refused before
publication. With recovery, the raw-request answer remains accepted; restore
retries and fails again. After a second ID-less call in one node is refused, restore fails
with `executor_error`, leaving the accepted entry intact. Replace these forms with
`requestInteraction` with complete node config. Several top-level ID-bearing requests
follow the [supported shape above](#several-requests-in-one-node). The [pause-time discriminator spike](../../spikes/langgraph-nodeinterrupt-pause-time/README.md) records **alternative**: P7/P8 break strict parsing or stream parity, P9/P10 lose restore signals, and P12 verifies the complete-config `requestInteraction` replacement; its NodeInterrupt/raw GraphInterrupt outcome is unchanged.

Every resume value in the latest checkpoint's pending writes is registered through
`registerRestoredData` before an ID-less pending read returns or resume starts.
Committed values require that hook. This covers null-task and task writes, including
an errored task that already consumed one answer; its identity remains ordinal zero.
Earlier answers already folded into graph state are not re-registered by this
adapter; core's recovery inbox registers accepted payloads when recovery is enabled.

[Conformance and recovery tests](../../tests/conformance/README.md#id-less-interrupts)
cover Node and Chromium with scripted graphs, all three durability modes, and
Chromium IndexedDB reload. Unaccepted, accepted-before-resume, held mid-resume,
completed-before-inbox-consumption and uninterrupted windows commit the answer
once. The held window re-executes the gate once more; `exit` durability has no
mid-run null-task resume write, while `sync` and `async` do. A thrown/aborted held
node also preserves identity. These counts do not promise exactly-once external
side effects. Second pauses inside body-invoked children, repeated child pauses,
loop revisits, real models and LangGraph Python are unmeasured here. Firefox and
WebKit are covered only by the CI report gates.
