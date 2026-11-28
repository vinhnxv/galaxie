# Project status

On 2026-11-28, the scripted LangGraph.js replay binding spike records **alternative**. The tested envelope changed raw answers and exposed binding text to restored-data registration. The sidecar lost earlier bindings on reopen, including on null-input retry. The [author-side check](../packages/adapter-langgraph/README.md#replay-binding-and-the-author-side-check) refuses changed IDs before application use. Changed content under the same ID still receives the old answer. A skipped question can silently discard a reject, a raw call receives the unchecked submission, and a caught refusal, including default `ToolNode` error handling, can let work continue. Only a capability bound with `approval: 'confirm'` gates its write regardless of replay. A single-question refusal can leave the answer accepted, with each restore retrying and refusing it while the ID stays changed (D7). A refusal at the first replayed answer while answering a later question can restore it under the first ID, where dispatch returns `duplicate` (D2).

Several requests are supported only in the [sequential, deterministic shape with default node options and `compile({ checkpointer })`](../packages/adapter-langgraph/README.md#several-requests-in-one-node). Concurrent asking and swallowed pauses can apply an answer to an unshown question. Keep question calls out of in-task retry loops and wrappers, even for one question. Outside the several-requests shape, a `retryPolicy` on the node that makes the question call itself or the graph that holds it allows at most one question and can re-interrupt and end `unsupported` after an error following the replayed answer. Put retried work in a later node. Keep every retry policy off parent nodes and parent graphs that contain an asking node as a subgraph, even for a single question. A retry there runs the child graph's question calls again and can drop a new reject and apply an old approval. The spike did not measure a retry on a parent node or parent graph. See [retry limits](../packages/adapter-langgraph/README.md#keep-retries-out-of-asking-tasks). Keep asking nodes, and every parent node that contains them as a subgraph, uncached, even for a single question. A shared cache can reuse an earlier session's answer without publishing the question. [D13](../spikes/replay-request-digest/README.md#probe-results) measured a directly asking node; the spike did not measure a cached parent node. See [Keep asking nodes uncached](../packages/adapter-langgraph/README.md#keep-asking-nodes-uncached). An early plain error can also restore an unanswerable later question. See the [error and restore rules](../packages/adapter-langgraph/README.md#restoring-after-an-error).

[Proposed ADR-0034](adr/0034-surfaces-in-multi-pause-sets-and-later-ordinals.md) covers later-ordinal and multi-pause surfaces. The [LangGraph gap outcomes](unsupported.md#execution-and-langgraph) record the shipped limits. The replay binding spike measured scripted runs on Node with a reopened memory saver. Python, browsers and real models were outside that spike.

On 2026-11-18, the Pyodide adapter stops aborting its source-download signal
after successful reads. A chunked response in the generated LangGraph Python
gateway app reproduced `net::ERR_ABORTED` on `graph.py` in 11 of 40 instrumented
Chromium drives. Both Python bodies reached EOF before the adapter aborted the
signal, and the lesson still reached its question. Twenty-one ordinary local
clean-PATH tarball runs passed before the fix. A second controlled fixture
delivers EOF after the last bytes have been read. On Chromium 156 a fully read
`no-store` response was reported as cancelled even with live fetch signals, with
or without the adapter fix. On Chromium 158 the adapter abort alone did not
reproduce a failed request in that fixture, so there its test pins the live
signals directly. The LangGraph Python standalone drives, the Python starter
browser tests and the gateway conformance use Chromium 158 from Playwright Core
1.65.0. Which of the two causes produced the failures in CI is inferred from
these local runs: the CI log redacted the file name, and the stress fixture
that produced the 11 of 40 and 40 of 40 counts is not committed. The same
stress drive passed 40 of 40 runs with both changes. Ten clean-PATH
gateway runs and two browser-only runs also passed with npm and pnpm tarballs.
The adapter still cancels pending sibling downloads on failure and keeps the
deadline and host cancellation. The failed-request gate and ADR-0012 guarantees
are unchanged. See [Chromium issue 568852319](https://issues.chromium.org/issues/568852319).

On 2026-11-18, create tarball mode adds pnpm 11 workspace overrides and Yarn 4
resolutions. Bun and unknown managers fail before any write. The standalone
harness checks both managers' effective release-age policy and lockfile
resolutions. Local clean-PATH runs pass all eight pnpm combinations and Yarn
browser-only LangGraph.js. All ten `create-clean` jobs pass on PR #292. The
verification record includes the observed pnpm and Yarn preview and
compiled-server timings. Registry scaffold bytes and
composed workspace output match the previous implementation. ADR-0012
guarantees are unchanged. See the [standalone verification record](standalone-verification.md#pnpm-and-yarn-tarball-measurements-2026-11-18).

On 2026-11-18, the offline documentation check rejects literal span-attribute
writes that bypass the tracing inventories and checks source-link line fragments
and ranges against the target file. Temporary-copy tests detect removed guards;
the tracing guide identifies provider IDs as a host-owned set. No product runtime
behavior or ADR-0012 guarantee changes, and no live stack was run.

Core implements the gated root-span capture from
[ADR-0032](adr/0032-development-text-on-agent-root-spans.md) (`galaxie-d53.11`,
follow-up to `galaxie-d53.7`). AT-36 in-memory export on Node and headless
Chromium checks the exact string-message shape, live labels and destinations,
UTF-8 limits, segment settlement, credential omission and execution budgets.
The object-shaped measured scenario still omits root text. Existing child-span
behavior and the ADR-0012 guarantees are unchanged. Collector mapping, backend
request and response readback, exporter limits and evaluator behavior are
unmeasured for eligible root text. This change did not run the live stack.

Part (a) of [ADR-0033](adr/0033-brokered-node-and-model-spans.md) is implemented.
The shared Pyodide host path and the ADK Go host record `chat` spans for
brokered model calls. In-memory tests exercise LangGraph Python through a
scripted Worker and ADK Go through a scripted Worker and the reference WASM.
Both adapters offer model text only for the latest run the prepared executor
saw start on a session. Pyodide also requires a fresh session. The Go WASM
tests preserve text eligibility on a known resume, including with checkpoints,
and check omission after reload even when host policy admits `private-user`.
Python node spans, Go agent-step spans (`galaxie-d53.8`, `galaxie-d53.9`) and
backend readback remain follow-up work.

The tracing-sink spike's score, browser and coverage result writers now use its
local JSON serializer. Offline tests preserve all thirteen committed result
files' bytes, exercise the live-host exporter with a stub at both its default
and configured destinations, and verify tracing shutdown and temporary-directory
removal after a Pyodide preparation timeout. The local offline suite passes;
live collector/backend ingestion was not rerun.

The ADK Python retry test also covers a sibling model that emits its write before
branch failure while host approval remains pending. Attempt zero leaves one
succeeded receipt and invalidates that approval; retry reuses write one's receipt
and approves write two in the same Worker. Seven Node/Pyodide cases pass, and the
new variant passed repeated runs including under CPU load; receipt-replay and premature-approval
mutations fail. The new case does not run in Chromium. Hosted Workflow admission
and a reversed arrival with the sibling holding the shared tool lock remain
outside this case. Cancellation-path analysis and existing native cancellation
tests do not establish the CI-only `invalid` root cause; runtime behavior and
ADR-0012 guarantees are unchanged.

On 2026-11-17, Python starter prepack compares both local wheels' Python modules
with their repository sources and checks metadata-input hashes recorded by the
trusted wheel build. Older cache inventories require rebuilding; these hashes
establish input consistency, not independent metadata reproduction or authenticity.
The tarball excludes the build-only notices and sources modules. Distribution and
packing tests pass, and seven scratch mutations are detected. With one unchanged
wheel cache, all 41 artifact files and 61 published distribution files retain the
prior implementation's bytes. No live stack was run; ADR-0012 guarantees are
unchanged.

CI now runs only the four Python starter conformance files serially, followed by
the parallel `python-rest` remainder; Vitest inventory tests prove a disjoint,
complete partition across projects. Three intermittent tests retain every
assertion with explicit deadlines sized from local baseline and CPU-load
measurements and, for the rag-browser cases, the durations seen on the CI runner (about 68 s
against a former 60 s limit). The serial starter files take under a minute; the parallel
remainder still takes about 20 minutes, so the split is not shown to shorten the job. The host eviction case overrides the polling deadline separately
from its outer test timeout. These are scripted-model checks, not live-stack
evidence; product runtime behavior and ADR-0012 guarantees are unchanged.

On 2026-11-17, the offline documentation check compares the tracing attribute
table with core's metadata allowlist and development-text key type through the
installed TypeScript 6 parser. It rejects missing and unknown keys, names the
affected key or row, and refuses empty or unsupported source inventories.
Temporary-copy tests cover both directions of drift and exclude span names,
symbol descriptions and value examples. The guide now includes the three
development-text keys and attribute-cardinality guidance. The
[executor adapter author guide](guides/executor-adapters.md) maps thirteen
obligations to core contracts, existing conformance coverage and governing ADRs,
with LangGraph as the checked implementation. These changes add no runtime
behavior or live-stack evidence; ADR-0012 guarantees are unchanged.

On 2026-11-17, deterministic ADK Python retry coverage holds a sibling model reply
until the next attempt: the first attempt leaves one succeeded write receipt,
and retry reuses it before dispatching the sibling write once in the same Worker.
Binding run IDs attribute each write to its expected attempt.
The oracle follows the [core journal contract](system-design.md#83-a-capability-call);
50 consecutive runs pass and a scratch receipt-reuse mutation repeats write 1 and
fails the test. MCP Node tests cover the opening SSE parent across later runs
sharing a session and trace context across a 404 reconnect within one invocation,
then its removal after settlement. The Node/Chromium trace conformance case groups
requests by method and controlled boundaries instead of SDK request positions.
Six MCP scratch mutations are detected; an extra-listing control still passes.
The 404 test relies on core's suppression after the span ends; the queued-refresh
tests pin the session layer. The ADK case covers Node and Pyodide with one fixed
write arrival order and the prebuilt galaxie wheel, and it does not cover a sibling
tool call that is emitted but not yet dispatched.
Product behavior and ADR-0012 guarantees are unchanged. No live stack or real
model was run; the CI-only ADK `invalid` root cause remains unproven.

On 2026-11-17, the Go starter binds wasm, glue and NOTICE consumption to the exact
verified buffers, includes NOTICE metadata in its manifest, checks unchanged-source
cache hits against the manifest and rejects local replacements outside its hashed
inputs. Edited-source cache sidecars remain consistency checks in a trusted local
workspace. Node tests cover tampering, changed files during reads, replacement paths
and offline-vet skip boundaries; twenty scratch mutations are detected. Both
clean-PATH npm tarball kinds pass with scripted models, and their emitted build
files are byte-identical to builds using the prior framework configuration. See
the [hardening record](standalone-verification.md#go-starter-hardening-2026-11-17).
No live stack or real model was run; ADR-0012 guarantees are unchanged.

On 2026-11-17, thirteen public packages are prepared for the 0.2.0 lockstep
release: `ui-protocol`, `core`, `adapter-kit`, `adapter-langgraph`, `models`,
`storage-indexeddb`, `react`, `adapter-pyodide`, `adapter-adk`, `adapter-go`,
`starter-go`, `starter-python` and `create`. The seven launch packages remain
published at 0.1.0; 0.2.0 is not yet published. `eslint-plugin` and `tools-mcp`
remain private. [Release guidance](releasing.md) defines dependency-first order,
coordinated version locations and upgrading all galaxie pins together; generated
projects retain `^0.2.0` caret ranges and APIs may change in a 0.x minor release.
Create prepack now includes templates and the skill, resolves packaged assets
before checkout sources and cleans copied assets after packing. The pack test
inspects thirteen tarballs for matching versions, exact internal dependencies,
exports, licenses and notices. The isolated packed-create test runs help and a
byte-identical scaffold with only Node outside the checkout. Repository
`create-clean` CI covers all eight npm tarball kind/framework combinations on
Ubuntu Node 24 plus both LangGraph.js kinds on Node 22; local standalone runs
cover mock answers, generated checks and CSP mutation rejections. See the
[verification record](standalone-verification.md#release-preparation-2026-11-17).
Size budgets grow from 16 to 27 JavaScript export entries. Six existing entries
reset their 10 percent margins over growth already on main: `adapter-kit/.`,
`adapter-langgraph/.`, `core/.`, `core/config`, `models/transformers/worker` and
`storage-indexeddb/.`. Bundles exclude bare imports; these limits are own-code
regression guards, not application download measurements. The dependency-license
gate adds an explicit MPL-2.0 exception for unmodified registry `pyodide`, a
file-level weak-copyleft dependency. It does not replace human review of its
notices, certifi/orjson MPL-2.0 texts or the limited same-name ormsgpack stand-in's
unconfirmed license and serializer compatibility. The whole release waits for
the maintainer's recorded Python redistribution review. Direct registry users
of adapter-pyodide still need to arrange vendored cryptography wheel delivery;
generated LangGraph Python projects receive their wheels from starter-python.
Registry installs of 0.2.0 await publication. Devices, real models, pnpm/yarn
tarball mode and non-Linux CI remain unverified by this release preparation.
Nothing is published; ADR-0012 guarantees are unchanged.

On 2026-11-17, the private [Next.js App Router example](../examples/nextjs-app-router/README.md)
and [guide](guides/nextjs.md) add client-only LangGraph.js and ADK JS mock agents
on Next 16.4.6. Chromium tests cover webpack production and Turbopack development,
server HTML/bundle boundaries, request-unique inline-script nonces, the exact
enforcing CSP and the measured `nextjs#bundler` Trusted Types allowlist, rejected
plain script/Worker URL strings, a same-origin policy-bearing ping Worker,
template-copy drift and unchanged Git status after runs. Both production routes
answer with zero policy violations and page errors. Dev sends only report-only
CSP, with a dev-only eval allowance; it does not establish enforcement. The
[skill reference](../skills/galaxie/references/nextjs.md) ships through the existing
generic copy path, with absolute guide anchors checked locally. Other Next
versions, Firefox and Safari/WebKit, real models and device behavior, Go and Python
in Next, hosted deployment platforms and Turbopack production remain unmeasured.
Turbopack production does not meet the documented Trusted Types obligation
([upstream issue](https://github.com/vercel/next.js/issues/101261)). Installing
packages or the skill into an independent Next app and agent consumption remain
unmeasured. Nothing is published; ADR-0012 guarantees are unchanged.

On 2026-11-17, `create-clean` CI adds npm tarball verification for all eight
private create kind/framework combinations on Ubuntu 24.04 with Node 24, plus
both LangGraph JavaScript kinds on Node 22. Generated-project processes use an
asserted clean PATH without Go, Python or uv; each project has a 10-minute
scaffold-to-mock-answer budget. Offline tests cover PATH refusal, the budget
breach, ADK Go edited-source refusal, scope selection and workflow structure.
Local macOS browser-only runs reach the mock answer in 13,277 ms for LangGraph
JavaScript and 13,108 ms for ADK Go; Linux CI timings are pending the first PR
run. See the [clean-environment record](standalone-verification.md#clean-environment-ci).
That initial npm matrix did not measure other package managers, registry mode,
Windows, macOS CI, Node versions outside 22 and 24, or real model providers. Nothing is published; ADR-0012 guarantees are unchanged.

On 2026-11-16, all eight private create kind/framework combinations gain versioned
coding-agent guidance from [one skill source](../skills/galaxie/README.md).
Node tests verify eight rendered `AGENTS.md` goldens under 8192 bytes, the exact
`CLAUDE.md` import, identical real-file skill copies, collisions and preservation
of existing instruction bytes. Citation-body hashes and unsupported-claim checks
are enforced by `check:docs`; removed headings and changed rules are rejection
controls. The standalone installer copies only the skill and references after an
exact core-version gate. Scratch-app tests verify unchanged instruction bytes,
source-identical copies, no-write version refusals, replacement and symlink
refusals without network access. A one-off comparison against main in project and
workspace-test modes (recorded in PR #276, pinned by no standing test) found every
pre-existing generated byte and mode retained, including CSP and Trusted Types. Agents consuming the skill, release-tag installation,
Windows, Node below 22.18 and skill installation into a Next.js app are unmeasured; no installer release tag
exists yet. pnpm/yarn installs are irrelevant to the file-copy installer.
Nothing is published by this change; ADR-0012 guarantees are unchanged.

On 2026-11-16, the private `@galaxie-ai/starter-python` package adds offline packing
of the adapter's derived LangGraph wheel lane plus the two prepared local wheels.
Node conformance covers version/dependency boundaries, exact wheel inventories,
byte and SHA-256 refusals, runtime hashes, notices and distribution tampering.
Notices flag certifi/orjson MPL-2.0 and the limited same-name ormsgpack stand-in,
whose license is to be confirmed by the maintainer and whose serializer compatibility
is unverified. Local-wheel reproducibility and bridge-version binding are not
established. Both create kinds now compose the LangGraph Python overlay with
raw agent sources, pinned Pyodide runtime assets and independently adapter-bound
wheel checks. CLI, tarball, source-path and CSP/profile mutation tests cover the
registration; existing generated outputs match main except the shared baseline
dependency binding and two gateway static MIME entries for `.mjs` and `.wasm`.
Browser-only Chromium acceptance answers from the mock with
Python and uv absent from PATH, reflects a Python source edit after rebuild,
rejects missing/corrupt wheels by filename, and retains the same pending question
and session key across reload. Page and Worker headers retain the pinned CSP;
the happy paths report no CSP/Trusted Types violations, external requests or
errors. The Worker bootstrap surfaces a denied wasm compilation before Pyodide
can leave startup pending. Gateway Chromium acceptance answers with the Python
agent's system prompt set, checks the browser request has only the user message
and retains `metadata.promptId`, and verifies production stays unavailable without
an upstream. Both kinds pass the real-network npm tarball harness on Node 24.15.0,
npm 12.2.2 and Chromium 156.0.8078.4 with Python and uv absent from PATH. Generated
checks and both CSP mutation controls pass; gateway also passes its compiled-server
503 drive and session probes. See the [measurement record](standalone-verification.md).
Packing also refuses a cached galaxie wheel whose Python modules differ from `python/galaxie/src` (`.py` files only; the stand-in wheel and non-Python content are not compared), and plain `vite dev` rescans `python/agent` when its files change.
Startup time and other browser engines are unmeasured.
The package stays unpublished and outside the launch inventory and
size budgets; ADR-0012 guarantees are unchanged. See the [package limits](../packages/starter-python/README.md).

On 2026-11-16, the private `@galaxie-ai/starter-go` artifact package and the
ADK Go overlays for both kinds add a prebuilt mock-backed agent. The pack step ships
one template source tree's wasm, verified Go glue, module source, manifest and
license notices. Node conformance covers reproducible builds, shared source
identity, integrity checks and cache/prebuilt/local-build precedence. Editing the
agent requires Go 1.27.3 on PATH; initial builds use the prebuilt artifact when the
source matches. The overlay uses the existing ADK Go CSP form and a shared
allowlisted Worker policy. Existing JavaScript headers and ADR-0012 guarantees
are unchanged. The package stays private, unpublished and outside the seven
launch packages and size budgets. See the [verification record](standalone-verification.md)
for Chromium acceptance, real install measurements and remaining limits. Gateway
workspace tests cover the same agent through a loopback upstream, unchanged
server assertions and browser request projection without agent system/developer
messages. Its Go header equals the existing recipe mock header exactly.

On 2026-11-16, the private create CLI gains an ADK JavaScript framework overlay for
both browser-only and gateway starters. Offline Node and Chromium tests cover the
scripted long-running question, validated answer, text-only closing reply, custom
agent refusal, built-app reload with IndexedDB, exact pins, tarball resolution and
CSP/Trusted Types mutation controls. The seven-package launch inventory stays
unchanged; ADK tarball runs additionally pack the private adapter. All four ADK
tarball cases and eight LangGraph registry/tarball cases pass on Node 22.23.5 and
24.15.0 with npm 12.2.2. Generated ADK pnpm projects deny the four measured
dependency build scripts; a fresh plain pnpm 11.21.0 install passes, and an offline
fixture control proves its script never runs. See the [measurement record](standalone-verification.md)
for real install outcomes and the unmeasured cases. No adapter/core runtime source
changed. ADR-0012 guarantees are unchanged.

On 2026-11-16, the gateway starter gains an in-process dev/preview mock when both
upstream variables are empty. Successful mock replies show a fixed status; partial
configuration and the compiled production entry retain 503 without an upstream.
The host drops agent-authored system/developer messages while direct gateway
requests with those roles remain refused. Offline tests cover JSON/SSE, quotas,
real-client message projection and the source/compiled production boundary. The
four-row Node 22/24 registry/tarball measurement first found a preview
request-abort diagnostic; after the transport correction and the review
follow-ups it passes in all four rows. See the [record](standalone-verification.md#gateway-mock-measurement-2026-11-16).
Real-provider behavior, devices, latency and memory use remain unmeasured.
ADR-0031 stays Proposed; ADR-0012 guarantees are unchanged.

On 2026-11-16, the private, unpublished
[`@galaxie-ai/create`](../packages/create/README.md) composes browser-only and gateway
LangGraph.js starters from base, kind and framework layers. Offline tests cover
deterministic merging, path and collision rejection, instruction-file preservation,
exclusive writes, CLI choices, install policy and npm tarball specifications.
Root compiler/test commands regenerate ignored composed projects; the ported Node
and Chromium tests pass against them, and CSP source hashes match the old starters.
Generated `check` commands pin emitted CSP and Trusted Types, with mutation controls
for loosened directives and removed header emission. The standalone harness now
scaffolds through the CLI and gates on those checks. Before the gateway mock, all eight registry/tarball
cases on Node 22.23.5 and 24.15.0 pass with npm 12.2.2, including single-copy
tarball checks, mutation rejections and mock/unavailable Chromium drives; see
the [verification record](standalone-verification.md). At that point tarball
mode supported only npm, and Windows automatic installation was skipped. Layers stay in this
checkout; publication and project-mode CI remain follow-up work.
ADR-0031 stays Proposed; ADR-0012 guarantees are unchanged.

On 2026-11-16, `@galaxie-ai/adapter-pyodide`, `@galaxie-ai/adapter-adk` and
`@galaxie-ai/adapter-go` gain metadata and root license files, with offline and
tarball tests covering package contents, exports, versions and private status.
They remain private and unpublished at `0.0.0`, outside launch lists and size
budgets; this change publishes nothing and leaves the seven-package
launch list unchanged. Python's `@galaxie-ai/adapter-pyodide/runtime-files` subpath
exposes the Worker's unchanged runtime and wheel inventories. Its vendored
`cryptography` wheel URL remains repo-relative and needs a delivery decision
before publication. The three adapters inherit the starters' `>=22.22.2` Node
floor as a consistent declaration, not a measurement of these adapters. See
[release promotion work](releasing.md#prepared-adapters).
ADR-0031 stays Proposed; runtime behavior and ADR-0012 guarantees are unchanged.

On 2026-11-15, the [standalone verification harness](standalone-verification.md)
installs both starters outside this workspace from the public npm registry and
packed workspace tarballs on Node 22.23.5 and 24.15.0. All eight cases pass builds,
source checks and Chromium drives; hybrid also compiles and drives its Node server.
Both starters now declare their own compiler/type tooling and Node floor. Those
recorded tests
used the local mock or fixed gateway-unavailable state, with no real model or
upstream; the gateway preview now uses the dev/preview mock described above. The
network matrix stays a manual release check; `pnpm check` runs
offline harness controls. ADR-0031 stays Proposed; ADR-0012 guarantees are unchanged.

On 2026-11-15, [host-remote](../examples/host-remote/README.md) adopts a bundled
[host configuration document](../examples/host-remote/galaxie.config.json) for HTTP
capabilities, model descriptors, role routes and its quiz endpoint. Host code
retains headers, session renewal, the placeholder credential, consent and browser
feedback. Node parity tests compare hand-built policies, requests and routing,
validate the shipped file against the tutor definition with stub hooks, and check
fixed error codes and paths for renamed capabilities and unknown hooks. A real
loopback proxy records a model-name change made only in a cloned document. The
unchanged host tests exercise the browser loop on random ports under the existing
CSP; AT-05 reads the remote bindings from the imported file. The new
[guide](guides/host-configuration.md) covers trust, hooks, builders and editor
validation. Real-host integration and consumer-bundle measurements remain
unmeasured; the example build size is a local demonstration, not a size gate.
[ADR-0031](adr/0031-declarative-host-configuration.md) stays Proposed, runtime
fetching remains an open review question, and ADR-0012 guarantees are unchanged.

On 2026-11-15, `buildMcpServers` in `@galaxie-ai/tools-mcp` builds pinned bindings
and host-owned servers from core's validated host configuration. Mock unit tests
cover construction failures, rollback, immutable snapshots and value-free errors;
loopback fake-endpoint tests compare hand-built policies, principal tokens,
runtime dispatch, trace propagation, text results, limits and local close behavior.
Dependency tests restrict the core/config import to the builder and its emitted
files. Real hosts, real MCP servers and consumer-bundle size with Zod behind the
tools-mcp root export remain unmeasured. Host-remote adoption and the guide remain
planned. [ADR-0031](adr/0031-declarative-host-configuration.md) stays Proposed;
ADR-0012 guarantees are unchanged.

On 2026-11-15, `@galaxie-ai/core/config` adds a strict host wiring document,
pure definition-bound validation, HTTP bindings, model routing, endpoint options
and separate runtime limits. Named hooks retain credentials and executable code
in the host; validation invokes none. Unit and Node conformance tests use mock
executors and injected fetch to compare hand-wired tutor requests, approval,
URL/descriptor refusals, immutable snapshots and fixed errors. Schema regeneration,
dependency boundaries, package contents and own-code size budgets are checked by
`pnpm check`; the main-entry budget is unchanged. Real hosts,
host-remote adoption and size in a real consumer bundle remain unmeasured.
[ADR-0031](adr/0031-declarative-host-configuration.md) stays Proposed; its delivery
and trust questions remain open, and ADR-0012 guarantees are unchanged.

On 2026-11-15, the [tracing guide](guides/tracing.md#forward-from-the-collector-to-langfuse)
records measured self-hosted Langfuse 4.80.0 and
[MLflow 3.18.0](guides/tracing.md#forward-from-the-collector-to-mlflow) workflows
through a fan-out collector: Node and Chromium export, host feedback scores,
sessions, deterministic evaluation and JavaScript executor span coverage. The
[spike results and version tables](../spikes/llmops-trace-sinks/README.md#measured-result-and-limits)
are demonstrations on one maintainer machine, outside root CI. They predate
core's gated root text and the host-side `chat` spans for Pyodide and ADK Go.
In-memory tests cover LangGraph Python and ADK Go model dispatches, usage and
settlement. Python node and Go agent-step spans remain follow-ups, and backend
readback of brokered model spans is unmeasured. Cloud and other Langfuse majors, other MLflow
versions, delivery guarantees, capacity, UI views, real models/devices, other
executors and Firefox/WebKit trace ingestion remain unmeasured. The guide records
[browser teardown and authorization limits](guides/tracing.md#register-a-browser-exporter-in-the-host)
and [responsible use](guides/tracing.md#use-langfuse-and-mlflow-responsibly).

On 2026-11-14, several strict four-field interaction requests in one top-level
LangGraph node gained checkpoint-derived ordinal IDs: the first raw ID is
preserved, later questions use `<raw>:1`, `<raw>:2`, and resumes route to the raw
engine key after pending-ID validation. The new `interrupt-twice` case matches
native Node, galaxie Node and Chromium with zero differences and one new golden.
Recovery covers both answers in six crash windows under `sync`, `async` and `exit`,
with cloned savers returning reversed writes. Chromium closes and reopens
IndexedDB at ordinals zero and one under all three modes. Restored values register
before publication or replay; stale completed-task writes cannot publish a phantom
third question. In `exit` mode those final writes are not yet persisted before the
final checkpoint, so the second pause remains. Core, existing goldens, the matrix
and unrelated locks are unchanged. Parallel interrupts, repeated child pauses,
later-ordinal surfaces and ID-less repeats remain refused. Several questions
require the [supported sequential shape with default node options and `compile({ checkpointer })`](../packages/adapter-langgraph/README.md#several-requests-in-one-node).
See the [errored-task rules](../packages/adapter-langgraph/README.md#restoring-after-an-error)
and [conformance evidence](../tests/conformance/README.md#several-requests-in-one-node).
Request-digest binding was unmeasured at the time. See the
[2026-11-28 replay binding measurement](adr/0030-several-engine-pauses-published-one-at-a-time.md#replay-binding-spike-2026-11-28).
Loop revisits, real models and Python remain unmeasured.

On 2026-11-14, the [LangGraph Python tool-call measurements](adr/0018-python-agents-through-pyodide.md#langgraph-python-tool-call-measurements-2026-11-14)
normalize `bind_tools` and default structured-output refusal to fixed `unsupported`,
still catchable as `NotImplementedError`. Ordinary author tools over checked text
retain labels, budgets and host confirmation with `tool=True`; explicit handlers
can swallow host failures. Schema and binding failures share `invalid`, so that
code cannot become schema-only model text. Text-protocol page reload passes both
replay modes on local Chromium, Firefox and WebKit. Streaming metadata exposes
native Python/JavaScript merge differences; Chromium reproduces fresh replayed
read IDs and missing recovery after abrupt loss before a tool checkpoint. The
helper remains refused; only the binding refusal changes production source.
Existing goldens, locks, matrix entries and assertions remain unchanged. Models
are scripted; real-model behavior remains unmeasured.

On 2026-11-14, the [resumed ADK Workflow and AgentTool assessment](adr/0020-google-adk-through-an-adapter.md#measured-outcome-2026-11-14)
records **REFUSED** for all three tracks. Python AgentTool initially passed the
sampled native, Node live/restored and Chromium cases, but final review exposes
an injected `transfer_to_agent` name collision accepted at prepare. Python
Workflow fails completed graph restore and its tree replacement fails exact
request parity. Go AgentTool repeats completed-restore IDs and defers wasm
refusal until start; Go V1 was not built because the permitted seam lacks per-tool
confirmation metadata. Go Workflow's absence walk passes again. All candidate
source, flags, shipping cases and registrations were removed by their own commits'
reverts. Native facts, refusal/replacement tests and independent counterexamples
remain. Production source, existing goldens, matrix entries, locks and assertions are
unchanged; matrices gain refusal facts only. No subgraphs or ADR-0012 control
changes. Historical Python candidate Chromium runs do not establish admission;
Firefox, WebKit, real models and devices remain unmeasured for these shapes.

On 2026-11-13, local scripted [ADK engine measurements](../tests/conformance/README.md#adk-engine-measurements)
pass on Chromium 156.0.8078.4, Firefox 157.0 and WebKit 27.2: all six Python
`confirm-beside-*` cases match their existing goldens live and across real page
reloads (16 tests per engine), and six new Go identity trees, including nested
last-child approval, match their new native oracle (12 tests per engine). Go's
durable pause reopens IndexedDB with a new Worker in the same page; page reload
is unmeasured. The native Go revision pins unique-name authors/branches and three
construction refusals. The reference module is 30,121,430 bytes, within existing
limits. All positive paths retain strict CSP with no external requests or page
violations. Shipped runtime source, existing goldens, matrices and locks stay
unchanged; `subgraphs` stays false. The old 23-script Go lane on Firefox/WebKit,
Linux CI engine results, real models and real devices remain unmeasured.

On 2026-11-13, five new DSPy [runtime optimizer and retrieval goldens](../tests/conformance/README.md#dspy-golden-runtime-optimizer-and-retrieval-cases)
pass independent native recording and Node Pyodide replay. Rebound runtime
LabeledFewShot, its two-stage replay frontier and host-bound `docs.search@1`
pass on local Chromium 156.0.8078.4, Firefox 157.0 and WebKit 27.2, including
real IndexedDB page reloads. Both reused `pe-retrieve-*` browser probes now pass
with a Python-side fetch recorder under the unchanged strict CSP. Local RM has
zero attempts; ColBERT records one rejected `127.0.0.1:9` attempt per browser,
ending `executor_error` with zero bridge requests. The failure registry is empty.
Five new [runtime provider-LM refusal cases](../tests/conformance/README.md#dspy-runtime-constructed-provider-lm-refusal)
end fixed `unsupported` with zero requests and zero attempts on native, Node and
all three browsers. The call-time guard covers non-`GalaxieLM` BaseLM entries,
including in-process engines and caught errors. Trusted code can still bypass
those entries; Worker egress policy is not decided here, decision 9 unchanged.
All runs use scripted models; real services and real models remain unmeasured.
Existing goldens, matrices, fixtures and locks are unchanged.

On 2026-11-13, local scripted DSPy engine measurements add WebKit binding and
legacy re-pause evidence, Chromium legacy re-pause evidence, thread-pool probes
on all three engines and Firefox/WebKit live fan-out goldens. WebKit reload
passes; a same-day follow-up also passes all nine Firefox reload scenarios with
the unchanged CSP-header equality assertions. Vite preview omitted the header
on HTTP 304 responses before applying configured headers; the test harness now
sets it earlier, with a wire-level 200/304 regression test. Full local reruns
pass 11 Chromium, 22 Firefox and 22 WebKit tests with no CSP-header mismatches;
the DSPy failure registry was empty before the golden measurements above.
Production hosting uses generated `_headers`.
Native and Node tests pin absolute
effect scopes and journal order; native tests pin the first recorded terminal
failure code. The historical offline DSPy 3.2.1 overlay imports but cannot collect the native
suites because `dspy.lm15` is absent; the [fresh native version measurement](../tests/conformance/README.md#dspy-other-version-and-real-model-measurement-2026-11-14)
confirms collection fails on 3.2.1, finds DSPy 3.5.0 diverges (it removed the
messages-style LM call) and passes on the pinned 3.4.1 control; Worker and browser
lanes for other versions stay unmeasured. Real models remain unmeasured: no model
access in this environment. This changes tests and docs only. See the
[per-engine measurements and limits](../tests/conformance/README.md#dspy-engine-measurements).

On 2026-11-13, the [ADK request-input guide](guides/adk-request-input.md) and
[models-and-tools guide](guides/adk-models-and-tools.md) add test-checked author
examples without runtime changes. A Node equality test ties every executable
code block to its test-owned source. Scripted JavaScript examples run on Node
and headless Chromium; Python input, restore, models, toolsets and planner
examples run on CPython; Go model and toolset snippets run natively on pinned
Go 1.27.3. These examples add no Python Worker or Go wasm scenario. Firefox,
WebKit, real models and devices remain unmeasured for the guides.

On 2026-11-13, the LangGraph Python execution-identity rerun records **refused**.
Scripted native CPython and Node Pyodide probes establish a driver-installed
test-local scope that preserves terminal codes through explicit tool handlers,
including silent graph completion. Replayed reads receive fresh effect IDs;
abrupt loss after a succeeded write receipt but before its tool checkpoint has
no public core step-retry path. A previously parked confirmation can also invoke
a sibling write after the latch. No production helper ships. The text-protocol
replacement and its measured paused recovery remain available; existing goldens,
matrices, case lists and locks are unchanged. New Chromium identity/reload,
Firefox, WebKit, real models, other versions and other executors are unmeasured.
See the [registered rule, gates and limits](adr/0018-python-agents-through-pyodide.md#execution-identity-rerun-2026-11-13).

On 2026-11-13, the DSPy branch task-identity guard attempt records **refused**.
Scripted CPython probes preserve the calling task for sequential Predict,
ReAct/tool, `wait_for` and `timeout` calls. A first-caller guard lets one write
run before refusal; reversing arrival on retry ends `unrecoverable`. Capturing
the branch task blocks that write but falsely refuses a supported sequential
helper task, so production source stays unchanged. Residue probes record one
parked author child with no further dispatch. Node Pyodide adds fewer-calls
divergence evidence with one poison row and no redispatch. Root guards, Worker
task identities, ReAct replay, Chromium divergence reload, Firefox, WebKit and
real models remain unmeasured. Existing goldens, fixtures, matrices and locks
are unchanged. The 2026-11-14 follow-up accepts the overlap limit with a per-branch
`asyncio.Lock` recipe: native and Node Pyodide preserve marks and checkpoint bytes
under reversed completion timing, replay without redispatch and accept one awaited
helper task. A test-local owner candidate refuses the second entry before its
dispatch but may already have dispatched the first model; no branch handle ships.
Unguarded calls retain arrival-order divergence. See the
[guard refusal evidence](../tests/conformance/README.md#branch-task-identity-guard-refusal)
and [lock recipe decision](../tests/conformance/README.md#dspy-schema-output-and-branch-handle-decision).

On 2026-11-13, `galaxie.dspy.branches` ships keyed async fan-out with deterministic
branch scopes and journal bytes. Scripted CPython and Node Pyodide tests cover
reversed arrival, silent replay, receipt reuse after Worker loss, malformed
records and divergence with one compact poison checkpoint. Native tests also
cover real/inlined thread hops, frozen legacy bytes and the actual old reader.
Three new live goldens match on Node and headless Chromium; a fresh Chromium page
and Worker reopen IndexedDB and replay the joined group without redispatch.
Thread-pool fan-out, branch pauses, nested groups and streaming remain refused.
Code outside journaled calls must be deterministic. Later local
[engine measurements](../tests/conformance/README.md#dspy-engine-measurements)
add Firefox/WebKit live evidence, WebKit reload and a Firefox reload finding.
Chromium divergence reload, real models and ReAct branches remain unmeasured;
the other-version attempt could not collect tests. Existing goldens,
fixture/matrix entries and locks are unchanged.
See the [shipped helper evidence and limits](../tests/conformance/README.md#shipped-async-branch-helper).

On 2026-11-13, the DSPy async branch-helper shipping attempt records **refused**.
Native replay detects changed branch identity before further model or capability
requests, but the existing driver then commits an unrecoverable checkpoint marker.
The required unchanged-row outcome conflicts with that deliberate retry protection.
The helper was withdrawn; production source and existing goldens, matrices and
locks are unchanged. Sequential `await module.acall(...)` remains the supported
alternative. See the [refusal evidence and limits](../tests/conformance/README.md#async-branch-helper-shipping-refusal).

On 2026-11-13, the DSPy divergence-persistence decision accepts the existing
compact poison checkpoint after runtime replay divergence and revises the gate
for a later helper. Native sequential and branch tests and Node Pyodide branch
tests pin unchanged earlier records, zero further requests, one appended marker
and refused later restores. Restore-time refusals still write no row. The helper
remains unshipped; a retry is separately scoped. No production source or existing
golden, matrix or lock changed. See the [decision and limits](../tests/conformance/README.md#divergence-persistence-decision).

On 2026-11-13, the DSPy repeated-marker bound is **supported** in the driver.
Pre-change native repeats produced four markers, and a missed public path on the
original instance produced checkpoint counts 2, 3, 4 after poison and two starts.
The stored-status guard now retains one native marker and unchanged rows on
public retries; failed first-marker commits still retry and commit once. Adopted
starts reject `invalid`, while poisoned restore and original-instance starts
remain fixed `unrecoverable`. New real IndexedDB reload probes pass
both variants on Chromium 156.0.8078.4, Firefox 157.0 and WebKit 27.2 with zero
traffic after divergence and unchanged CSP. Original-instance retry probes also
retain the first poison without new rows. See the
[engine probes and measured limits](../tests/conformance/README.md#dspy-poison-marker-bound-and-divergence-engine-probes).

On 2026-11-12, the LangGraph Python tool-call replies spike records **alternative**
for binding/replies, streaming, confirmed writes, the safety floor and durable
replay, and **refused** for neighbouring binding/message shapes: scripted CPython
tests compare the text-protocol replacement with native tool-call loops, while
Node Pyodide adds one confirmed host write across restore/replay, budget termination
and private-result destination refusal; the test-local helper fails
swallowed-terminal-code containment in both lanes.
No production source or existing golden/lock changed; new Chromium reload,
Firefox, WebKit and real-model probes remain unmeasured. See the
[record and limits](adr/0018-python-agents-through-pyodide.md#langgraph-python-tool-call-replies-spike-2026-11).

On 2026-11-11, the DSPy provider spike records provider-string LMs **alternative**,
native provider schema output **alternative**, embeddings **refused** and service
retrievers **alternative**. Native CPython and Node Pyodide cover `pe-lm-*`,
`pe-schema-*`, `pe-embed-*` and `pe-retrieve-*` with scripted models on DSPy 3.4.1,
CPython 3.14.5, Node 24.15.0 and Pyodide 314.0.7. The 2026-11-13 follow-up refuses
runtime-created provider LM calls with fixed `unsupported` before engine execution,
with zero bridge requests or egress attempts on native, Node and all three browsers.
Use host-mapped `GalaxieLM` roles. Typed signatures match plain
DSPy without provider constraints by default; an invalid typed reply fails after one
request. The 2026-11-14 follow-up supports opt-in
`GalaxieLM(role, schema_output=True)`: JSONAdapter and explicit pydantic response
models send the schema through the existing structured-output router feature.
Open mappings, tools beside a schema and schema streaming stay refused; a route
without the feature fails before the provider. Native and Node gates cover exact
schema forwarding, no retry, restored replay and changed-schema divergence; the
[new evidence table](../tests/conformance/README.md#dspy-schema-output-and-branch-handle-decision)
records browser lanes and limits. The mock ignores the schema; real-provider
constraint enforcement remains unmeasured.
The host-bound RAG retrieval replacement now has the new golden evidence above. ColBERT records
zero Node fetch attempts locally on macOS and one rejected loopback fetch in
Ubuntu CI (Node 24.22.2; CPython 3.14.6 references), with the same fixed failure
and zero bridge requests. The exact
transport difference is unmeasured; a Worker egress decision remains follow-up
work under ADR-0018 decision 9. The Worker has `requests` but no `httpx`, `openai`,
`litellm`, `numpy` or `faiss`. No core contract, existing golden, matrix or lock
changed in that initial spike.
The follow-up changes Python LM entry guards and test instrumentation; its
browser retrieval outcomes are recorded above. Other new browser
provider probes, real services and the other
[unmeasured shapes and predictions](../tests/conformance/README.md#dspy-provider-strings-schema-output-embeddings-and-retrievers-spike)
remain unmeasured. See the [author recipes](../packages/adapter-pyodide/README.md#provider-strings-schema-output-embeddings-and-retrievers).

On 2026-11-11, the DSPy sync/runtime optimizer spike records sync entry points
**refused**, model-calling runtime optimizers **alternative** through offline JSON
state, and rebound runtime `LabeledFewShot` **supported** in the measured shapes.
`rt-sync-*` refusals and `rt-opt-bootstrap`/`mipro`/`copro` end `unsupported`
without requests in native CPython and Node Pyodide; `rt-opt-gepa` is
`unsupported` natively and `executor_error` in the Worker without `gepa`.
`rt-opt-labeled` and `rt-opt-labeled-two-stage` match native output, payloads,
seeded demos and replay without redispatch; omitting the rebind ends
`executor_error`. All measured shapes leave no tasks or post-termination requests.
Evidence uses DSPy 3.4.1, CPython 3.14.5, Node 24.15.0 and Pyodide 314.0.7;
no shipped source or core contract changed. The two rebound runtime goldens now
have the browser measurements above. Other Chromium, Firefox, WebKit runtime
probes, real models, other DSPy versions,
KNNFewShot/Ensemble/SIMBA/BetterTogether/fine-tuning optimizers and optimizers
given an in-Worker plain `dspy.LM` remain unmeasured. See the
[predictions and observations](../tests/conformance/README.md#dspy-sync-entry-points-and-runtime-optimizers-spike)
and [offline recipe](../packages/adapter-pyodide/README.md#runtime-optimizers-and-the-offline-recipe).

On 2026-11-14, offline COPRO, GEPA and MIPROv2 state records **SUPPORTED-OFFLINE**
with the unchanged JSON save/load/rebind recipe. Scripted real optimizers produce
changed instructions; COPRO also changes an inert prefix and MIPROv2 saves an
augmented demo. Native CPython, Node Pyodide and headless Chromium match independent
goldens. The Worker has no gepa, optuna, numpy or litellm. MIPROv2 re-derivation
passes in a separate local optimizers dependency-group environment; default CI
verifies loading and goldens and skips that re-derivation. No runtime source or
ADR-0012 control changes; Firefox, WebKit and real-model quality remain unmeasured
for these states. See the [gate record](adr/0018-python-agents-through-pyodide.md#dspy-offline-optimizer-state-measurements-2026-11-14).

On 2026-11-12, DSPy thread-pool fan-out gained fixed `unsupported` refusal in
native CPython and Node Pyodide. `Parallel` and `Evaluate`, including their default
thread count, end without model or capability requests; author catches cannot
turn an attributed LM refusal into a successful fallback. Supported programs keep
their snapshot bytes, replay and outputs. The eight browser probes now pass in
Chromium, Firefox and WebKit in the local
[engine measurements](../tests/conformance/README.md#dspy-engine-measurements).
Real models remain unmeasured; the other-version attempt could not collect tests.
The 2026-11-13 follow-up refuses async model calls without a run ContextVar or live
DSPy settings handle before payload construction while any run is active, without terminating an
unidentified run. Standalone calls after all runs end remain available. Wrapped
thread-start failures follow explicit causes or unsuppressed contexts (32-exception
bound); `from None` remains `executor_error`. Swallowed start errors and threads
outliving every run remain outside attribution; native context-carrying threads
journal normally. DSPy's logger is accepted unchanged: sequential refusal logs one
author item plus the fixed message; threaded and pool-worker `n=2` refusals log
zero records. Native stderr belongs to the author's process. Worker stdout/stderr
are discarded by host constructors (source-read, not runtime-measured).
The later async-helper shipping attempt is refused as recorded above. See the
[refusal evidence and limits](../tests/conformance/README.md#dspy-thread-pool-fan-out-refusal).

On 2026-11-11, the DSPy parallel and threaded Evaluate spike recorded
**alternative** for `dspy.Parallel` and **alternative** for threaded `Evaluate`,
with a proven test-only branch journal design. Neither API gains shipped support.
Its native silent `None`/score 0.0 results and Node `executor_error` observations
are superseded by the fixed refusal above; single-thread synchronous calls still
end `unsupported` in both lanes. Plain single-call `asyncio.gather` replay
passed in Node but failed natively because DSPy can suspend before journal entry;
multi-call re-dispatch can repeat a write before `unrecoverable`. Use a sequential
loop of `await module.acall(...)` today. The candidate passes the measured parity,
restore, write-receipt, divergence, refusal, compatibility and bound checks on the
required native/Node lanes, with no shipped source or core contract change.
Chromium, Firefox, WebKit, real models and other DSPy versions remain unmeasured
for this spike. Successful streaming fan-out, nested groups, pauses inside branches
and ReAct branches are not established. See the
[predictions, observations and limits](../tests/conformance/README.md#dspy-parallel-and-threaded-evaluate-spike).

On 2026-11-11, durable DSPy paused sessions gained automatic descriptor JSON
binding, frozen before the author's entry imports. Changed paths or Python-visible
bytes refuse restore before requests or replay, leave stored rows unchanged and
allow original-byte rollback. One optional `stateBinding` key adds 82 JSON bytes
under metadata `v: 1`; completed and unrecoverable records and programs without JSON
stay unbound. Old unbound records still resume, and the legacy swap family keeps
its outcomes. Old library code refuses bound records until newer code returns.
The author fingerprint recipe covers Python sources and other files outside JSON.
This is a consistency check against accidental swaps, not integrity protection;
metadata is unauthenticated. Scripted native CPython, Node Pyodide and Chromium
IndexedDB reload tests cover the binding. Later local
[engine measurements](../tests/conformance/README.md#dspy-engine-measurements)
add WebKit binding and legacy re-pause on Node, Chromium and WebKit; Firefox
reload assertions diverge on reported CSP headers. Real models, concurrent tabs,
forged metadata and large many-file descriptors remain unmeasured; the
other-version attempt could not collect tests. See
[shipped evidence and the spike record](../tests/conformance/README.md#dspy-paused-session-state-binding-spike).

The 2026-11-13 binding-exclusion outcome is **alternative**: native and Node pins
resume with edited descriptor Python data, refuse edited JSON without traffic or
writes, and poison Python edits that change a journaled request; a test-only
exclusion candidate permits a loaded state swap, so no exclusion option ships
and the default digest stays unchanged. See the
[candidate evidence](../tests/conformance/README.md#dspy-poison-marker-bound-and-divergence-engine-probes).

Earlier on 2026-11-11, the automatic-binding spike recorded **supported** (design
proven). Its test-only candidate established changed-byte refusal, unchanged rows,
original-byte rollback, legacy acceptance and old-code refusal in all three lanes.
The implementation above ships that JSON-only design; the historical measurements
and the uninstalled candidate remain available for comparison.

On 2026-11-11, the LangGraph adapter gained a strict single ID-less
`requestInteraction` path: task-derived identity, bare resume and restored-value
registration. Native Node, galaxie Node and Chromium have zero differences for
single and sequential-node cases; memory recovery covers all five crash windows
under `sync`, `async` and `exit`, including held-node abort, and Chromium IndexedDB
covers close/reopen reload. A body-invoked child without a child checkpoint
namespace publishes once, applies one answer and completes; a compiled child with
a namespace is refused before publication. Exact valid NodeInterrupt/raw
GraphInterrupt requests publish once and fail on the first answer; their accepted
inbox entries survive failure and restore retries them. Refused second ID-less calls restore
with `executor_error`. Second pauses in body-invoked children, repeated child pauses,
loop revisits, real models and Python remain unmeasured. Earlier state-folded answers
are outside the adapter's latest-pending-write registration. See [limits](../packages/adapter-langgraph/README.md#id-less-interrupts)
and [new evidence](../tests/conformance/README.md#id-less-interrupts). Existing goldens,
matrices, locks and core are unchanged.

This document records galaxie's implemented behavior, verification evidence and documented limits.

On 2026-11-10, the LangGraph adapter began refusing compiled static breakpoints
at prepare, including config overrides and discoverable compiled subgraphs,
before nodes run or checkpoints are written. Invisible before/after/wildcard
overrides and a node-body child override retain the fixed run-time refusal.
Separate gate-continue and gate-reject cases match native Node, galaxie Node and
Chromium with zero differences, including Chromium IndexedDB. Continue after
reload runs work once; reject ends without work and a further restore has no
pending interaction. The refusal evidence and gate cases add three new goldens;
no existing golden, matrix, lock or core file changes. Broader node-body-invoked
subgraphs, the gate-after-node topology as a conformance fixture and real models
remain unmeasured. See the [author guidance](../packages/adapter-langgraph/README.md#replacing-static-breakpoints)
and [conformance evidence](../tests/conformance/README.md#static-breakpoint-refusal-and-gate-replacement).

The ADK Python wheel set now uses a vendored `cryptography` 50.0.2 WASM build linked
to OpenSSL 4.0.3, replacing the affected 47.0.0 artifact; the native lock matches.
The shared offline gate checks the loaded extension and constrained-CA wildcard
refusal on CPython, Node Pyodide and Chromium Pyodide under the unchanged strict
CSP. See the [artifact provenance and limits](../python/wheels/README.md) and
[dependency review](security-review.md#dependency-advisories-accepted-as-residual-risk).

On 2026-11-10, tool-less pydantic-ai `NativeOutput` gained routed schema constraints
and bounded validation repair, including checked streaming. Four new native CPython,
Node Pyodide and real headless Chromium cases cover success, repair, default-route
repair refusal and streaming; the 31 existing goldens and eight reload variants
are unchanged. Native output with tools, deferred requests or schema templates,
and agent-level settings other than `stop_sequences`, fail `unsupported` at prepare.
Later-contributed tools and settings fail before the bridge. Provider-specific
settings remain refused; real-model schema enforcement is unverified. See the
[spike record and provider limits](adr/0018-python-agents-through-pyodide.md#pydantic-ai-nativeoutput-and-model-settings-spike-2026-11).

On 2026-11-11, three additional native-output cases cover second-repair route
refusal, run repair budget exhaustion and streamed repair on Node Pyodide and
Chromium. Node asserts the exact bridge repair indices. The 35 earlier goldens and
eight reload variants are unchanged. The native reference derives its repair index
from history rather than receiving the face's value, so parity proves the counter
only at the exercised boundaries; Node bridge assertions and Python unit tests
prove the exact values.

On 2026-11-11, pydantic-ai 2.60.0 gained `galaxie.pydantic_ai.run_child` and a
public-only nested-run guard. Helper children share usage and limits, derive
identity from the delegate's message position and key, and start their own native
repair counter. Plain nested `GalaxieModel` runs, child streams and nested
`Executor.run` calls fail `unsupported` before bridge work. A model request is authorized
by the running agent's own capability, never by history stamps; direct trusted
capability calls, plain non-bridge models and work started with an empty context
remain outside the guard. This is accident-proofing, with ADR-0012
controls still enforced in JavaScript.

Three new native CPython/Node Pyodide conformance cases cover a child write after
approval reload, shared step budgets and nested-run refusal. A scripted changed-ID
recovery probe preserves the helper's child scope and effect ID and writes once;
the ID-sensitive control writes twice. Real-provider ID regeneration remains
unmeasured. Sequential native children start at repair indices `[0, 0]`, including
with no repair allowance. Opt-in `run_child(..., hoist_approvals=True)` now carries
one child's approval through the parent pause and reload. The executor validates
its reserved metadata and requires the child's call in display props. Three new
CPython/Node Pyodide cases cover approve, reject and restore: approved cases write
once; rejection writes nothing. Several hoisted children per pause, several child
approvals, external calls, nested hoists and child state over 128 KiB are refused.
Only one hoisting child may run per tool body; a second is refused before its own
work, though the first approved child may already have written. Other author
metadata stays unvalidated, snapshots remain unauthenticated and `subgraphs`
stays false (probe S1), pinned by Python wire tests, a driver tripwire and Node
stream assertions. All six delegation and child-approval cases now match their
existing goldens in headless Chromium, including both real page reloads with
reopened scoped IndexedDB and one write overall. Firefox, WebKit, real providers,
general nested checkpoints and Node crash-after-write replay of a hoisted resume
remain unmeasured. Existing goldens, matrices and locks are unchanged. No size budget covers the Python wheel
or adapter. See the [delegation guidance](../tests/conformance/README.md#pydantic-ai-agent-delegation-probes)
and [child approval evidence](../tests/conformance/README.md#pydantic-ai-child-approval-hoist).

On 2026-11-11, pydantic-ai builtin and native tool probes recorded refusal for
all ten native kinds, dynamic tools and native response parts. Static tools and
factories now fail `unsupported` at prepare, preserving the auto-injected optional
tool search; overrides and deferred loading retain the request-time backstop.
Capability retrieval and `WebSearch(native=False, local=<capability_tool>)` complete
with equal transcripts, but take two model requests, so the fixed one-request
criterion does not award an alternative outcome. Evidence covers 67 CPython
probes, four Node Pyodide tests and five bridge tests with scripted models only.
Native-tool Chromium probes, real providers, native tool execution, local network
fallbacks, network reachability and providers returning only text after internal
tool execution remain unmeasured. See the [outcomes and documented limits](adr/0018-python-agents-through-pyodide.md#pydantic-ai-builtin-and-native-tools-spike-2026-11).

The repository is public. No legal review of learner data (minors, consent, retention) has been done, because the project has no legal counsel; see the [README](../README.md#intended-use-and-disclaimer) and [ADR-0024](adr/0024-apache-2-0-license-and-dco.md). The seven launch packages are on npm at 0.1.0; the other packages in this repository are not published.

`@galaxie-ai/ui-protocol` provides pinned A2UI v1.0 messages, strict parsing, catalog validation and a pure surface reducer. Core uses it for pending surfaces and React renders them (see the next paragraphs). It is verified by its own Node and Chromium tests, replayed upstream example messages and a conformance test that compares its URL check with core's. Nothing is measured about its cost on large surfaces. See the [package API and limits](../packages/ui-protocol/README.md).

Core accepts a surface-bearing interaction whose engine interrupt carries the reduced `galaxie.surface/1` record. It validates the record against a host-bound catalog and the URL and private-value policy over the whole surface before publication and on restore, checks the numeric revision and derived view token on dispatch, and adds `private-user` to changed model strings before acceptance. These paths are tested with fake executors and with the real LangGraph adapter over IndexedDB reload on Node and Chromium, using mock providers only. Not done: the interrupt cannot be replaced in place, so revisions advance per interaction; labels are not stored in the checkpoint (restore applies the conservative set); writable data paths are authorized by binding relation only; replayed submissions cannot recover the originating component; the tutor catalog export, an example agent that composes a multi-component surface and writable bindings are later work; nothing is measured about large surfaces. See [surface-bearing interactions](system-design.md#63-surface-bearing-interactions).

`@galaxie-ai/react` renders materialized A2UI surfaces and normalizes today's single-component requests to a one-component surface, so the tutor, both templates and every example host keep working with their existing tests unchanged. Registered entries build the catalogs that `registry.bindings` hands to core; separate structural entries (Column, Row, Text, Card) compose surfaces; bindings are read-only; no renderer functions are evaluated. A later revision of the same surface updates in place and keeps component-local input and focus; a material change shows one fixed notice in a polite live region. This is a breaking change to the launch package's surface API, intended for a 0.x minor release. Verified with real core and fake executors in unit tests and Chromium conformance tests; no assistive-technology audit has been run and nothing is measured about large surfaces. The renderer's component cap uses core's default, not the run's configured budget; the change check compares whole component maps, so a reordered list counts as a change. Not done: the JSON Schema catalog export, an example agent composing several components, writable bindings and renderer functions.

The [local-only starter](../templates/kinds/browser-only/files/README.md) supplies a standalone one-question LangGraph agent, an immediate deterministic mock when Built-in AI is unavailable, fixed model states and explicit size-disclosed WebLLM loading. It uses scoped IndexedDB checkpoints plus recovery and app ownership to restore a pending question. Node and Chromium tests are supplied for dependency/import boundaries, mock completion, unavailable/declined/failed/cancelled loading and restore, including a built-app reload test; they now pass locally alongside the standalone verification matrix. No real-device behavior, first download, latency or memory use is measured for this template. Standalone npm registry and packed-tarball installs pass on Node 22.23.5 and 24.15.0 for the scoped flows in the [verification record](standalone-verification.md).

The [hybrid-gateway starter](../templates/kinds/gateway/files/README.md) supplies the identical one-question agent with a single host-server model route and a plain Node gateway. Server-side controls include five-minute scoped demo tokens, per-user call quotas, model allowlisting, validated prompt IDs and variables, bounded idempotency receipts and per-user fake document search. Dev and preview use a credential-free in-process mock only when both upstream variables are empty, and label successful mock responses with a fixed page status. Partial configuration and the compiled production entry retain 503 without an upstream. The host fetch wrapper drops agent-authored system/developer messages; direct gateway requests with those roles remain refused. The page uses MemorySaver and fixed gateway statuses; reload starts over. Node and Chromium tests cover stub-upstream routing, validation, capability scoping, credential scans and a built-page flow over loopback in Node and headless Chromium. Span export is not exercised. Demo users and in-memory stores are not production authentication or storage; real upstream behavior, real-device results, latency and memory use are unverified and unmeasured. Standalone npm registry and packed-tarball installs pass on Node 22.23.5 and 24.15.0 for the scoped flows in the [verification record](standalone-verification.md).

Core now has three JavaScript entry points: `@galaxie-ai/core` for runtime/contracts with no unguarded browser globals, `@galaxie-ai/core/browser` for `acquireOwnership`, `watchInvalidation` and their public types, and `@galaxie-ai/core/config` for host wiring validation and building. Moving those exports out of the main entry was a breaking change to the public API, made before the first release. Ownership and invalidation behavior and limits are unchanged. The dependency check enforces this split; `packages/core/test/main-entry.node.test.ts` exercises import and a fake-executor run with browser globals absent.

`examples/adk-recipes` runs scripted financial-advisor recipes on ADK JavaScript and Go and auditor/loan recipes on ADK Python through a React picker, checked streams, model destinations and scoped loan approval recovery, with optional lanes disabled when their local build prerequisites are absent and real-model runs recorded only as maintainer-device demonstrations (see the [record](adk-recipes-real-model-record.md) and the [example](../examples/adk-recipes/README.md)).

`examples/rag-browser` offers LangGraph.js, LangGraph Python, mock-only pydantic-ai Python and DSPy Python. One retrieval Worker owns verified EmbeddingGemma 2 files and Orama behind bounded, `private-user`-labeled `docs.search@1`. Dedicated Pyodide Workers keep routing, consent, labels, budgets, credentials, output checks and authorization in JavaScript. LangGraph Python retains all five features; pydantic-ai 2.60.0 and DSPy 3.4.1 declare streaming, interrupts, resume and checkpoints true, subgraphs false. DSPy uses custom engines and deterministic replay journals; restored input/results use core's framework-neutral `registerRestoredData` hook. Existing executors, goldens, matrices and third-party wheel inventories remain unchanged. Default questions stay in memory; opt-in review uses scoped IndexedDB, recovery and fenced Web Lock ownership on all four. Search arguments come from run input; with opt-in review DSPy pauses before any model request, then streams kept-passage answers. Mock Node/Chromium tests cover citations, checked streams, per-call resets, lazy selection, selected bytes, review reload/resume, Start over, all-executor switching and the injection canary. `dev:mock` serves all four; default providers omit pydantic-ai without tool calling but can offer DSPy. A mock-only hands-on Chrome check covered DSPy review, reload restore and Start over; no real-model download or device metrics are claimed. Python is trusted and can import `js`; only third-party wheels have independent hash checks. The retrieval cache remains outside `@galaxie-ai/storage-indexeddb`, is scoped by app and principal, and is wiped by the principal-invalidation signal and Clear data; it has no retention sweep. The constant `visitor` principal and absence of login mean end-to-end logout is not demonstrated; a real host must announce invalidation after its principal wipe. See the [example](../examples/rag-browser/README.md), [adapter](../packages/adapter-pyodide/README.md), [Proposed ADR-0018](adr/0018-python-agents-through-pyodide.md) and [Proposed ADR-0019](adr/0019-in-browser-retrieval.md).

A separate `demo` workflow builds the rag-browser example in mock mode with a demo flag (review checked by default, a one-line reload cue and a restored-review notice) and uploads the result as an artifact. A push to `main` also deploys a base-path build to GitHub Pages (chosen 2026-11-14). The built page carries its policy as a meta element so it is enforced without response headers, and a `_headers` file holds the full policy for header-capable hosts. A meta policy omits `frame-ancestors` and does not cover Worker responses, so a header-less host has those protections missing; the maintainer accepted that limit for the mock-only demo on 2026-11-14. A Chromium test serves the build from a header-less static server and checks enforcement, same-origin requests and paused-review restore after reload; it ran with the JavaScript executor only and uses mock models. Nothing is measured about the hosted page.

A separate `size` CI job compiles all thirteen public packages through `build:packages` (starter artifact prepack is separate) and compares each default JavaScript export against `scripts/size-budget.json`: every entry is bundled and minified alone with bare imports external, and own-code minified and gzip bytes must stay within the recorded limit (measured size plus 10 percent, rounded up to 100 bytes). A failure names the entry and the limit; entries without a budget line and stale budget lines also fail. The limits were generated from one macOS build with the pinned Vite and are regression guards only, not download sizes or device measurements; output determinism across platforms and bundler versions is not verified, so a first CI run may need the budget regenerated. Dependencies are excluded, so growth in a dependency is not caught.

Three framework feasibility notes record what was read, not what was run, at pinned versions: [Vercel AI SDK](notes/framework-vercel-ai-sdk.md) (go as a bounded spike), [OpenAI Agents SDK for JavaScript](notes/framework-openai-agents-js.md) (go as a bounded spike) and [Mastra](notes/framework-mastra.md) (no-go for now: server runtime, Node built-ins in the core bundle, default network calls and a mixed license). No adapter exists for any of them. Nothing was executed in a browser; each note lists the open items an adapter must close first, including a real-tab run of the tool loop, and a bundle size is measured only for the Vercel AI SDK, as a build.

AT-24 now has Node and headless Chromium loopback evidence for typed `unreachable` failures on user-device and local user-endpoint models, with a fixed message naming LNA denial, CORS (including `OLLAMA_ORIGINS`) and a stopped server. The selected model never falls back after dispatch. Chromium also covers the no-CORS loopback fixture, and both lanes cover a closed-loopback `httpCapability`. Host-server loopback CORS failures remain `unavailable`; HTTP status, abort and timeout mappings are unchanged. Address classification is literal and changes no URL permissions. Errors, events, snapshots and spans omit endpoint URLs, hosts and user content; raw host callback failures retain the host-only `DiagnosticEvent.error` limits. Real Ollama and real LNA grant/denial remain unmeasured; AT-24 stays partial in the [exit record](mvp-exit-record.md). AT-12's and AT-33's automated rows now agree with the open-items list.

MVP evidence is recorded in the [exit record](mvp-exit-record.md), with AT-01 through AT-36 mapped to existing tests and records, partial evidence and unmeasured items stated explicitly, and the maintainer's Go decision (2026-10-30) recorded with its open items still open. The [unsupported-features list](unsupported.md) records current limits and unverified paths. A Node consistency test checks AT coverage, order, statuses and cited evidence, and AT-12 now has fake-only shared-model lifetime evidence on Node and Chromium. AT-16 and AT-29 now have real-runtime loopback HTTP evidence on Node and headless Chromium with mock models: agent/run tagging survives host header overrides and removals, tagged sensitive writes receive 403, and auth failures receive fixed `denied` errors. Chromium additionally proves allowed preflights and host-server CORS failures reported as fixed `unavailable`, without distinguishing CORS from other network failures. Attribution is not authorization; no third-party endpoint or Local Network Access prompt is exercised. Routed `withStructuredOutput` now supports host-enabled repair through `ModelRoute.repairAttempts` (default `0`) and the shared run repair budget (default `2`), with ordinary routing, labels, consent, output safety and token/cost accounting on every call. Node and Chromium mock tests cover bounded repairs, cancellation and fixed content-free failures; real-model repair rates remain unmeasured. Examples keep repair disabled.

The AT-05/AT-23 closeout adds test evidence; the AT-35 follow-up adds task-scoped write recovery. Both hosts resolve one tutor source entry and SHA-256 inventory with different local/HTTP bindings (AT-05). Injected-fetch credential scans on Node and Chromium cover checkpoints, Chromium origin-wide IndexedDB records, spans, events, snapshots, diagnostics/errors, manifest/schemas and prompts through success, 401 and transport failure (AT-23). Page code still receives credentials, readable by XSS or a malicious same-origin dependency. AT-35 now has automated Node/Chromium evidence: recovery write IDs use the full LangGraph task namespace, so two parent bodies across subgraph resume replay one host write. A fresh instance restoring through reopened IndexedDB also replays the receipt. Parent call ordinals, nested child scopes and later tasks have distinct IDs. Deduplication requires recovery, explicit node config and deterministic call order within each task. Without recovery, host writes still repeat; effects outside the broker should follow the interrupt or live in a separate completed node. Goldens and the compatibility matrix are unchanged; see the [conformance guide](../tests/conformance/README.md#tutor-portability-parent-effects-and-credential-scan) and [unsupported list](unsupported.md#execution-and-langgraph).

galaxie has its first four M1 runtime slices: `packages/core` provides lifecycle, identity, cancellation, replayable in-memory events, allowlisted OpenTelemetry spans, a capability broker with grants and validation, sticky data labels and argument shapes, and finite budgets for steps, tool calls, wall clock, payloads, tokens and cost. Its model router enforces ordered per-role providers, destination classes, labels, shared consent and per-call credentials, and publishes selected routes in snapshots. `packages/core` also owns run segments and an accepted/consumed submission inbox with checkpoint-confirmed, deduplicated dispatch and optional durable recovery. Its M1 exit controls check interaction URL origins before pending state and gate opt-in development trace text by live run labels and the declared trace destination. `packages/adapter-langgraph` routes native chat calls, reads pending interactions from checkpoints and resumes them by interrupt ID; `requestInteraction(request, config)` works after an await on Node and Chromium. Its twelve parity cases cover interrupts, subgraph re-execution and durability modes; additional Node/Chromium tests cover interaction policy, lifecycle, budgets and complete span trees. The explicit-config API list is in `tests/conformance/README.md`, beside the compatibility matrix, and system design §9 maps M1 guarantees to code and tests. The adapter installs a synchronous context shim only when no global context exists; Node hosts needing async LangChain context must initialize real `AsyncLocalStorage` before the first prepare (system design §6). Parallel interrupts and static breakpoints remain unsupported; several top-level ID-bearing requests per node are supported under the [supported sequential shape with default node options and `compile({ checkpointer })`](../packages/adapter-langgraph/README.md#several-requests-in-one-node); the single ID-less request support is described above; `packages/models` ships the deterministic mock and `@galaxie-ai/models/webllm`, a lazy WebLLM 0.2.86 worker provider with a shared FIFO queue, reset per request, cancellation, final-only usage, `jsonSchema`, provider-level `withStructuredOutput`, a commit-pinned record with SRI, content-free progress and typed errors, and a page-side device report. Loading, streaming, cancellation and schema wiring have fake-engine coverage only on Node and Chromium; real-device verification, prefill abort latency and the cost of foregoing KV-cache reuse remain unmeasured. After worker failure or device loss the selected provider keeps failing `unavailable`, without fallback; recovery requires a new handle, model and runtime. Hosts bundle and start one worker per runtime and may declare `structured-output` for routing. SRI covers config, library and tokenizer, not weight shards; validation requires an immutable weight revision. Only the worker needs the download hosts and WASM CSP directives (system design §8.4). `@galaxie-ai/models/builtin-ai` adds a page-only Chrome Prompt API model with one session per call, streaming, cancellation and provider-level schema output through `responseConstraint` with the schema omitted from input. Configure input/output languages and register it with destination `in-browser`, zero pricing, features `['streaming', 'cancellation', 'structured-output']` and the role's languages. Calls require `available` and never download; hosts use `checkBuiltInAI` to probe and `prepareBuiltInAI` from an intentional download click, with content-free progress. Typed reasons distinguish `no_api`, `unsupported_languages`, `download_required`, `activation_required`, `download_failed` and `not_allowed`. It reports no usage, so the router charges the reservation; `maxTokens` and temperature have no effect. The browser-managed identity cannot be pinned and output varies. Verification uses a fake `LanguageModel` only on Node and Chromium, preserving any real global without calling it. Real-device verification, stable/beta smoke tests and session-creation cost remain M2 exit work; the router probes readiness before selection, without retrying a dispatched call on another provider. The router now supports host availability and download hooks, cached-before-download ordering for ADR-ordered routes, shared download decisions, optional site-storage `persist()`, per-call feature requirements and class-change notices through `snapshot.routes[role].changedFrom`. Routed `withStructuredOutput` forwards constrained decoding and validates replies with fixed errors. `RuntimeOptions.outputSafety` adds a host hook for routed reply text and tool-call arguments, checked before non-streaming return and before each growing streamed chunk, with one final check. Blocks fail `denied`; hook failures fail closed with `unavailable`, fixed errors and content-free diagnostics and span outcomes. Without a hook, core reports `output_safety_unset` once per routed instance. The host owns the hook's handling of reply text; earlier allowed chunks cannot be retracted, and direct models, tool outputs, capability results and other display callbacks remain outside this check. Mock-provider tests cover the LangGraph `messages` stream on Node and Chromium. `checkWebLLMModel` reports cached weights, not a loaded engine; WebLLM must still load before prepare until lazy host construction ships. The Prompt API reports no byte size, a known gap against ADR-0006 decision 5; hosts must state that the browser manages the download and its size is not reported. `@galaxie-ai/models/openai` now supplies a call-scoped OpenAI-compatible provider for host proxies and user endpoints, with per-call credentials, fixed errors, usage, streaming, cancellation and schema output tested through injected fetch on Node and Chromium. Per-call provider output limits from the router are implemented for LangGraph, Pyodide, ADK JavaScript and ADK Go: the lease carries the route reservation, adapters forward it on invoke and stream, and WebLLM, Transformers and OpenAI-compatible providers retain any lower constructor limit. LangGraph caller `maxTokens` and ADK `maxOutputTokens` can lower the limit further. Verification of this behavior is mock/fake-engine and injected-fetch only; no real provider limit behavior is measured. Built-in AI has no output-token limit. Download-consent UI remains unimplemented. The M2 exit record (`docs/m2-exit-record.md`) records one real lesson each on Built-in AI and on WebLLM over WebGPU on the maintainer's Apple M5 Pro with Chrome 155, as demonstrations: AT-03 holds on that device, and AT-04 holds for page requests after caching, while dedicated-worker requests, first download, p50/p95 and long tasks remain unmeasured. Spikes run only when a milestone needs their answer (brief §16.2). Spike code is throwaway: keep it out of `packages/` and never promote it to package code.

The [parallel/repeated-interrupt spike](../spikes/parallel-interrupts/README.md) measured scripted LangGraph.js 1.5.1 graphs on Node under `sync`, `async` and `exit`. Parallel interrupts remain **refused** because a finished no-state-write sibling lacks completion evidence, as do repeated child pauses. ADR-0030 was Accepted on 2026-11-14; its top-level repeated-request mapping ships under the [supported sequential shape with default node options and `compile({ checkpointer })`](../packages/adapter-langgraph/README.md#several-requests-in-one-node), with the Node/Chromium and reopened IndexedDB evidence above. The spike itself measured no Chromium, IndexedDB or real-model behavior and changed no goldens or compatibility matrix.

The [static-breakpoint/ID-less-interrupt spike](../spikes/static-breakpoints/README.md) measures scripted LangGraph.js 1.5.1 graphs on Node under `sync`, `async` and `exit` through unmodified core. Static breakpoints have the **alternative** outcome: an explicit `requestInteraction` gate passes continue/reject and crash recovery, while a synthesized static reject leaves its checkpoint pending and inbox accepted. A single top-level ID-less `interrupt()` reached through a stripped-config `requestInteraction` was **supported as a proven design** in that spike; native bare resume, stable task identity and core recovery pass. `NodeInterrupt` and raw `GraphInterrupt` remain refused because resume throws again. Static breakpoints remain unsupported; the shipped prepare refusal, gate alternative and subsequent ID-less implementation are described above. The spike itself measured no Chromium, reopened IndexedDB, cancellation/restore or broader ID-less shapes and changed no compatibility matrix or golden. The subsequent [NodeInterrupt pause-time discriminator spike](../spikes/langgraph-nodeinterrupt-pause-time/README.md) records **alternative**: P7/P8 break strict parsing or stream parity, P9/P10 lose restore signals, and P12 verifies the complete-config `requestInteraction` replacement; shipped behavior is unchanged.

`@galaxie-ai/models/transformers` now runs ONNX chat models through Transformers.js in a host-owned Worker with per-file SHA-256 model records, streaming, cancellation, a record-declared text tool-call format and schema-constrained output through an optional constraint package; tests use a fake runtime on Node and headless Chromium and a strict-CSP probe page, no model record is pinned and no real-device run exists (see [ADR-0021](adr/0021-in-browser-onnx-chat-provider.md), Proposed).

`@galaxie-ai/storage-indexeddb` now provides a scoped, versioned LangGraph checkpoint saver and `saver.recovery` on the same connection. Core's optional `RecoveryStore` durably accepts submissions, reconciles them before restore publication and journals write capabilities with deterministic effect IDs and input digests. Successful receipts replay without invocation; unknown `retry: 'none'` writes stay blocked unless an optional reconcile hook resolves them. Host-local supplies both ports. Restored runs receive fresh IDs/budgets and all data labels; accepted payloads and replayed outputs re-register private strings. Keep recovery data on-device under the checkpointer's app/principal scope, with one active owner/instance per session. Without a reconcile hook, calls, journal writes, diagnostics and errors are unchanged: the unknown write stays blocked and the host reconciles with the backend outside the framework before a new session could repeat the operation. Crashes after an intermediate checkpoint with no pending interrupt cannot finish the run or replay later writes. Node/Chromium fault tests cover all durability modes, with IndexedDB reopen in Chromium. Storage lifecycle now adds host-controlled retention (7-day history, 30-day inactivity), explicit session deletion, version-change handover, fixed-code error observation and unrecoverable markers. Core records agent identity before start and refuses missing or incompatible metadata before restore. Host-local shows quota/reload/recovery outcomes; its explicit sweep, Start over or Sign out removes session data. Persistence is not permanence: browser eviction returns to a fresh start. The M3 exit record (`docs/m3-exit-record.md`) records a real-model run of host-local on the maintainer's Apple M5 Pro with Chrome 155: reload restore, double submits, a two-tab handover and sign-out from a non-owner tab. It maps AT-08, AT-09, AT-31, AT-18, AT-13 and AT-34 to their automated tests; renderer crashes and real bfcache restores remain unmeasured, and the external developer trial is still open. Core app-wide Web Lock ownership now supports cooperative handover, timed forced takeover and bfcache verification. Every IndexedDB state write checks the shared app epoch inside its transaction; cross-principal takeovers fence earlier savers. Host-local offers "Use here" and disables a former owner until reload. Per-principal logout generations now fence every state write, and one transaction wipes principal data. Core broadcasts invalidation across tabs; host-local offers Sign out even before model preparation or after ownership loss. See the [logout contract](system-design.md#86-logout) for delivery and host-cleanup limits.

Core implements the optional binding hook `reconcile(effectId, context)` for `retry: 'none'` writes ([ADR-0029](adr/0029-reconcile-hook-for-unknown-outcome-writes.md), Proposed). It consults once per restored unresolved call, before approval. `applied` with output settles through the usual schema validation, payload bound and labels without invoking or approval; `not-applied` replays under the same effect ID with fresh approval where required. `unknown`, throws, rejections and malformed answers fail `outcome_unknown`; timeout fails `timeout` in both approval modes, and cancellation or disposal fails `cancelled`. These failures leave the receipt `outcome_unknown`. The host's `not-applied` answer must mean no request sent before the answer can still apply that effect ID, while the replay that core sends next is admitted (for example by refusing earlier owner generations). An absence check cannot exclude a former owner's late request ([ADR-0009](adr/0009-multi-tab-ownership.md)); core cannot verify finality, and a false answer can repeat a write. Stored records and `RECOVERY_FORMAT_VERSION` are unchanged.

Measured: [core unit tests](../packages/core/test/reconcile.test.ts) cover binding validation, applied schema and payload checks, output labels and private values, replay and timeout in both approval modes, fail-closed answers, cancellation, disposal, one consult per restored call and unchanged behavior without a hook. [Conformance](../tests/conformance/reconcile.test.ts) exercises the LangGraph adapter with an in-test mock backend on Node using memory storage and Chromium using IndexedDB reopened between runtimes. The broker is executor-neutral by construction, but the hook is unmeasured through ADK JavaScript, ADK Python, ADK Go, Pyodide and DSPy; DSPy keeps its own Python-side replay journal. Firefox, WebKit, any real backend (including real HTTP backends) and host answer soundness remain unmeasured.

Recovery session, submission and effect records now carry `formatVersion: 1`; unstamped 0.1.0 records read as version 1. Stores must round-trip the field unchanged. Newer versions fail closed (`newer_record` in IndexedDB, `unrecoverable` on restore); malformed versions remain corrupt. The database version stays 1 and the recovery envelope stays `{ v: 1, value }`. The export format remains `galaxie.session-export/1` and its agent identity omits the stamp. No migration converts old segment-keyed receipts, so the stamp does not make cross-build resume safe. Hosts must not roll back to 0.1.0 while sessions are pending or offer Start over for `newer_record`; see [recovery limits](unsupported.md#storage-and-recovery). The [format conformance lane](../tests/conformance/recovery-format.test.ts) supplies literal legacy-record restore, new-record stamp and newer-record refusal scenarios with memory storage and Chromium IndexedDB reopen.
`packages/react` also contains a component render error boundary and content-free host render outcomes. Failures leave the run paused in `waiting_input`; resuming on a failed render is not supported yet. Hosts receive only fixed errors and can cancel through fallback controls. Each outcome is journaled and traced as a short `galaxie.render` child span of the paused segment's run span.

`packages/react` now provides a typed registry, `useAgentSnapshot`, `AgentSurface` and headless `education.Quiz/v1`, `education.WritingPrompt/v1`, `education.Feedback/v1` and `education.Progress/v1` entries. Hosts pass `ui: registry.bindings({ surfaces })` when creating the instance so core checks required components and surfaces, rejects unbound pending interactions, and validates dispatched actions and payloads. The surface validates props and declared URLs, uses render-time identity and duplicate guards, and owns no instance lifecycle. Labels come from trusted entries and model text renders as React text only. Origin allowlists do not constrain paths or queries; trusted URL extractors must list every single-attribute URL. Drafts remain component-local and reset on remount; draft persistence stays outside this M3 slice. Chromium tests cover schemas, rendering, Strict Mode subscriptions, stale actions and a real LangGraph resume. Quiz and WritingPrompt add fixed rejected-status alerts with transition-only alert focus and Chromium keyboard coverage. React source and build imports are enforced by `check:deps`. Headless `ModelRoutes` now shows each selected role's provider and destination beside the run status in both example hosts, with trusted host labels, fixed English destination defaults, optional overrides and visible class-change notices. Its polite live container stays mounted before selection; all values render as React text. Routes are per instance, so restored sessions show a role only after its next routed call. Chromium component tests cover updates and Strict Mode; mock host loops cover both destinations and reload behavior for AT-22.

`examples/english-tutor` (`@galaxie-ai/example-english-tutor`) now runs lesson loading, one committed quiz, deterministic grading, private sentence review, Feedback, progress saving and Progress with mock providers on Node and headless Chromium. Accepted UI payloads gain all bound-schema labels and register private strings before resume; unreadable schemas conservatively add `private-user` for non-empty text. The default policy keeps the learner sentence in-browser. Grading is local practice only. A parent graph projects run output to `{ lessonId, score, total, saved }`; Quiz props omit the answer key, and Feedback reveals correct option labels after grading. Raw `stream` events include graph state and the answer key: hosts must never render them as display data. The projection covers run output and interaction props only. The checkpointer holds the sentence and answer key and must stay on-device, scoped to the learner and session; the default in-memory saver does. The `progress.save@1` binding must derive the learner from trusted host context and authorize lesson access before writing; arguments contain only `{ lessonId, score, total }`. `examples/host-local` now wires the tutor in Vite with a strict CSP and Trusted Types, local bindings and a demonstration output safety hook; its headless Chromium loop records same-origin GETs with no learner sentence using mocks, and checks default-mode load and inert worker construction without real models. Reload restores the pending quiz or writing prompt from IndexedDB with an app/principal session key and the core app-wide Web Lock; drafts reset on reload. Accepted answers now reconcile through `saver.recovery`; core ownership and app-wide storage fencing now cover cooperative and forced takeover, and real providers/devices remain exit work. Optional model-generated quiz explanations and rubric quality evaluation are outside this slice.

`examples/host-remote` now runs the unchanged tutor through a same-origin HttpOnly cookie-session model proxy with a fixed page placeholder, server-only key substitution into an in-process quiz upstream and end-session revocation, while HTTP lesson/progress bindings retain renewable 300-second bearer tokens and host-rendered save confirmation. Feedback stays in-browser (mock-only in test mode; available Chrome Built-in AI in default mode). It uses MemorySaver, so reload starts over. Node and headless Chromium tests cover the full loop, both decline paths, token renewal and expiry, Host/Origin checks, CSP and sentence-free loopback requests. The backend is a demonstration with one learner and no real upstream provider; real-provider verification and the second external developer trial remain outside this slice.

Import ownership and invalidation helpers from `@galaxie-ai/core/browser`. Ownership protects local writes only when hosts compose `acquireOwnership({ appId, fence: saver.fencing, onHandoverRequest })` with runtime disposal. The lock is `galaxie:<appId>:runtime`; "Use here" requests cooperative handover before a timed forced takeover. A former host owner shows "The lesson moved to another tab." and disables input until reload. Epoch checks share each write's transaction and span every principal of the app. Reads remain available. Fencing does not protect against a tab that bypasses ownership; an already-sent remote request may complete, and a synchronous loop delays noticing loss. Backends can reject stale epochs when the host implements that protocol; galaxie sends no epoch headers. Node hosts need both Web Locks and `BroadcastChannel`. See [the ownership contract](system-design.md#85-tab-ownership-and-takeover).

Routing, labels, consent and model budgets apply only through `host.langchain.chatModel(role)`; trusted agent code holding its own model can bypass them (ADR-0002). The router's `maxTokens` is a reservation, so a call can use more and an actual-usage overrun fails the run only after that call returns. The lease now forwards the reservation as a per-call output limit through LangGraph, Pyodide, ADK JavaScript and ADK Go, with any supported lower caller or constructor limit preserved. WebLLM and Transformers keep their 1024 default; OpenAI-compatible calls omit the limit when neither a constructor nor a per-call value is supplied. Providers may overshoot; Built-in AI has no output-token limit. `getCredential` hands credentials to page code per call, where XSS or a malicious same-origin dependency can read them. Hosts should supply short-lived, host-proxy-scoped tokens rather than long-lived provider keys (ADR-0012).

`@galaxie-ai/tools-mcp` now binds allowlisted, pinned MCP tools through principal-scoped Streamable HTTP sessions on protocol 2025-11-25, with byte/idle limits and a loopback reference server tested through the broker on Node and Chromium; separate sampling and elicitation probes now prove rejection with `-32601`. Write tools run through host-rendered, single-use confirmations when the host configures `CreateOptions.confirmations`; without that option they still fail `unsupported`. Core publishes frozen arguments in host-only confirmation snapshots, and `@galaxie-ai/react` supplies a separate host registry and `ConfirmationPrompt`. Approvals expire and are invalidated by policy changes, run end, disposal and configured logout/takeover signals; they are never persisted. See [confirmation wiring and limits](../packages/react/README.md). Pinning detects metadata changes only.

Core now exports pure `createManifest` generation with Standard JSON Schema conversion, preserved `x-galaxie` annotations and fixed errors for invalid definitions or unrepresentable schemas. The root build writes and verifies the tutor's manifest and schemas under `dist/galaxie`, with SHA-256 digests for the entry, shipped-file inventory and nearest lockfile. Verification writes nothing and rejects missing, added or changed artifacts. Custom refinements remain runtime-only. Digests prove only a match against the checked manifest: hosts must obtain the manifest, or pin its digest, from trusted build output or a reviewed commit. Without signing, replacing both package and manifest passes verification; hashes do not prove safe behavior. See [manifest layout and trust model](system-design.md#62-generated-agent-manifests).

`@galaxie-ai/eslint-plugin` now provides five ESLint 10 flat-config rules for agent packages: direct network, storage, DOM and HTML sinks, eval-style execution, and direct model-provider access. ESTree scope analysis respects shadowed locals without type information or runtime dependencies. RuleTester covers the rules, and a Node conformance test lints all unchanged tutor sources after type stripping. The plugin is a linting aid with no runtime enforcement; aliases, dependencies and runtime-built code can escape detection. TypeScript users supply a TypeScript-capable parser running on TypeScript 6 under ADR-0013; this repository does not test that parser. See the [plugin usage and limits](../packages/eslint-plugin/README.md).

The M4 [prompt injection corpus](../tests/injection-corpus/README.md) now runs 32 synthetic cases on Node and headless Chromium with a deterministic obedient-attacker mock. It covers all 15 lesson/tool-output/MCP-description and goal combinations through the real runtime, router, broker and interaction policy, with isolated loopback MCP pin checks and URL/body network recording. No real model or download is used. The fixed graph projects replies away; its native `nostream` tag is a fixture choice, not SDK redaction. Origin checks permit paths and queries, as `url-query-on-allowlisted-origin` demonstrates; core now rejects registered private strings in raw or twice-decoded interaction URLs unless policy allows `third-party`, with separate Node/Chromium accepted-payload tests and both hosts' `form-action 'none'` assertions; the broker now applies the same decoding to registered private strings in structured argument strings and keys when private-user policy disallows the binding destination. The [security review](security-review.md) maps ADR-0012, OWASP LLM Top 10 (2025) and host/author duties to source, tests and residual risks. The corpus does not assess model robustness or answer quality.

Core now offers opt-in, content-free `RuntimeOptions.developmentWarnings` for page CSP/Trusted Types probes, optional unbound capabilities, roles without a usable provider, provider-key-shaped storage values and blocked interaction URLs. With the option absent, no warning check or extra availability probe runs. Host-local enables it only with `import.meta.env.DEV`; built preview pages omit it. Node and Chromium tests use mock models. The checks are best-effort integration advice, with expected development policy violations, report-only limitations and a Trusted Types default-policy false positive documented in [system design §9](system-design.md#development-warnings). They change no runtime policy or routing decision.

The M4 documentation slice adds package coding guidance, a root [AI-facing index](../llms.txt), [tracing](guides/tracing.md) and [host integration](guides/host-integration.md) guides, a [tested device matrix](device-matrix.md), and an offline tracked-document link check in `pnpm check`.

`IndexedDBSaver.exportSession(sessionId, { personalContent? })` now adds principal-scoped session export with content-free defaults. Only exact `personalContent: true` includes decoded checkpoints and pending writes; hosts must bind that opt-in to an explicit user action and treat the result as personal data. Exports are frozen JSON snapshots with marked base64 bytes and fixed placeholders for unreadable values. Logout generation checks surround decoding; ownership loss leaves reads available. No storage schema, record format or database version changes. Chromium storage tests and the injected-fetch AT-23 scan cover exports through success, 401 and transport failure; pure conversion tests run on Node and Chromium. Host-local now binds metadata-only and confirmed personal-content downloads to explicit owner actions, with automated AT-19 evidence; no import, sync or cross-device recovery ships. See [export semantics](../packages/storage-indexeddb/README.md#explicit-session-export).

The [ADK host inventory outcome](adr/0020-google-adk-through-an-adapter.md#host-role-inventories-for-model-strings-and-fixed-toolsets-2026-11) ships exact declared-role model strings and fixed capability toolsets on Python, and fixed same-build toolsets on Go. The [JavaScript retry](adr/0020-google-adk-through-an-adapter.md#javascript-host-inventory-retry-2026-11) adds opt-in `roleStrings` through a host-owned tree and exported `adkToolset(host, tools)` without changing host keys. Automatic string mapping stays refused. Author objects receive no writes; repeated and concurrent prepares work, with agent identity replaced by the copy. The new `model-string` and `toolset-fixed` goldens match native scripted oracles. The integrated Node/Chromium ADK selection passes 982 tests with seven skipped; the five new files and golden suite pass 108 tests each on local Firefox and WebKit. Runtime recreation and IndexedDB reopen preserve confirmation pauses and complete decoded records except the random key/MAC, with matching effects, routing, output checks, labels and budget boundaries. Native Go model strings remain inapplicable. Python's independent Workers and bounded ADK-only boot inventory remain unchanged. ADR-0012, core, persisted formats, effect/interaction identity, all existing goldens, assertions and locks are unchanged; matrix entries are additive. No new Python/Go measurement, real model, device measurement or Worker-hosted JavaScript evidence is claimed.

`packages/adapter-adk` (`adk-js`) now hosts Google ADK 2.3.0 agents from its web bundle under the unchanged strict CSP and Trusted Types, with the adapter owning the Runner, router-backed models and capability-backed tools. It supports `LlmAgent`, `SequentialAgent`, `ParallelAgent` and `LoopAgent` trees, checked streaming, confirmations and long-running tools as interactions, and durable sessions through the byte-record port with reload restore. `subgraphs` is false, and a pause is refused where ADK would restart earlier siblings. Evidence is Node and headless Chromium with scripted models, native-versus-galaxie goldens and no real model in that conformance lane; ADR-0020 is Accepted. See the [adapter](../packages/adapter-adk/README.md) and [unsupported list](unsupported.md#google-adk-javascript). The [AgentTool read-only admission rerun](adr/0020-google-adk-through-an-adapter.md#read-only-admission-rerun-2026-11-13) recorded **refused** after measuring all seven gates on Node and headless Chromium with scripted models: authoritative run-port admission passed, but both admission variants failed copied temporary-state parity with native ADK. No wrapper or ID-seeding change ships; Firefox, WebKit and real models remain unmeasured for the rerun. The historical [workflow-child resume spike](adr/0020-google-adk-through-an-adapter.md#workflow-child-resume-spike-2026-11) recorded **refused** with a routing-only seam. The [admission-capable last-child rerun](adr/0020-google-adk-through-an-adapter.md#measured-outcome-refused-2026-11-14) also records **REFUSED**: L4 changes the second logical write scope and L5 invokes its long-running body before the external answer; Node, Chromium and local Firefox/WebKit reproduce the findings, with no new pause admission or resumable production Runner. Live and restore now derive one agreeing author from confirmation-request and gated-call events; invalid older pauses with missing or differing gated authors fail `unrecoverable`, while the unchanged format keeps ordinary author-unified records readable by older adapters. The [confirmation-beside-calls spike](adr/0020-google-adk-through-an-adapter.md#confirmation-beside-calls-and-request-input-spike-2026-11) retains all three refusals with scripted Node/Chromium evidence: native sibling/combined-answer loss and the request-input reserved-name failure; Firefox, WebKit and real models were not measured. The [stream namespace spike](adr/0020-google-adk-through-an-adapter.md#stream-namespaces-workflow-agents-and-subgraphs-spike-2026-11) records message-attribution alternatives and Workflow refusal with scripted Node/Chromium probes; the [duplicate-identity outcome](adr/0020-google-adk-through-an-adapter.md#duplicate-identity-measured-outcome-2026-11-13) now refuses every repeated agent name at prepare with `unsupported`, before model or store access. Unique-name message attribution and restore bytes are unchanged; no path carriage ships and the flag stays false. The independent Python/Go assessment also records AgentTool refusal, without changing this JavaScript executor.

`@galaxie-ai/adapter-pyodide` also hosts Google ADK Python 2.12.0 as `adk-python` ([ADR-0022](adr/0022-google-adk-python-through-the-pyodide-adapter.md), Proposed): `LlmAgent`, `SequentialAgent`, `ParallelAgent` and `LoopAgent` trees with router-backed models, capability tools, checked streaming, interactions and durable sessions, `subgraphs` false. The workflow-agent pause spike adds first, middle and nested Sequential pauses, a long-running middle child and a single confirming Parallel branch, with six new native/live/reload cases on Node and write-receipt tests across reload, reversed arrival and failed-resume retry. Loop pauses remain refused after native ADK repeated an earlier writer's finished tool. Existing Chromium cases remain regression evidence; the new pause cases have no dedicated Chromium or real-model evidence (see the [adapter](../packages/adapter-pyodide/README.md#google-adk-python-agents) and [unsupported list](unsupported.md#google-adk-python)). The confirmation-beside-calls spike verifies existing ordinary-sibling support with six new native/live/restored Node goldens, retains long-running refusal after native answer loss, and documents a validating long-running input alternative. Sibling write-retry and input evidence use CPython with a fake host journal; the six ordinary-sibling cases now have Chromium, Firefox and WebKit live/reload evidence per the engine table above. Browser input and sibling write-retry measurements, and real models, remain unmeasured. The [stream namespace spike](adr/0020-google-adk-through-an-adapter.md#stream-namespaces-workflow-agents-and-subgraphs-spike-2026-11) records message-attribution alternatives and incomplete Workflow routing/replacement evidence as refusal, using CPython only for the new measurements; no new nested-path browser support or flag change ships. The [duplicate-identity outcome](adr/0020-google-adk-through-an-adapter.md#duplicate-identity-measured-outcome-2026-11-13) adds an unconditional duplicate-name prepare refusal before model or store access, measured in CPython and the Node Worker; exact distinct names and unique-name restore bytes are preserved. The resumed assessment above keeps AgentTool and Workflow refused after effective-name admission and completed-record restore failures, respectively.

`@galaxie-ai/adapter-go` hosts Google ADK Go 1.9.0 as `adk-go` ([ADR-0023](adr/0023-google-adk-go-through-a-wasm-worker.md), Proposed): the author compiles `LlmAgent`, `SequentialAgent`, `ParallelAgent` and `LoopAgent` trees built with the galaxie Go constructors (module in `go/`) to one WebAssembly module that a dedicated Worker verifies by length and SHA-256, with policy in JavaScript, streaming, interactions and page-owned durable sessions, `subgraphs` false, and original scripted-model evidence on native Go, Node and headless Chromium (see the [adapter](../packages/adapter-go/README.md), the [Go module](../go/README.md) and the [unsupported list](unsupported.md#google-adk-go)). The confirmation-beside-calls spike records refusal under its stronger rule: shipped ordinary-sibling approval/denial works, but an invalid memory-only answer consumes the pause; persisted recovery passes. Long-running combined answers fail natively and request input is absent from the pinned module. That confirmation-beside-calls spike shipped no runtime change or new Go conformance artifacts; its Firefox, WebKit and real-model cases remain unmeasured. The later engine record above adds unique-name identity and nested last-child pause measurements on all three browsers. The [stream namespace spike](adr/0020-google-adk-through-an-adapter.md#stream-namespaces-workflow-agents-and-subgraphs-spike-2026-11) records full-oracle refusal after native global-name uniqueness contradicts the T6 premise, Workflow source absence and the false flag; the new evidence is native Go only. The [duplicate-identity outcome](adr/0020-google-adk-through-an-adapter.md#duplicate-identity-measured-outcome-2026-11-13) confirms the existing `unsupported` refusal at Execute before model dispatch, with pinned Go regression checks and no Go source change. The resumed AgentTool assessment above keeps the wrapper refused after restored-ID reuse and wasm refusal-point failures; no runtime source changes.

Decision model roles are accepted in [ADR-0028](adr/0028-decision-model-role.md) for the contract, the structured-output provider and the confidence gate, with no dedicated model chosen, and partly built: core has a `decision` modality that routes only to decision providers with the text roles' lease, consent, label, budget and output-check path, validators for 1–16 boolean, choice and score questions and their answers, `host.langchain.decide` in the LangGraph adapter, a scripted `MockDecisionModel`, a structured-output provider (`@galaxie-ai/models/decision`) that turns any routed chat model with structured output into a decision provider and reports generated tokens but never confidence or probabilities, and bounded repair of invalid answers (each repair is a separately leased attempt within the route's `repairAttempts` and the shared run repair allowance; exhausting it fails with the fixed `invalid` error). Verified with mocks and fake engines only, in unit tests and a real runtime; nothing was run in Chromium for this path and no real model has answered a decision. A confidence-gated interaction helper (`gateDecision` in the LangGraph adapter) asks the user when a checked answer has no confidence or one below a host-set threshold, and only ever adds a question: it never removes a capability confirmation. Because the structured-output provider reports no confidence, a gate over it always asks. Four corpus cases drive an obedient decision mock to demand skipped confirmations (including a valid high-confidence answer); the host confirmation is still published in each, on Node and in Chromium. The gate needs the decision call and the gate in separate graph nodes, because LangGraph re-runs an interrupted node on resume. A throwaway measurement spike in [`spikes/decision-models/`](../spikes/decision-models/README.md) pins the three dedicated candidates' revisions and file hashes and runs a mock backend in headless Chromium; the mock run is harness evidence only. No dedicated model has been run: the browser input packing and answer decoding for all three are not published or not ported, so accuracy, calibration, agreement, latency and GPU memory are unmeasured, and nothing has run on a real device. Not built: any dedicated model and the other adapters. No dedicated decision model has been run. The record gathers source-reported facts about three candidates (Liquid d1-2B, WaterSheep and the Laya browser build), including the commercial license limit of the first, and lists what a measurement spike must record before any of them is recommended. The only probabilities and confidences cited are the authors' own.
