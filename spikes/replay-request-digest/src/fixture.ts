// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import type {
  ExecutorEvent,
  InteractionId,
  PendingInteraction,
  RunCommand,
  RunRequest,
  SessionId,
  Submission,
} from '@galaxie-ai/core';
import { RunnableLambda } from '@langchain/core/runnables';
import {
  Annotation,
  END,
  interrupt,
  type LangGraphRunnableConfig,
  MemorySaver,
  START,
  StateGraph,
} from '@langchain/langgraph/web';
import type { InMemoryCache } from '@langchain/langgraph-checkpoint';
import { createLangGraphAdapter } from '../../../packages/adapter-langgraph/src/adapter.js';
import type { LangGraphGraph } from '../../../packages/adapter-langgraph/src/host.js';
import {
  requestInteraction,
  requestSurface,
} from '../../../packages/adapter-langgraph/src/interaction.js';

export const modes = ['sync', 'async', 'exit'] as const;
const retryAttempts = 2;
const session = 'replay-request-digest' as SessionId;
export const answer = { action: 'submit', payload: { choice: 'yes' } } as const;

export type Mode = (typeof modes)[number];
export type RetryShape = 'node' | 'defaults' | 'compiled' | 'runnable';
export interface AskingCache {
  readonly source: 'node' | 'defaults';
  readonly store: InMemoryCache;
}
export type Ask = (value: unknown, config: LangGraphRunnableConfig) => Submission;
export interface AskSites {
  helper: Ask;
  surface: Ask;
  raw: Ask;
}
export type BuildNode = (
  ask: AskSites,
) => (config: LangGraphRunnableConfig) => unknown[] | Promise<unknown[]>;
export interface Candidate {
  wrap(ask: AskSites): AskSites;
  instrument(graph: LangGraphGraph): LangGraphGraph;
}

interface ScriptedQuestion {
  surfaceId: string;
  viewRevision: string;
  component: string;
  props: { id: string; choices: string[] };
}

interface ScriptedSurface {
  format: 'galaxie.surface/1';
  region: string;
  a2uiSurfaceId: string;
  catalogId: string;
  revision: number;
  specVersion: string;
  specRevision: string;
  status: 'live';
  components: {
    root: { id: string; component: string; children: string[] };
    child: { id: string; component: string; text: string };
  };
  dataModel: { amount: number };
}

interface ReplayFixture {
  saver: MemorySaver;
  start(): Promise<ExecutorEvent[]>;
  pending(register?: (value: unknown) => void): Promise<PendingInteraction | undefined>;
  resume(interactionId: InteractionId, submission?: Submission): Promise<ExecutorEvent[]>;
}

export function question(id: string): ScriptedQuestion {
  return {
    surfaceId: 'main',
    viewRevision: 'v1',
    component: 'tests.Question/v1',
    props: { id, choices: ['yes', 'no'] },
  };
}

export function surfaceRecord(): ScriptedSurface {
  return {
    format: 'galaxie.surface/1',
    region: 'main',
    a2uiSurfaceId: 'question',
    catalogId: 'tests',
    revision: 1,
    specVersion: '0.8',
    specRevision: 'test',
    status: 'live',
    components: {
      root: { id: 'root', component: 'Column', children: ['child'] },
      child: { id: 'child', component: 'Text', text: 'original' },
    },
    dataModel: { amount: 10 },
  };
}

async function collect(source: AsyncIterable<ExecutorEvent>): Promise<ExecutorEvent[]> {
  const events: ExecutorEvent[] = [];
  for await (const event of source) events.push(event);
  return events;
}

function runRequest(command: RunCommand): RunRequest {
  return {
    command,
    sessionId: session,
    runId: 'spike-run' as RunRequest['runId'],
    signal: new AbortController().signal,
    limits: { steps: 20 },
    trace: { recordsText: false, start: () => ({ end() {} }) },
    capabilities: { call: async () => undefined },
    models: {
      begin: async () => {
        throw new Error('Unexpected model call.');
      },
    },
    registerRestoredData: () => {},
  };
}

export function graphFor(
  mode: Mode,
  saver: MemorySaver,
  build: BuildNode,
  candidate?: Candidate,
  retry?: RetryShape,
  cache?: AskingCache,
): LangGraphGraph {
  const sites: AskSites = {
    helper: requestInteraction,
    surface: requestSurface,
    raw: (value) => interrupt<unknown, Submission>(value),
  };
  const run = build(candidate?.wrap(sites) ?? sites);
  const node = async (_state: unknown, config: LangGraphRunnableConfig) => ({
    answers: await run(config),
  });
  const retryPolicy = {
    initialInterval: 1,
    maxAttempts: retryAttempts,
    jitter: false,
    logWarning: false,
  };
  const builder = new StateGraph(Annotation.Root({ answers: Annotation<unknown[]> }));
  if (retry === 'defaults') builder.setNodeDefaults({ retryPolicy });
  if (cache?.source === 'defaults') builder.setNodeDefaults({ cachePolicy: true });
  const graph = builder
    .addNode(
      'questions',
      retry === 'runnable'
        ? RunnableLambda.from(node).withRetry({ stopAfterAttempt: retryAttempts })
        : node,
      cache?.source === 'node'
        ? { cachePolicy: true }
        : retry === 'node'
          ? { retryPolicy }
          : undefined,
    )
    .addEdge(START, 'questions')
    .addEdge('questions', END)
    .compile({ checkpointer: saver, ...(cache === undefined ? {} : { cache: cache.store }) });
  if (retry === 'compiled') graph.retryPolicy = retryPolicy;
  return graph.withConfig({ durability: mode });
}

export function reopenSaver(previous: MemorySaver): MemorySaver {
  const reopened = new MemorySaver();
  reopened.storage = structuredClone(previous.storage);
  reopened.writes = structuredClone(previous.writes);
  return reopened;
}

export async function fixture(
  mode: Mode,
  build: BuildNode,
  saver = new MemorySaver(),
  candidate?: Candidate,
): Promise<ReplayFixture> {
  const graph = graphFor(mode, saver, build, candidate);
  const executor = await createLangGraphAdapter().prepare(
    () => candidate?.instrument(graph) ?? graph,
    { chatModels: {} },
    { signal: new AbortController().signal },
  );
  return {
    saver,
    start: () => collect(executor.run(runRequest({ type: 'start', input: {} }))),
    pending: (register?: (value: unknown) => void) =>
      executor.pending(session, { registerRestoredData: register ?? (() => {}) }),
    resume: (interactionId: InteractionId, submission: Submission = answer) =>
      collect(executor.run(runRequest({ type: 'resume', interactionId, ...submission }))),
  };
}
