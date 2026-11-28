# ADR-0033: Node and model spans at brokered executor boundaries

- **Status:** Proposed
- **Date:** 2026-11-18
- **Related:** brief §7.5 and §14.4, [ADR-0012](0012-security-baseline.md), [ADR-0014](0014-data-labels-and-argument-shapes.md), [ADR-0016](0016-parity-demonstrations-and-otel-traces.md), [ADR-0017](0017-framework-neutral-contracts.md), [ADR-0018](0018-python-agents-through-pyodide.md), [ADR-0023](0023-google-adk-go-through-a-wasm-worker.md), `galaxie-d53.8`, `galaxie-d53.9`

## Context

In the scripted coverage scenarios, LangGraph Python in Pyodide completed one
model call and one capability call. ADK Go completed two model calls and one
capability call. Each executor emitted one `invoke_agent` and one
`execute_tool` span, with zero node and model spans. The call counts and correct
outputs were checked in both cases. The Go transcript also matched its golden.
The LangGraph.js and ADK JavaScript controls recorded all four span kinds.
See [coverage-matrix.json](../../spikes/llmops-trace-sinks/results/coverage-matrix.json)
`/rows/pyodide-langgraph-python/spans/node`,
`/rows/pyodide-langgraph-python/spans/model`, `/rows/adk-go/spans/node` and
`/rows/adk-go/spans/model`. The two rows' `controls`, `/rows/langgraph-js/spans`,
`/rows/adk-js/spans`, `/gaps/0` and `/gaps/1` record the controls and gaps.

The host already brokers model requests and validates replies and usage in both
families. Pyodide receives LangGraph updates and some message metadata, which
can identify a node but do not bracket its lifetime or identify every call's
parent. The Go host's stream updates describe tool calls, tool results and
pauses. Its model bridge has an author only for streamed calls. Those signals
cannot establish an ADK agent-step lifetime. See the
[Pyodide host](../../packages/adapter-pyodide/src/adapter.ts),
[Python worker](../../packages/adapter-pyodide/src/worker.ts),
[Go host model path](../../packages/adapter-go/src/llm.ts), and
[Go stream markers](../../packages/adapter-go/src/stream.ts).

## Decision

Emit both families' spans on the host side through the existing data-only
[`RunTrace`](../../packages/core/src/trace.ts) on `RunRequest`. The host owns
OpenTelemetry and span handles. The LangGraph.js
[trace handler](../../packages/adapter-langgraph/src/trace-handler.ts) is the
reference for explicit parenting and settlement. Map Python or Go lifecycle
signals to the same node and model vocabulary, with no new trace attribute,
data label or exporter dependency.

- **Nodes.** Use paired lifecycle notifications from the worker integration
  for observable LangGraph tasks and ADK agent steps. Send only a bounded,
  run-local execution ID, optional parent ID and ordinal, a declared node or
  agent name on start, and a fixed outcome on end. Use framework-declared names
  from reviewed code and the existing name filter, and accept a name only if it
  is in the set declared at prepare or in the validated agent tree. Cap the node
  spans per segment. Emit `galaxie.node.name`
  and, when a trustworthy ordinal exists, `galaxie.node.step`. The host stamps
  receipt times.
  Ignore incomplete or ambiguous identity when choosing a parent, and omit
  spans for steps with no start signal. Stream chunk authors, tool markers,
  completion-only updates, raw paths and model roles cannot supply a missing
  node lifetime. Older bridges without lifecycle signals retain model coverage
  under the root.
- **Models.** Start one `chat` span per dispatched brokered call once the host
  has selected the route. Use a live node handle as parent only when the call
  carries an explicit link to that exact step in the same segment. Otherwise
  use the segment root. Record `gen_ai.operation.name`, `gen_ai.provider.name`,
  `gen_ai.request.model`, `gen_ai.response.model`, `galaxie.model.provider`,
  `galaxie.destination.class` and `galaxie.output_safety` through the existing
  filter, using observed model and provider metadata and the public fields of
  the host route. Existing conventions handle absent metadata. The route's
  destination describes the model call. The trace-text destination is checked
  separately. Take `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens`
  from each successful, validated host response, including a final assembled
  streamed response. Omit missing usage. Reservations and intermediate chunk
  counts are outside these attributes.
- **Settlement.** Close spans once with `galaxie.step.status` and a fixed
  `error.type` on failure. A pause ends the observed node's work for that
  segment, and resumed work receives new trace handles. Core closes open
  handles when the segment settles, including cancellation. Ignore stale and
  duplicate lifecycle notifications, bound correlation state and release it on
  settlement. Trace signals leave lease settlement, output checks, capability
  policy and existing public stream events unchanged.
- **Text.** Node spans contain metadata only. For model text, when
  `RunTrace.recordsText` is true, offer a projection of validated model-request
  message text and the final reply after validation and output checks. Include
  only system, user and assistant text content. Drop tool-role messages and
  structured tool-call parts. The recorder receives no worker or provider
  envelope, credential or error object. Framework-rendered message text can
  repeat tool arguments, results or errors. Each encoded model text attribute follows the
  [ADR-0032](0032-development-text-on-agent-root-spans.md) size bound and is
  omitted whole when it is exceeded. Core alone admits
  `gen_ai.input.messages` and `gen_ai.output.messages` via the existing
  `developmentTraceText` path. The default omits text. At each write the core
  checks the live sticky labels with `inBrowserOnly` and `labelsAllow`, including
  submitted text and restored data. Every live label must allow the host's
  declared final trace destination. Browser-only labels suppress text even
  for a local destination. A host collector that forwards to a hosted service
  uses `third-party` even if the model runs locally. The host declares the
  least-trusted final destination for collector fan-out. These checks preserve
  ADR-0012 A4. Model text uses the live run labels without the additional
  trace-only root classifications in ADR-0032. Pyodide and ADK Go offer model
  text across a run's segments only if this prepared executor saw it start and
  it is still the latest run started on that session. A pause restored on a new
  executor, such as after a reload, offers no text. A new ADK Go prompt starts
  without replaying earlier conversation messages, even when given a stored
  record. ADK Go does not detect content that agent code keeps in Go state and
  renders into a later prompt's model request, including on the same session.
  Pyodide additionally requires a fresh session. A new start on a
  used session offers no text, including after Worker loss. A paused fresh run
  stays eligible when the same prepared executor replaces the Worker and resumes
  from the checkpoint store. In the Pyodide adapter, stored history found by a
  checkpoint read during the start segment stops further writes for the run,
  including output from an in-flight call. Reads for a pause or resume of the
  same run can include that run's own history.

The capability broker still emits capability spans. Backend classification and
any mapping to vendor fields stay with the host collector.

## Alternatives considered

- **Emit at the adapter boundary.** Chosen because that boundary has the
  dispatched request, accepted reply and usage, and can use explicit step
  notifications when the framework provides them.
- **Infer node spans from current updates or model calls.** An update may
  arrive after a step ended, and concurrent steps can overlap. A model or tool
  call can be timed independently, but its arrival says nothing about the start
  of the owning node. Such inference would make timing and parentage ambiguous.
- **One run-level node span.** `adapter-adk` records a single `adk.run` node.
  That is a cheaper interim for these families, but it carries no per-step timing
  or parentage, so it does not close the gap for agent steps and tasks.
- **Keep only root and capability spans.** This preserves the measured trees
  but leaves brokered model activity and token usage missing. The host already
  has the per-call evidence needed to fill that gap.

## Consequences

Both adapters share the same trace boundary. Node coverage depends on each
framework's lifecycle hooks and on a lifecycle protocol that does not exist yet:
the Pyodide bridge has one version literal and strict closed parsers, and the Go
bridge has no negotiation, so the follow-ups must define how the host detects
lifecycle support. ADR-0023 keeps framework tracing off in the Go module, so its
spans are no-ops. Unknown inner
nodes and older worker builds can yield a shallower tree. The measured Python
and Go rows used an in-memory exporter only. Backend classification and usage
readback in Langfuse and MLflow, timing overhead, and coverage outside the
scripted cases remain unmeasured. See
[coverage-matrix.json](../../spikes/llmops-trace-sinks/results/coverage-matrix.json)
`/notMeasured`.

## Verification

**Follow-up (a) — Trace brokered model calls for both families.** Instrument the
host model lease path in `adapter-pyodide` and `serveModel` in `adapter-go` with
`RunTrace` chat spans and validated per-response usage, parented to the segment
root, with no protocol change. Done when: in-memory tests show one span per
dispatched call with exact usage on invoke and stream, the existing Go tool
scenario records two model spans and one capability span with the golden
transcript intact, failures, cancellation and pauses settle once, default and
live-label text omission and the model text projection and size bound hold with
credential canaries, and Python outputs and public stream behavior are unchanged.

Implemented for the host path shared by LangGraph Python, ADK Python, DSPy
and Pydantic AI, and for the ADK Go host path. In-memory span tests exercise
LangGraph Python through a scripted Worker and ADK Go through both a scripted
Worker and the reference WASM. The Go `capability-tool` case preserves its
golden and records two `chat` spans with exact per-call usage and one
`execute_tool` span. An ADK Go transfer checks the treatment of framework-rendered
tool activity. The spike measurements predate this change. Backend readback
remains unmeasured.

**Follow-up (b) — Trace brokered LangGraph Python nodes.** Define how the host
detects lifecycle support (a boot-reply feature flag or a bridge version change)
and how the strict bridge parsers admit the new link field. Connect
content-free LangGraph task lifecycle signals in Pyodide to host `RunTrace` node
handles and link model spans to their exact step. Done when: in-memory tests show
timing and parentage, explicit correlation under concurrency, fallback to the
root for an older worker, stale and duplicate signals ignored, the node cap
enforced, and pauses, resumes, failures and cancellation settled once.

**Follow-up (c) — Trace brokered ADK Go agent steps.** Add compatible Go bridge
lifecycle notifications, rebuild the WASM glue and update its pin or checksum in
the loader, and define support detection as in (b). Done when: in-memory tests
show observed agent-step parenting of model spans, root fallback for an older
worker, concurrency, stale and duplicate signals, and settlement on pauses,
resumes, failures and cancellation.

Each follow-up can confirm emission with an in-memory exporter. Record separate
backend readback before claiming Langfuse or MLflow classification for either
family.
