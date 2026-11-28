# LangGraph JavaScript

<!-- galaxie:cite path="packages/adapter-langgraph/AGENTS.md" heading="Never" sha256="04f5e2c276679568d0e8c099de798f7e2b0f3520e8cabe0e026cae407d17144f" -->
Never construct an agent-held provider to bypass routing, depend on implicit
async context under the browser shim, or expose content/credentials in generated
errors or instrumentation. Do not import Node `AsyncLocalStorage` in the app's
browser executor.

<!-- galaxie:cite path="packages/adapter-langgraph/README.md" heading="Minimal model-free graph" sha256="debeebb4c12f6db427286c44d46b984ff5615c38551d2e11f622dc73cc2acba8" -->
<!-- galaxie:summary:start -->
Use native LangGraph through `@langchain/langgraph/web`, compile with
`host.langchain.checkpointer()`, and call `host.langchain.chatModel(role)`.
Pass the complete node config to model calls and `requestInteraction`, including
after an await. Keep the runtime alive until host teardown, then dispose it.
<!-- galaxie:summary:end -->

For capability calls pass node config and keep call order deterministic for
recovery. Put side effects after interrupts. Ask questions before fan-out or
serialize interrupting branches: parallel interrupts remain refused. Use explicit
`requestInteraction` gates instead of compiled static breakpoints; raw
`NodeInterrupt`/`GraphInterrupt` is not a supported resume replacement. Repeated
child-graph pauses, later-ordinal surfaces and repeated ID-less requests remain
refused. See the [adapter guidance](https://github.com/vinhnxv/galaxie/blob/main/packages/adapter-langgraph/AGENTS.md).

Use the [supported sequential shape with default node options and `compile({ checkpointer })`](https://github.com/vinhnxv/galaxie/blob/main/packages/adapter-langgraph/README.md#several-requests-in-one-node)
for several requests in one top-level node. Keep retried work in a later node,
rethrow the error in a catch when `isGraphInterrupt(error)` is true, and keep
`withFallbacks()` off asking calls.

Never re-invoke a question call within a task, including through `withRetry()` or
a try/catch retry loop, even for a single question and even if the catch rethrows
the pause. A retry can drop a new reject and apply an old approval.

Outside the several-requests shape, a `retryPolicy` on the node that makes the question call itself or the graph that holds it allows at most one question. Keep every retry policy off parent nodes and parent graphs that contain an asking node as a subgraph, even for a single question. A retry there runs the child graph's question calls again and can drop a new reject and apply an old approval. The spike did not measure a retry on a parent node or parent graph. See [retry limits](https://github.com/vinhnxv/galaxie/blob/main/packages/adapter-langgraph/README.md#keep-retries-out-of-asking-tasks).

Keep asking nodes, and every parent node that contains them as a subgraph, uncached, even for a single question. A shared cache can reuse an earlier session's answer without publishing the question. [D13](https://github.com/vinhnxv/galaxie/blob/main/spikes/replay-request-digest/README.md#probe-results) measured a directly asking node; the spike did not measure a cached parent node. See [Keep asking nodes uncached](https://github.com/vinhnxv/galaxie/blob/main/packages/adapter-langgraph/README.md#keep-asking-nodes-uncached).

Answers are unbound to the displayed request. On replay, a changed question at
the same call position receives the old answer. Keep question construction deterministic.
See [replay binding and the author-side check](https://github.com/vinhnxv/galaxie/blob/main/packages/adapter-langgraph/README.md#replay-binding-and-the-author-side-check).
