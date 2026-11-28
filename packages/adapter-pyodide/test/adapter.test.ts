// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import {
  createRuntime,
  defineAgentDefinition,
  GalaxieError,
  galaxieField,
  type ModelCall,
  type RunEvent,
  type RunRequest,
  type RuntimeOptions,
} from '@galaxie-ai/core';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, type StandardMessageStructure } from '@langchain/core/messages';
import { afterEach, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createSpanRecorder, serializeSpans } from '../../core/test/span-tree.js';
import { MockChatModel } from '../../models/src/mock.js';
import {
  createPyodideAdapter,
  type PyodideChatModel,
  type PyodideServices,
  type PyodideWorkerPort,
} from '../src/adapter.js';
import {
  BRIDGE_VERSION,
  type BridgeMessage,
  encodeBridge,
  failure,
  type ModelPayload,
  parseBridge,
  success,
} from '../src/bridge.js';
import { pydanticAiDriver } from '../src/pydantic-ai-driver.js';

type MessageListener = (event: { readonly data: unknown }) => void;
class FixtureWorker implements PyodideWorkerPort {
  readonly sent: BridgeMessage[] = [];
  readonly listeners: Set<MessageListener> = new Set();
  readonly errors: Set<() => void> = new Set();
  pendingData: unknown = { interrupts: [] };
  terminated: boolean = false;
  bootAutomatically: boolean = true;
  pendingAutomatically: boolean = true;
  handle: ((message: BridgeMessage) => void) | undefined;
  postMessage(raw: string): void {
    const message = parseBridge(raw);
    this.sent.push(message);
    if (message.kind === 'request' && message.op === 'boot' && this.bootAutomatically) {
      queueMicrotask(() =>
        this.emit(
          success(message, {
            coldStartMs: 3,
          }),
        ),
      );
    } else if (
      message.kind === 'request' &&
      message.op === 'pending' &&
      this.pendingAutomatically
    ) {
      queueMicrotask(() => this.emit(success(message, this.pendingData)));
    } else this.handle?.(message);
  }
  emit(message: BridgeMessage): void {
    for (const listener of this.listeners) listener({ data: encodeBridge(message) });
  }
  addEventListener(type: 'message' | 'error', listener: MessageListener | (() => void)): void {
    if (type === 'message') this.listeners.add(listener as MessageListener);
    else this.errors.add(listener as () => void);
  }
  removeEventListener(type: 'message' | 'error', listener: MessageListener | (() => void)): void {
    if (type === 'message') this.listeners.delete(listener as MessageListener);
    else this.errors.delete(listener as () => void);
  }
  terminate(): void {
    this.terminated = true;
  }
}
const fixtureOrigin = typeof location === 'undefined' ? 'http://127.0.0.1:1234' : location.origin;
const descriptor = {
  baseUrl: `${fixtureOrigin}/agent/`,
  files: ['agent.py'],
  module: 'agent',
  entry: 'create_agent',
};
const preparation = {
  signal: new AbortController().signal,
  models: { roles: ['answer'], providers: { model: { credential: false } } },
};
function setup(
  workers: FixtureWorker[],
  framework?: 'pydantic-ai' | 'dspy' | 'adk',
  onWorker?: (worker: FixtureWorker, index: number) => void,
): ReturnType<typeof createPyodideAdapter> {
  return createPyodideAdapter({
    ...(framework === undefined ? {} : { framework }),
    createWorker: () => {
      const worker = new FixtureWorker();
      onWorker?.(worker, workers.length);
      workers.push(worker);
      return worker;
    },
    runtimeUrl: '/local/pyodide/',
    wheelsUrl: `${fixtureOrigin}/wheels/`,
    localWheels: [],
  });
}
function model(text = 'checked reply'): BaseChatModel {
  return {
    invoke: vi.fn(
      async () =>
        new AIMessage<StandardMessageStructure>({
          content: text,
          usage_metadata: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
        }),
    ),
  } as unknown as BaseChatModel;
}
function request(
  signal = new AbortController().signal,
  credential?: string,
): { request: RunRequest; lease: ModelCall } {
  const lease: ModelCall = {
    providerId: 'model',
    destination: 'in-browser',
    maxTokens: 64,
    outputSafetyOutcome: undefined,
    ...(credential === undefined ? {} : { credential }),
    checkOutput: vi.fn(async () => {}),
    end: vi.fn(),
    fail: vi.fn(),
  };
  return {
    lease,
    request: {
      runId: 'run' as RunRequest['runId'],
      sessionId: 'session' as RunRequest['sessionId'],
      command: { type: 'start', input: { question: 'capital' } },
      signal,
      trace: {} as RunRequest['trace'],
      limits: { steps: 4 },
      models: { begin: vi.fn(async () => lease) },
      capabilities: { call: vi.fn(async () => ({ passages: [] })) },
    },
  };
}
async function collect(source: AsyncIterable<unknown>): Promise<unknown[]> {
  const events: unknown[] = [];
  for await (const event of source) events.push(event);
  return events;
}
function modelRoundTrip(
  worker: FixtureWorker,
  capability = false,
  options: ModelPayload['options'] = {},
  messages: ModelPayload['messages'] = [{ role: 'user', content: 'capital' }],
  rounds = 1,
): void {
  let run: BridgeMessage | undefined;
  let modelCalls = 0;
  const dispatchModel = (id: string): void =>
    worker.emit({
      v: BRIDGE_VERSION,
      kind: 'request',
      id,
      op: 'model',
      payload: { role: 'answer', messages, options },
    });
  worker.handle = (message) => {
    if (message.kind === 'request' && message.op === 'run') {
      run = message;
      modelCalls = 0;
      if (!capability) dispatchModel(`${message.id}/1`);
      else
        worker.emit({
          v: BRIDGE_VERSION,
          kind: 'request',
          id: `${message.id}/1`,
          op: 'capability',
          payload: {
            name: 'docs.search@1',
            input: { query: 'capital' },
            effectScope: 'parent:task|child:task',
          },
        });
    } else if (message.kind === 'response' && message.op === 'capability' && run) {
      if (!message.ok) worker.emit(failure(run, message.error.code, 'result'));
      else dispatchModel(`${run.id}/2`);
    } else if (message.kind === 'response' && message.op === 'model' && run) {
      if (message.ok && ++modelCalls < rounds) dispatchModel(`${run.id}/next-${modelCalls}`);
      else
        worker.emit(
          message.ok
            ? success(run, { output: message.payload }, 'result')
            : failure(run, message.error.code, 'result'),
        );
    }
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const traceCredential = 'PYODIDE_HOST_CREDENTIAL_CANARY';

async function traceHarness(
  options: {
    readonly provider?: PyodideChatModel;
    readonly checkpoints?: PyodideServices['checkpoints'];
    readonly onWorker?: (worker: FixtureWorker, index: number) => void;
    readonly useTracer?: boolean;
    readonly runtime?: Pick<
      RuntimeOptions,
      'developmentTraceText' | 'dataPolicy' | 'budgets' | 'outputSafety'
    >;
  } = {},
) {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const { exporter, provider: tracerProvider } = createSpanRecorder();
  const runtime = createRuntime({
    appId: 'python-model-trace',
    executors: [setup(workers, undefined, options.onWorker)],
    outputSafety: () => 'allow',
    ...(options.useTracer === false ? {} : { tracerProvider }),
    ...options.runtime,
  });
  const implementation = options.provider ?? model();
  const chatModels = { model: implementation };
  const instance = await runtime.create(
    defineAgentDefinition({
      id: 'test/python-model-trace',
      version: '1.0.0',
      executor: 'langgraph-python',
      input: z.object({ question: z.string().meta(galaxieField({ label: 'public' })) }),
      models: { answer: { modality: 'text', languages: ['en'], defaultPolicy: 'local-only' } },
      capabilities: {
        optional: {
          'docs.search@1': {
            kind: 'read',
            input: z.object({ query: z.string() }),
            output: z.string().meta(galaxieField({ label: 'private-user' })),
          },
        },
      },
    }),
    {
      principalScope: 'fixture',
      agent: descriptor,
      services: {
        chatModels,
        ...(options.checkpoints === undefined ? {} : { checkpoints: options.checkpoints }),
      },
      models: {
        providers: {
          model: {
            destination: 'in-browser',
            modality: 'text',
            features: ['streaming', 'tool-calling'],
            languages: ['en'],
            pricing: { inputPerToken: 0, outputPerToken: 0 },
            ...(typeof implementation === 'function' ? { credential: true } : {}),
          },
        },
        roles: { answer: { providers: ['model'], allow: ['in-browser'], maxTokens: 64 } },
        getCredential: () => traceCredential,
      },
      bindings: {
        'docs.search@1': {
          kind: 'read',
          destination: 'in-browser',
          timeoutMs: 5000,
          concurrency: 1,
          grantScope: 'instance',
          approval: 'none',
          retry: 'none',
          invoke: async () => 'private history',
        },
      },
    },
  );
  await instance.prepare();
  const worker = workers[0];
  if (!worker) throw new Error('Missing fixture Worker.');
  const spans = () => exporter.getFinishedSpans();
  const chats = () => spans().filter((span) => span.attributes['gen_ai.operation.name'] === 'chat');
  const roots = () =>
    spans().filter((span) => span.attributes['gen_ai.operation.name'] === 'invoke_agent');
  const dispose = async (): Promise<void> => {
    await runtime.dispose();
    await tracerProvider.shutdown();
  };
  const run = async (): Promise<readonly RunEvent[]> => {
    const { runId } = await instance.start({ question: 'capital' });
    const events: RunEvent[] = [];
    for await (const event of instance.events(runId)) events.push(event);
    return events;
  };
  return { worker, workers, chatModels, instance, dispose, run, spans, chats, roots };
}

test('records the brokered model call under the segment root with validated usage', async () => {
  const { worker, run, roots, chats, dispose } = await traceHarness();
  try {
    modelRoundTrip(worker);
    expect(await run()).toContainEqual(expect.objectContaining({ type: 'output' }));
    const [root] = roots();
    const models = chats();
    expect(models).toHaveLength(1);
    expect(models[0]?.parentSpanContext?.spanId).toBe(root?.spanContext().spanId);
    expect(models[0]?.attributes).toMatchObject({
      'gen_ai.usage.input_tokens': 3,
      'gen_ai.usage.output_tokens': 2,
      'galaxie.step.status': 'ok',
    });
    expectNoModelText(models[0]?.attributes);
  } finally {
    await dispose();
  }
});

function expectNoModelText(attributes: unknown): void {
  expect(attributes).not.toHaveProperty(['gen_ai.input.messages']);
  expect(attributes).not.toHaveProperty(['gen_ai.output.messages']);
}

const traceText = { developmentTraceText: { destination: 'user-device' } } as const;

test('streaming produces two model spans with final usage while public events match the untraced run', async () => {
  const provider = {
    invoke: vi.fn(),
    async *stream() {
      yield new AIMessageChunk('part ');
      yield new AIMessageChunk<StandardMessageStructure>({
        content: 'two',
        usage_metadata: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
      });
    },
  } as unknown as BaseChatModel;
  const observed: unknown[] = [];
  for (const useTracer of [false, true]) {
    const { worker, run, roots, chats, dispose } = await traceHarness({ provider, useTracer });
    try {
      modelRoundTrip(worker, false, { stream: true }, undefined, 2);
      const handle = worker.handle;
      worker.handle = (message) => {
        if (message.kind === 'notify' && message.op === 'model-chunk') {
          const runId = message.id.split('/')[0];
          worker.emit({
            ...message,
            id: `${runId}/delta-${worker.sent.length}`,
            op: 'stream',
            payload: [[], 'messages', message.payload],
          });
        } else handle?.(message);
      };
      const events = await run();
      const deltas = events.filter((event) => event.type === 'stream');
      expect(deltas.map((event) => event.data)).toEqual(
        ['part ', 'two', 'part ', 'two'].map((content) => ({ content })),
      );
      const final = events.at(-1);
      expect(final).toMatchObject({ type: 'output', output: { content: 'part two' } });
      observed.push([
        deltas.map(({ executor, path, mode, data }) => ({ executor, path, mode, data })),
        final?.type === 'output' ? final.output : undefined,
      ]);
      expect(chats()).toHaveLength(useTracer ? 2 : 0);
      for (const span of chats()) {
        expect(span.parentSpanContext?.spanId).toBe(roots()[0]?.spanContext().spanId);
        expect(span.attributes).toMatchObject({
          'gen_ai.usage.input_tokens': 4,
          'gen_ai.usage.output_tokens': 2,
          'galaxie.step.status': 'ok',
        });
      }
    } finally {
      await dispose();
    }
  }
  expect(observed[1]).toEqual(observed[0]);
});

test.each([
  ['provider', 'unavailable'],
  ['final block', 'denied'],
  ['stream block', 'denied'],
  ['invalid reply', 'unsupported'],
  ['invalid usage', 'invalid'],
] as const)('settles a failed Pyodide model span once for %s', async (problem, code) => {
  const provider = model();
  const errorCanary = 'PYODIDE_PROVIDER_ERROR_CANARY';
  if (problem === 'provider') vi.mocked(provider.invoke).mockRejectedValue(new Error(errorCanary));
  if (problem === 'invalid reply')
    vi.mocked(provider.invoke).mockResolvedValue(
      new AIMessageChunk({ content: [{ type: 'text', text: 'invalid content' }] }),
    );
  if (problem === 'invalid usage')
    vi.mocked(provider.invoke).mockResolvedValue(
      new AIMessageChunk<StandardMessageStructure>({
        content: 'invalid usage',
        usage_metadata: { input_tokens: 4, output_tokens: 2, total_tokens: 8 },
      }),
    );
  if (problem === 'stream block')
    Object.assign(provider, {
      async *stream() {
        yield new AIMessageChunk('blocked chunk');
      },
    });
  const { worker, run, chats, spans, dispose } = await traceHarness({
    provider,
    runtime: {
      ...traceText,
      outputSafety: () => (problem.endsWith('block') ? 'block' : 'allow'),
    },
  });
  try {
    modelRoundTrip(worker, false, problem === 'stream block' ? { stream: true } : {});
    expect((await run()).at(-1)).toMatchObject({ type: 'error', error: { code } });
    expect(chats()).toHaveLength(1);
    expect(chats()[0]?.status.code).toBe(2);
    expect(chats()[0]?.attributes).toMatchObject({
      'galaxie.step.status': 'error',
      'error.type': 'GalaxieError',
    });
    expect(chats()[0]?.attributes).not.toHaveProperty(['gen_ai.output.messages']);
    if (problem.endsWith('block'))
      expect(chats()[0]?.attributes['galaxie.output_safety']).toBe('blocked');
    expect(serializeSpans(spans())).not.toContain(errorCanary);
  } finally {
    await dispose();
  }
});

test.each(['cancel', 'dispose', 'worker loss'] as const)(
  'settles an in-flight model span once on %s',
  async (action) => {
    const delayed = Promise.withResolvers<AIMessageChunk>();
    const entered = Promise.withResolvers<void>();
    const provider = model();
    vi.mocked(provider.invoke).mockImplementation(() => {
      entered.resolve();
      return delayed.promise;
    });
    const { worker, instance, dispose, chats } = await traceHarness({
      provider,
      runtime: traceText,
    });
    modelRoundTrip(worker);
    const handle = worker.handle;
    worker.handle = (message) => {
      if (message.kind === 'request' && message.op === 'abort') worker.emit(success(message, null));
      else handle?.(message);
    };
    try {
      const { runId } = await instance.start({ question: 'capital' });
      const events = collect(instance.events(runId));
      await entered.promise;
      if (action === 'cancel') await instance.cancel(runId);
      else if (action === 'dispose') await instance.dispose();
      else for (const listener of worker.errors) listener();
      const status = action === 'worker loss' ? 'error' : 'cancelled';
      expect((await events).at(-1)).toMatchObject({ type: status });
      delayed.resolve(new AIMessageChunk('ignored late reply'));
      await Promise.resolve();
      expect(chats()).toHaveLength(1);
      expect(chats()[0]?.attributes['galaxie.step.status']).toBe(status);
      expect(chats()[0]?.attributes['error.type']).toBe(
        status === 'error' ? 'GalaxieError' : undefined,
      );
      expect(chats()[0]?.status.code).toBe(status === 'error' ? 2 : 0);
      expect(chats()[0]?.attributes).not.toHaveProperty(['gen_ai.output.messages']);
    } finally {
      await dispose();
    }
  },
);

test.each(['output', 'interaction'] as const)(
  'closes an in-flight Pyodide span as an error when the segment yields %s',
  async (terminal) => {
    const entered = Promise.withResolvers<void>();
    const delayed = Promise.withResolvers<AIMessageChunk>();
    const provider = model();
    vi.mocked(provider.invoke).mockImplementation(() => {
      entered.resolve();
      return delayed.promise;
    });
    const { worker, instance, chats, roots, dispose } = await traceHarness({
      provider,
      runtime: traceText,
    });
    modelRoundTrip(worker);
    const handle = worker.handle;
    worker.handle = (message) => {
      if (message.kind === 'request' && message.op === 'run') {
        void entered.promise.then(() => {
          if (terminal === 'interaction') worker.pendingData = tracePending();
          worker.emit(
            success(
              message,
              terminal === 'output' ? { output: 'done' } : { interrupted: true },
              'result',
            ),
          );
        });
      }
      handle?.(message);
    };
    try {
      const { runId } = await instance.start({ question: 'capital' });
      for await (const event of instance.events(runId)) {
        if (event.type === terminal || event.type === 'error') break;
      }
      await vi.waitFor(() =>
        expect(roots()[0]?.attributes['galaxie.run.status']).toBe(
          terminal === 'output' ? 'succeeded' : 'waiting_input',
        ),
      );
      expect(chats()).toHaveLength(1);
      expect(chats()[0]?.attributes).toMatchObject({
        'galaxie.step.status': 'error',
        'error.type': 'GalaxieError',
      });
      delayed.resolve(
        new AIMessageChunk<StandardMessageStructure>({
          content: 'late reply',
          usage_metadata: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
        }),
      );
      await Promise.resolve();
      expect(chats()).toHaveLength(1);
      expect(chats()[0]?.attributes).not.toHaveProperty(['gen_ai.usage.input_tokens']);
      expect(chats()[0]?.attributes).not.toHaveProperty(['gen_ai.output.messages']);
    } finally {
      delayed.resolve(new AIMessageChunk('late reply'));
      await dispose();
    }
  },
);

test.each([
  ['start', 'success'],
  ['end', 'success'],
  ['start', 'failure'],
  ['end', 'failure'],
] as const)(
  'keeps Pyodide lease settlement on a recorder %s error after provider %s',
  async (at, outcome) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const provider = model();
    if (outcome === 'failure')
      vi.mocked(provider.invoke).mockRejectedValue(new Error('provider failure'));
    const { request: run, lease } = request();
    const fail = (): never => {
      throw new Error('recorder failure');
    };
    const start = vi.fn(at === 'start' ? fail : () => ({ end: fail }));
    const prepared = await setup(workers).prepare(
      descriptor,
      { chatModels: { model: provider } },
      preparation,
    );
    const worker = workers[0];
    if (worker === undefined) throw new Error('Missing fixture Worker.');
    modelRoundTrip(worker);
    try {
      const events = await collect(prepared.run({ ...run, trace: { recordsText: true, start } }));
      expect(start).toHaveBeenCalledOnce();
      if (outcome === 'success') {
        expect(events.at(-1)).toMatchObject({ type: 'output' });
        expect(lease.end).toHaveBeenCalledExactlyOnceWith({ inputTokens: 3, outputTokens: 2 });
        expect(lease.fail).not.toHaveBeenCalled();
      } else {
        expect(events.at(-1)).toMatchObject({ type: 'error' });
        expect(lease.fail).toHaveBeenCalledOnce();
        expect(lease.end).not.toHaveBeenCalled();
      }
    } finally {
      await prepared.dispose();
    }
  },
);

test('settles a failed model call before the agent continues and succeeds', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const provider = model();
  vi.mocked(provider.invoke).mockRejectedValueOnce(new Error('provider failure'));
  const prepared = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: provider } },
    preparation,
  );
  const worker = workers[0];
  if (worker === undefined) throw new Error('Missing fixture Worker.');
  const { request: run, lease } = request();
  const end = vi.fn();
  const start = vi.fn(() => ({ end }));
  const failed = Promise.withResolvers<{ segment: BridgeMessage; code: string }>();
  modelRoundTrip(worker);
  const handle = worker.handle;
  let segment: BridgeMessage | undefined;
  worker.handle = (message) => {
    if (message.kind === 'request' && message.op === 'run') segment = message;
    if (message.kind === 'response' && message.op === 'model' && !message.ok && segment) {
      failed.resolve({ segment, code: message.error.code });
      return;
    }
    handle?.(message);
  };
  try {
    const events = collect(prepared.run({ ...run, trace: { recordsText: true, start } }));
    const reply = await failed.promise;
    expect(reply.code).toBe('unavailable');
    // The agent has the failure but has yet to send its final result.
    expect(start).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'error',
        errorType: 'GalaxieError',
      }),
    );
    expect(lease.fail).toHaveBeenCalledOnce();
    expect(lease.end).not.toHaveBeenCalled();
    worker.emit(success(reply.segment, { output: 'recovered' }, 'result'));
    expect(await events).toEqual([{ type: 'output', output: 'recovered' }]);
    expect(end).toHaveBeenCalledOnce();
    expect(lease.fail).toHaveBeenCalledOnce();
  } finally {
    await prepared.dispose();
  }
});

test.each(['missing provider', 'no tool binding', 'no reservation', 'settlement budget'] as const)(
  'traces dispatches only and preserves successful usage through %s',
  async (problem) => {
    const provider = model();
    const { worker, run, chatModels, chats, dispose } = await traceHarness({
      provider,
      runtime: {
        ...(problem === 'no reservation' ? { budgets: { tokens: 0 } } : {}),
        ...(problem === 'settlement budget' ? { budgets: { tokens: 64 } } : {}),
      },
    });
    try {
      if (problem === 'missing provider') Reflect.deleteProperty(chatModels, 'model');
      if (problem === 'settlement budget')
        vi.mocked(provider.invoke).mockResolvedValue(
          new AIMessageChunk<StandardMessageStructure>({
            content: 'used tokens',
            usage_metadata: { input_tokens: 64, output_tokens: 14, total_tokens: 78 },
          }),
        );
      modelRoundTrip(worker, false, problem === 'no tool binding' ? { tools: offeredTools } : {});
      const handle = worker.handle;
      worker.handle = (message) => {
        if (message.kind === 'request' && message.op === 'abort')
          worker.emit(success(message, null));
        else handle?.(message);
      };
      const code =
        problem === 'missing provider'
          ? 'unavailable'
          : problem === 'no tool binding'
            ? 'unsupported'
            : 'budget_exceeded';
      expect((await run()).at(-1)).toMatchObject({ type: 'error', error: { code } });
      if (problem === 'settlement budget') {
        expect(chats()).toHaveLength(1);
        expect(chats()[0]?.attributes).toMatchObject({
          'galaxie.step.status': 'ok',
          'gen_ai.usage.input_tokens': 64,
          'gen_ai.usage.output_tokens': 14,
        });
      } else {
        expect(provider.invoke).not.toHaveBeenCalled();
        expect(chats()).toEqual([]);
      }
    } finally {
      await dispose();
    }
  },
);

test.each(['headers', 'body'] as const)(
  'source preparation times out while waiting for %s and does not boot a Worker',
  async (phase) => {
    vi.useFakeTimers();
    const workers: FixtureWorker[] = [];
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      signal = init.signal as AbortSignal;
      if (phase === 'headers') {
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal?.reason), { once: true });
        });
      }
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            signal?.addEventListener('abort', () => controller.error(signal?.reason), {
              once: true,
            });
          },
        }),
      );
    });
    const preparing = setup(workers).prepare(
      descriptor,
      { chatModels: { model: model() } },
      preparation,
    );
    const rejected = expect(preparing).rejects.toMatchObject({
      code: 'timeout',
      message: 'The operation timed out.',
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    expect(signal?.aborted).toBe(true);
    expect(workers).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test('source preparation preserves explicit cancellation and clears its deadline', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const workers: FixtureWorker[] = [];
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    const signal = init.signal as AbortSignal;
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const preparing = setup(workers).prepare(
    descriptor,
    { chatModels: { model: model() } },
    { ...preparation, signal: controller.signal },
  );
  const rejected = expect(preparing).rejects.toMatchObject({ code: 'cancelled' });
  controller.abort();
  await rejected;
  expect(workers).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

test('records only projected checked text and metadata from the resolved provider with tools bound', async () => {
  const provider = model();
  const bound = {
    invoke: vi.fn(
      async () =>
        new AIMessage({
          content: 'checked reply',
          response_metadata: { model_name: 'responded' },
          tool_calls: [
            { id: 'output-call', name: 'double', args: { q: 'OUTPUT_ARGUMENT_CANARY' } },
          ],
        }),
    ),
  };
  provider.bindTools = vi.fn(() => bound as unknown as BaseChatModel);
  provider.getLsParams = vi.fn<BaseChatModel['getLsParams']>((options) => ({
    ls_model_type: 'chat',
    ls_provider: 'observed',
    ls_model_name: options.stop?.[0] ?? 'missing-stop',
  }));
  const factory = vi.fn(() => provider);
  const { worker, run, chats, spans, dispose } = await traceHarness({
    provider: factory,
    runtime: traceText,
  });
  try {
    modelRoundTrip(worker, false, { tools: offeredTools, stop: ['request-model'] }, [
      { role: 'system', content: 'instructions' },
      { role: 'user', content: 'question' },
      {
        role: 'assistant',
        content: 'assistant text',
        toolCalls: [
          {
            id: 'input-call',
            type: 'function',
            function: { name: 'double', arguments: '{"q":"INPUT_ARGUMENT_CANARY"}' },
          },
        ],
      },
      { role: 'tool', content: 'TOOL_RESULT_CANARY', tool_call_id: 'input-call' },
    ]);
    expect((await run()).at(-1)).toMatchObject({ type: 'output' });
    expect(factory).toHaveBeenCalledExactlyOnceWith({ credential: traceCredential });
    expect(bound.invoke).toHaveBeenCalledOnce();
    expect(chats()).toHaveLength(1);
    expect(chats()[0]?.attributes).toMatchObject({
      'gen_ai.provider.name': 'observed',
      'gen_ai.request.model': 'request-model',
      'gen_ai.response.model': 'responded',
      'galaxie.model.provider': 'model',
      'galaxie.destination.class': 'in-browser',
      'galaxie.output_safety': 'allowed',
      'gen_ai.input.messages': JSON.stringify([
        { role: 'system', parts: [{ type: 'text', content: 'instructions' }] },
        { role: 'user', parts: [{ type: 'text', content: 'question' }] },
        { role: 'assistant', parts: [{ type: 'text', content: 'assistant text' }] },
      ]),
      'gen_ai.output.messages': JSON.stringify([
        { role: 'assistant', parts: [{ type: 'text', content: 'checked reply' }] },
      ]),
    });
    expect(chats()[0]?.attributes).not.toHaveProperty(['gen_ai.usage.input_tokens']);
    expect(chats()[0]?.attributes).not.toHaveProperty(['gen_ai.usage.output_tokens']);
    expect(serializeSpans(chats())).not.toMatch(
      /INPUT_ARGUMENT_CANARY|OUTPUT_ARGUMENT_CANARY|TOOL_RESULT_CANARY/,
    );
    expect(serializeSpans(spans())).not.toContain(traceCredential);
  } finally {
    await dispose();
  }
});

test('omits each over-limit model text attribute but keeps a short call in the same segment', async () => {
  const long = '😀\\"'.repeat(70);
  const provider = model('short reply');
  vi.mocked(provider.invoke).mockResolvedValueOnce(new AIMessageChunk(long));
  const { worker, run, chats, dispose } = await traceHarness({
    provider,
    runtime: {
      ...traceText,
      budgets: { payloadBytes: 128 },
    },
  });
  try {
    modelRoundTrip(worker, false, {}, [{ role: 'user', content: long }]);
    const handle = worker.handle;
    worker.handle = (message) => {
      if (message.kind === 'response' && message.op === 'model' && message.id.endsWith('/1')) {
        // Replay the second worker request with a short prompt in the same run.
        const id = message.id.split('/')[0];
        worker.emit({
          v: BRIDGE_VERSION,
          kind: 'request',
          id: `${id}/2`,
          op: 'model',
          payload: {
            role: 'answer',
            messages: [{ role: 'user', content: 'short' }],
            options: {},
          },
        });
      } else handle?.(message);
    };
    expect((await run()).at(-1)).toMatchObject({ type: 'output' });
    expect(chats()).toHaveLength(2);
    expectNoModelText(chats()[0]?.attributes);
    expect(chats()[1]?.attributes).toMatchObject({
      'gen_ai.input.messages': JSON.stringify([
        { role: 'user', parts: [{ type: 'text', content: 'short' }] },
      ]),
      'gen_ai.output.messages': JSON.stringify([
        { role: 'assistant', parts: [{ type: 'text', content: 'short reply' }] },
      ]),
    });
  } finally {
    await dispose();
  }
});

test('withholds model text across a later run on the same session as a private capability result', async () => {
  const { worker, instance, run, chats, roots, dispose } = await traceHarness({
    runtime: traceText,
  });
  try {
    const history: ModelPayload['messages'] = [
      { role: 'user', content: 'carried private history' },
    ];
    modelRoundTrip(worker, true, {}, history);
    expect((await run()).at(-1)).toMatchObject({ type: 'output' });
    expect(instance.getSnapshot().run?.labels).toContain('private-user');
    pausingModelRoundTrip(worker, history);
    const { runId } = await instance.start({ question: 'capital' });
    await submitPause(instance, runId, true);
    expect(instance.getSnapshot().run?.labels).toEqual(['public']);
    expect(chats()).toHaveLength(3);
    expect(roots()).toHaveLength(3);
    for (const span of chats()) {
      expectNoModelText(span.attributes);
      expect(span.attributes['gen_ai.usage.input_tokens']).toBe(3);
    }
  } finally {
    await dispose();
  }
});

const tracePending = (): unknown => ({
  interrupts: [{ id: 'pending-id', value: interactionRequest }],
});

function pausingModelRoundTrip(worker: FixtureWorker, messages?: ModelPayload['messages']): void {
  modelRoundTrip(worker, false, {}, messages);
  const handle = worker.handle;
  let segment: Extract<BridgeMessage, { kind: 'request' }> | undefined;
  worker.handle = (message) => {
    if (message.kind === 'request' && message.op === 'run') segment = message;
    if (message.kind === 'response' && message.op === 'model' && message.ok && segment) {
      if ((segment.payload as { resume?: unknown }).resume === undefined) {
        worker.pendingData = tracePending();
        worker.emit(success(segment, { interrupted: true }, 'result'));
        return;
      }
      worker.pendingData = { interrupts: [] };
    }
    handle?.(message);
  };
}

async function submitPause(
  instance: Awaited<ReturnType<typeof traceHarness>>['instance'],
  runId: RunRequest['runId'],
  payload: string | boolean,
  beforeDispatch?: () => void,
): Promise<void> {
  let interaction: Extract<RunEvent, { type: 'interaction' }>['interaction'] | undefined;
  for await (const event of instance.events(runId)) {
    if (event.type === 'interaction') {
      interaction = event.interaction;
      break;
    }
  }
  if (interaction === undefined) throw new Error('The fixture did not pause.');
  beforeDispatch?.();
  expect(
    await instance.dispatch({
      ...interaction,
      instanceId: instance.instanceId,
      runId,
      action: 'submit',
      payload,
    }),
  ).toMatchObject({ status: 'accepted' });
  expect((await collect(instance.events(runId))).at(-1)).toMatchObject({ type: 'output' });
}

function traceCheckpoint(value: unknown) {
  return {
    sessionId: (value as { sessionId: string }).sessionId,
    id: 'saved-checkpoint',
    namespace: '',
    parentId: null,
    checkpoint: { type: 'bytes', bytes: new TextEncoder().encode('stored history') },
    metadata: { type: 'bytes', bytes: new Uint8Array() },
    writes: [],
    parentWrites: [],
  };
}

function readTraceCheckpoint(
  worker: FixtureWorker,
  parent: Extract<BridgeMessage, { kind: 'request' }>,
  op: 'get' | 'list',
): void {
  worker.emit({
    v: BRIDGE_VERSION,
    kind: 'request',
    id: `${parent.id}/checkpoint`,
    op: 'checkpoint',
    payload: { op, sessionId: (parent.payload as { threadId: string }).threadId, namespace: '' },
  });
}

test.each([
  ['get', true],
  ['get', false],
  ['list', true],
  ['list', false],
] as const)(
  'checks stored history from a checkpoint %s with history present = %s',
  async (op, found) => {
    const request = vi.fn(async (value: unknown) => {
      const tuple = traceCheckpoint(value);
      if (op === 'get') return found ? tuple : null;
      return found ? [tuple] : [];
    });
    const { worker, run, chats, dispose } = await traceHarness({
      checkpoints: { request },
      runtime: traceText,
    });
    try {
      modelRoundTrip(worker);
      const handle = worker.handle;
      let start: BridgeMessage | undefined;
      worker.handle = (message) => {
        if (message.kind === 'request' && message.op === 'run') {
          start = message;
          readTraceCheckpoint(worker, message, op);
        } else if (
          message.kind === 'response' &&
          message.op === 'checkpoint' &&
          message.ok &&
          start
        )
          handle?.(start);
        else handle?.(message);
      };
      expect((await run()).at(-1)).toMatchObject({ type: 'output' });
      expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ op }));
      expect(chats()).toHaveLength(1);
      if (found) expectNoModelText(chats()[0]?.attributes);
      else
        expect(chats()[0]?.attributes).toMatchObject({
          'gen_ai.input.messages': JSON.stringify([
            { role: 'user', parts: [{ type: 'text', content: 'capital' }] },
          ]),
          'gen_ai.output.messages': JSON.stringify([
            { role: 'assistant', parts: [{ type: 'text', content: 'checked reply' }] },
          ]),
        });
      expect(chats()[0]?.attributes['gen_ai.usage.input_tokens']).toBe(3);
    } finally {
      await dispose();
    }
  },
);

test.each(['fresh', 'fresh after Worker replacement', 'stored history before pause'] as const)(
  'uses the run eligibility across a pause with %s',
  async (source) => {
    const checkpoint = vi.fn(async (value: unknown) => traceCheckpoint(value));
    const storedHistory = source === 'stored history before pause';
    const replaceWorker = source === 'fresh after Worker replacement';
    const configure = (worker: FixtureWorker, index: number): void => {
      pausingModelRoundTrip(worker);
      if (index > 0) worker.pendingData = tracePending();
      const handle = worker.handle;
      worker.pendingAutomatically = false;
      let awaitingCheckpoint: Extract<BridgeMessage, { kind: 'request' }> | undefined;
      worker.handle = (message) => {
        if (message.kind === 'request' && (message.op === 'pending' || message.op === 'run')) {
          const resuming = (message.payload as { resume?: unknown }).resume !== undefined;
          if (message.op === 'pending' || resuming || storedHistory) {
            awaitingCheckpoint = message;
            readTraceCheckpoint(worker, message, 'get');
            return;
          }
        } else if (
          message.kind === 'response' &&
          message.op === 'checkpoint' &&
          awaitingCheckpoint
        ) {
          expect(message.ok).toBe(true);
          const parent = awaitingCheckpoint;
          awaitingCheckpoint = undefined;
          if (parent.op === 'pending') worker.emit(success(parent, worker.pendingData));
          else if ((parent.payload as { resume?: unknown }).resume !== undefined) handle?.(parent);
          else {
            worker.pendingData = tracePending();
            worker.emit(success(parent, { interrupted: true }, 'result'));
          }
          return;
        }
        handle?.(message);
      };
    };
    const { worker, workers, instance, chats, dispose } = await traceHarness({
      checkpoints: { request: checkpoint },
      runtime: traceText,
      onWorker: configure,
    });
    try {
      const { runId } = await instance.start({ question: 'capital' });
      await submitPause(instance, runId, true, () => {
        if (replaceWorker) for (const listener of worker.errors) listener();
      });
      expect(workers).toHaveLength(replaceWorker ? 2 : 1);
      if (replaceWorker) {
        expect(worker.terminated).toBe(true);
        expect(workers[1]?.sent).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ kind: 'response', op: 'checkpoint', ok: true }),
          ]),
        );
      }
      expect(instance.getSnapshot().run?.labels).toEqual(['public']);
      expect(checkpoint.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(chats()).toHaveLength(storedHistory ? 1 : 2);
      for (const { attributes } of chats()) {
        if (storedHistory) expectNoModelText(attributes);
        else {
          expect(attributes).toHaveProperty(['gen_ai.input.messages']);
          expect(attributes).toHaveProperty(['gen_ai.output.messages']);
        }
      }
    } finally {
      await dispose();
    }
  },
);

test.each(['immediately', 'after a failed reboot'] as const)(
  'withholds model text when the Worker is lost and the same session starts again %s',
  async (restart) => {
    const failedReboot = restart === 'after a failed reboot';
    const { worker, workers, run, chats, dispose } = await traceHarness({
      runtime: traceText,
      onWorker: (created, index) => {
        if (failedReboot && index === 1) {
          created.bootAutomatically = false;
          created.handle = (message) => {
            if (message.kind === 'request' && message.op === 'boot')
              created.emit(failure(message, 'unavailable'));
          };
        } else modelRoundTrip(created);
      },
    });
    try {
      expect((await run()).at(-1)).toMatchObject({ type: 'output' });
      for (const listener of worker.errors) listener();
      if (failedReboot) expect((await run()).at(-1)).toMatchObject({ type: 'error' });
      expect((await run()).at(-1)).toMatchObject({ type: 'output' });
      expect(workers).toHaveLength(failedReboot ? 3 : 2);
      expect(chats()).toHaveLength(2);
      expect(chats()[0]?.attributes).toHaveProperty(['gen_ai.input.messages']);
      expectNoModelText(chats()[1]?.attributes);
    } finally {
      await dispose();
    }
  },
);

test.each([
  'on an executor that did not see the start',
  'after a newer start on the same session',
  'under a different run ID on an eligible session',
] as const)('withholds model text on resume %s with a text-enabled recorder', async (prior) => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const prepared = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: model() } },
    preparation,
  );
  const worker = workers[0];
  if (worker === undefined) throw new Error('Missing fixture Worker.');
  const { request: run } = request();
  const end = vi.fn();
  const start = vi.fn(() => ({ end }));
  const trace = { recordsText: true, start };
  const newerStart = prior === 'after a newer start on the same session';
  const differentRun = prior === 'under a different run ID on an eligible session';
  try {
    if (newerStart || differentRun) {
      pausingModelRoundTrip(worker);
      expect((await collect(prepared.run({ ...run, trace }))).at(-1)).toMatchObject({
        type: 'interaction',
      });
      expect(start).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ input: expect.any(Array) }),
      );
    } else worker.pendingData = tracePending();
    modelRoundTrip(worker);
    if (newerStart) {
      expect(
        (await collect(prepared.run({ ...run, trace, runId: 'newer' as RunRequest['runId'] }))).at(
          -1,
        ),
      ).toMatchObject({ type: 'output' });
      expect(start).toHaveBeenNthCalledWith(
        2,
        expect.not.objectContaining({ input: expect.anything() }),
      );
    }
    const runId = differentRun ? ('different' as RunRequest['runId']) : run.runId;
    expect(
      (await collect(prepared.run({ ...run, runId, trace, command: traceResume }))).at(-1),
    ).toMatchObject({
      type: 'output',
    });
    expect(start).toHaveBeenCalledTimes(newerStart ? 3 : differentRun ? 2 : 1);
    expect(start).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ input: expect.anything() }),
    );
    expect(end).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ output: expect.anything() }),
    );
  } finally {
    await prepared.dispose();
  }
});

const traceResume = {
  type: 'resume',
  interactionId: 'pending-id',
  action: 'submit',
  payload: true,
} as RunRequest['command'];

test.each(['pending read', 'unseen resume'] as const)(
  'remembers session history after a %s and withholds text on the next start',
  async (source) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const checkpoint = vi.fn(async (value: unknown) => traceCheckpoint(value));
    const prepared = await setup(workers).prepare(
      descriptor,
      { chatModels: { model: model() }, checkpoints: { request: checkpoint } },
      preparation,
    );
    const worker = workers[0];
    if (worker === undefined) throw new Error('Missing fixture Worker.');
    const { request: run } = request();
    const end = vi.fn();
    const start = vi.fn(() => ({ end }));
    const trace = { recordsText: true, start };
    try {
      if (source === 'pending read') {
        worker.pendingAutomatically = false;
        let pending: Extract<BridgeMessage, { kind: 'request' }> | undefined;
        worker.handle = (message) => {
          if (message.kind === 'request' && message.op === 'pending') {
            pending = message;
            readTraceCheckpoint(worker, message, 'get');
          } else if (message.kind === 'response' && message.op === 'checkpoint' && pending) {
            expect(message.ok).toBe(true);
            worker.emit(success(pending, tracePending()));
          }
        };
        await expect(prepared.pending(run.sessionId)).resolves.toMatchObject({
          interactionId: 'pending-id',
        });
        expect(start).not.toHaveBeenCalled();
      } else {
        worker.pendingData = tracePending();
        modelRoundTrip(worker);
        expect(await collect(prepared.run({ ...run, trace, command: traceResume }))).toMatchObject([
          { type: 'output' },
        ]);
        expect(start).toHaveBeenCalledOnce();
      }
      modelRoundTrip(worker);
      const runId = 'following-start' as RunRequest['runId'];
      expect(await collect(prepared.run({ ...run, runId, trace }))).toMatchObject([
        { type: 'output' },
      ]);
      expect(start).toHaveBeenCalledTimes(source === 'pending read' ? 1 : 2);
      expect(checkpoint).toHaveBeenCalledTimes(source === 'pending read' ? 1 : 0);
      expect(start).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ input: expect.anything() }),
      );
      expect(end).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ output: expect.anything() }),
      );
    } finally {
      await prepared.dispose();
    }
  },
);

test('keeps model input and omits output when stored history is found during the call', async () => {
  const provider = model();
  const entered = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<AIMessageChunk>();
  vi.mocked(provider.invoke).mockImplementation(() => {
    entered.resolve();
    return delayed.promise;
  });
  const { worker, run, chats, dispose } = await traceHarness({
    provider,
    checkpoints: { request: async (value) => traceCheckpoint(value) },
    runtime: traceText,
  });
  try {
    modelRoundTrip(worker);
    const handle = worker.handle;
    worker.handle = (message) => {
      if (message.kind === 'request' && message.op === 'run') {
        void entered.promise.then(() => readTraceCheckpoint(worker, message, 'get'));
      } else if (message.kind === 'response' && message.op === 'checkpoint') {
        expect(message.ok).toBe(true);
        delayed.resolve(new AIMessageChunk('late reply'));
      }
      handle?.(message);
    };
    expect((await run()).at(-1)).toMatchObject({ type: 'output' });
    expect(chats()).toHaveLength(1);
    expect(chats()[0]?.attributes).toHaveProperty(['gen_ai.input.messages']);
    expect(chats()[0]?.attributes).not.toHaveProperty(['gen_ai.output.messages']);
  } finally {
    await dispose();
  }
});

test.each(['submitted', 'restored'] as const)(
  'uses the resumed segment root and withholds %s model text',
  async (source) => {
    const { worker, instance, chats, roots, dispose } = await traceHarness({ runtime: traceText });
    pausingModelRoundTrip(worker);
    try {
      if (source === 'restored') worker.pendingData = tracePending();
      const started =
        source === 'restored'
          ? await instance.restore()
          : await instance.start({ question: 'capital' });
      if (started === undefined) throw new Error('The fixture did not restore.');
      await submitPause(
        instance,
        started.runId,
        source === 'submitted' ? 'private submission' : true,
      );
      const expected = source === 'submitted' ? 2 : 1;
      expect(chats()).toHaveLength(expected);
      expect(roots()).toHaveLength(expected);
      for (const [index, span] of chats().entries()) {
        expect(span.parentSpanContext?.spanId).toBe(roots()[index]?.spanContext().spanId);
        expect(span.attributes['galaxie.step.status']).toBe('ok');
      }
      expectNoModelText(chats().at(-1)?.attributes);
      if (source === 'submitted') {
        expect(roots()[0]?.attributes['galaxie.run.status']).toBe('waiting_input');
        expect(chats()[0]?.attributes).toHaveProperty(['gen_ai.input.messages']);
      }
    } finally {
      await dispose();
    }
  },
);

test('source preparation cancels a pending download when another source is unavailable', async () => {
  const workers: FixtureWorker[] = [];
  const pendingSignals: AbortSignal[] = [];
  vi.stubGlobal('fetch', async (url: URL, { signal }: RequestInit) => {
    if (url.pathname.endsWith('/agent.py')) return new Response(null, { status: 503 });
    if (signal == null) throw new Error('Expected a signal for the pending source request.');
    pendingSignals.push(signal);
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  await expect(
    setup(workers).prepare(
      { ...descriptor, files: ['agent.py', 'sibling.py'] },
      { chatModels: { model: model() } },
      preparation,
    ),
  ).rejects.toMatchObject({ code: 'unavailable' });
  expect(pendingSignals.map((signal) => signal.aborted)).toEqual([true]);
  expect(workers).toHaveLength(0);
});

test('source preparation leaves every download signal live after the bodies were read', async () => {
  const workers: FixtureWorker[] = [];
  const signals: AbortSignal[] = [];
  vi.stubGlobal('fetch', async (_url: URL, { signal }: RequestInit) => {
    if (signal == null) throw new Error('Expected a signal for the source request.');
    signals.push(signal);
    return new Response('def create_agent(): pass');
  });
  await setup(workers).prepare(
    { ...descriptor, files: ['agent.py', 'sibling.py'] },
    { chatModels: { model: model() } },
    preparation,
  );
  expect(signals).toHaveLength(2);
  expect(signals.map((signal) => signal.aborted)).toEqual([false, false]);
});

const offeredTools: NonNullable<ModelPayload['options']['tools']> = [
  { type: 'function', function: { name: 'double', parameters: { type: 'object' } } },
];

test('framework selection declares only the implemented features and selects the boot driver', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const adapter = setup(workers, 'pydantic-ai');
  const dspy = setup([], 'dspy');
  expect(dspy.id).toBe('dspy-python');
  expect(dspy.features).toEqual({
    streaming: true,
    interrupts: true,
    resume: true,
    checkpoints: true,
    subgraphs: false,
  });
  const adk = setup([], 'adk');
  expect(adk.id).toBe('adk-python');
  expect(adk.features).toEqual({
    streaming: true,
    interrupts: true,
    resume: true,
    checkpoints: true,
    subgraphs: false,
  });
  expect(adapter.id).toBe('pydantic-ai-python');
  expect(adapter.features).toEqual({
    streaming: true,
    interrupts: true,
    resume: true,
    checkpoints: true,
    subgraphs: false,
  });
  expect(setup([]).features).toEqual({
    streaming: true,
    interrupts: true,
    resume: true,
    checkpoints: true,
    subgraphs: true,
  });
  const executor = await adapter.prepare(
    descriptor,
    { chatModels: { model: model() } },
    preparation,
  );
  expect(workers[0]?.sent[0]).toMatchObject({ op: 'boot', payload: { framework: 'pydantic-ai' } });
  await executor.dispose();
});

test('pydantic-ai driver forwards streams only through one literal empty path', () => {
  const message = 'Re-derive the stream-path rule and revise ADR-0018 when changing the driver.';
  expect(pydanticAiDriver.match(/\bnotify_stream\s*\(/g), message).toHaveLength(1);
  expect(pydanticAiDriver, message).toMatch(/\bnotify_stream\s*\(\s*\[\s*\]\s*,/);
});

test('DSPy model steps stop in JavaScript before another lease or provider call', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const provider = model();
  const executor = await setup(workers, 'dspy').prepare(
    descriptor,
    { chatModels: { model: provider } },
    preparation,
  );
  const worker = workers[0];
  if (!worker) throw new Error('The fixture Worker is missing.');
  let running: BridgeMessage | undefined;
  let ordinal = 0;
  const dispatch = (): void => {
    if (!running) throw new Error('The fixture run is missing.');
    worker.emit({
      v: BRIDGE_VERSION,
      kind: 'request',
      op: 'model',
      id: `${running.id}/${++ordinal}`,
      payload: { role: 'answer', messages: [{ role: 'user', content: 'question' }], options: {} },
    });
  };
  worker.handle = (message) => {
    if (message.kind === 'request' && message.op === 'run') {
      running = message;
      dispatch();
    } else if (message.kind === 'response' && message.op === 'model' && running) {
      if (!message.ok) worker.emit(failure(running, message.error.code, 'result'));
      else if (ordinal === 1) dispatch();
      else worker.emit(success(running, { output: 'unexpected second call' }, 'result'));
    }
  };
  const run = request();
  expect(await collect(executor.run({ ...run.request, limits: { steps: 1 } }))).toMatchObject([
    { type: 'error', error: { code: 'budget_exceeded' } },
  ]);
  expect(run.request.models.begin).toHaveBeenCalledTimes(1);
  expect(provider.invoke).toHaveBeenCalledTimes(1);
  await executor.dispose();
});

test.each(['allowed', 'route-refused'] as const)(
  'a JSON Schema option requires structured output and reaches the provider: %s',
  async (outcome) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const provider = model('{"answer":"42"}');
    const executor = await setup(workers, 'adk').prepare(
      descriptor,
      { chatModels: { model: provider } },
      preparation,
    );
    const worker = workers[0];
    if (!worker) throw new Error('The fixture Worker is missing.');
    const jsonSchema = { type: 'object', properties: { answer: { type: 'string' } } };
    modelRoundTrip(worker, false, { jsonSchema });
    const run = request();
    if (outcome === 'route-refused')
      vi.mocked(run.request.models.begin).mockRejectedValue(
        new GalaxieError('unsupported', 'This operation is unsupported.'),
      );
    const result = await collect(executor.run(run.request));
    expect(run.request.models.begin).toHaveBeenCalledWith(
      'answer',
      expect.objectContaining({ requires: ['structured-output'] }),
    );
    if (outcome === 'allowed') {
      expect(provider.invoke).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ jsonSchema, maxTokens: 64 }),
      );
      expect(result).toMatchObject([{ type: 'output', output: { content: '{"answer":"42"}' } }]);
    } else {
      expect(provider.invoke).not.toHaveBeenCalled();
      expect(result).toMatchObject([{ type: 'error', error: { code: 'unsupported' } }]);
    }
    await executor.dispose();
  },
);

test.each(['allowed', 'refused'] as const)(
  'a structured repair reaches the router before provider dispatch: %s',
  async (outcome) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const provider = model('{"answer":"42"}');
    const executor = await setup(workers, 'pydantic-ai').prepare(
      descriptor,
      { chatModels: { model: provider } },
      preparation,
    );
    const worker = workers[0];
    if (!worker) throw new Error('The fixture Worker is missing.');
    const jsonSchema = { type: 'object', properties: { answer: { type: 'string' } } };
    modelRoundTrip(worker, false, { jsonSchema, repairAttempt: 2 });
    const run = request();
    if (outcome === 'refused')
      vi.mocked(run.request.models.begin).mockRejectedValue(
        new GalaxieError('invalid', 'The request is invalid.'),
      );
    const result = await collect(executor.run(run.request));
    expect(run.request.models.begin).toHaveBeenCalledWith('answer', {
      signal: run.request.signal,
      requires: ['structured-output'],
      repairAttempt: 2,
    });
    if (outcome === 'allowed') {
      expect(provider.invoke).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ jsonSchema }),
      );
      expect(result).toMatchObject([{ type: 'output', output: { content: '{"answer":"42"}' } }]);
    } else {
      expect(provider.invoke).not.toHaveBeenCalled();
      expect(result).toMatchObject([{ type: 'error', error: { code: 'invalid' } }]);
    }
    await executor.dispose();
  },
);

test('a model request without a JSON Schema leaves the lease and provider options unchanged', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const provider = model();
  const executor = await setup(workers, 'pydantic-ai').prepare(
    descriptor,
    { chatModels: { model: provider } },
    preparation,
  );
  const worker = workers[0];
  if (!worker) throw new Error('The fixture Worker is missing.');
  modelRoundTrip(worker, false, { stop: ['END'] });
  const run = request();
  await collect(executor.run(run.request));
  expect(run.request.models.begin).toHaveBeenCalledWith('answer', {
    signal: run.request.signal,
  });
  const options = vi.mocked(provider.invoke).mock.calls[0]?.[1] as Record<string | symbol, unknown>;
  expect(Object.keys(options)).toEqual(['signal', 'maxTokens', 'stop']);
  expect(options['maxTokens']).toBe(64);
  await executor.dispose();
});

test.each([false, true])(
  'the lease output limit reaches every provider call (stream=%s)',
  async (stream) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const provider = new MockChatModel({ capital: { id: 'reply', text: 'checked reply' } });
    const executor = await setup(workers).prepare(
      descriptor,
      { chatModels: { model: provider } },
      preparation,
    );
    const worker = workers[0];
    if (!worker) throw new Error('The fixture Worker is missing.');
    try {
      for (const tools of [undefined, offeredTools]) {
        modelRoundTrip(worker, false, { stream, ...(tools === undefined ? {} : { tools }) });
        const run = request();
        expect(await collect(executor.run(run.request))).toMatchObject([
          { type: 'output', output: { content: 'checked reply' } },
        ]);
        expect(run.lease.end).toHaveBeenCalledExactlyOnceWith(undefined);
        expect(run.lease.fail).not.toHaveBeenCalled();
      }
      expect(provider.maxTokens).toEqual([64, 64]);
    } finally {
      await executor.dispose();
    }
  },
);

test.each(['allow', 'block', 'hook-error', 'no-bind'] as const)(
  'tool calls bind the leased provider and stay behind final output checks: %s',
  async (outcome) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const provider = model();
    vi.mocked(provider.invoke).mockResolvedValue(
      new AIMessageChunk({
        content: '',
        tool_calls: [{ id: 'one', name: 'double', args: { value: 'blocked' } }],
      }),
    );
    if (outcome !== 'no-bind') provider.bindTools = vi.fn(() => provider);
    const executor = await setup(workers).prepare(
      descriptor,
      { chatModels: { model: provider } },
      preparation,
    );
    const worker = workers[0];
    if (!worker) throw new Error('The fixture Worker is missing.');
    modelRoundTrip(worker, false, { tools: offeredTools, toolChoice: 'required' });
    const run = request();
    vi.mocked(run.lease.checkOutput).mockImplementation(async () => {
      if (outcome === 'block') throw new GalaxieError('denied', 'Policy denied the request.');
      if (outcome === 'hook-error') throw new Error('PRIVATE HOOK DETAIL');
    });
    const result = await collect(executor.run(run.request));
    expect(run.request.models.begin).toHaveBeenCalledWith(
      'answer',
      expect.objectContaining({ requires: ['tool-calling'] }),
    );
    expect(run.request.models.begin).toHaveBeenCalledTimes(1);
    if (outcome === 'allow') {
      expect(provider.bindTools).toHaveBeenCalledWith(offeredTools, { tool_choice: 'required' });
      expect(run.lease.checkOutput).toHaveBeenCalledWith('\n{"value":"blocked"}\none', {
        final: true,
      });
      expect(result).toMatchObject([
        {
          type: 'output',
          output: {
            content: '',
            toolCalls: [{ id: 'one', function: { arguments: '{"value":"blocked"}' } }],
          },
        },
      ]);
      expect(run.lease.end).toHaveBeenCalledTimes(1);
    } else {
      const code =
        outcome === 'block' ? 'denied' : outcome === 'hook-error' ? 'unavailable' : 'unsupported';
      expect(result).toMatchObject([{ type: 'error', error: { code } }]);
      expect(
        worker.sent
          .filter((message) => message.kind === 'response' && message.op === 'model')
          .every((message) => !('ok' in message) || !message.ok),
      ).toBe(true);
      expect(JSON.stringify(worker.sent)).not.toContain('PRIVATE HOOK DETAIL');
      expect(run.lease.fail).toHaveBeenCalledTimes(1);
      if (outcome === 'no-bind') expect(provider.invoke).not.toHaveBeenCalled();
    }
    await executor.dispose();
  },
);

test.each([true, false])(
  'split tool arguments are checked before forwarding the blocked fragment (indexed=%s)',
  async (indexed) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const provider = {
      async invoke() {
        return new AIMessage('');
      },
      bindTools: () => provider,
      async stream() {
        return (async function* () {
          yield new AIMessageChunk({
            content: '',
            tool_call_chunks: [
              {
                ...(indexed ? { index: 0 } : {}),
                id: 'one',
                name: 'double',
                args: '{"value":"blo',
              },
            ],
          });
          yield new AIMessageChunk({
            content: '',
            tool_call_chunks: [{ ...(indexed ? { index: 0 } : {}), args: 'cked"}' }],
          });
        })();
      },
    } as unknown as BaseChatModel;
    const executor = await setup(workers).prepare(
      descriptor,
      { chatModels: { model: provider } },
      preparation,
    );
    const worker = workers[0];
    if (!worker) throw new Error('The fixture Worker is missing.');
    modelRoundTrip(worker, false, { tools: offeredTools, stream: true });
    const run = request();
    vi.mocked(run.lease.checkOutput).mockImplementation(async (text) => {
      if (text.includes('blocked')) throw new GalaxieError('denied', 'Policy denied the request.');
    });
    expect(await collect(executor.run(run.request))).toMatchObject([
      { type: 'error', error: { code: 'denied' } },
    ]);
    const deltas = worker.sent.filter((message) => message.op === 'model-chunk');
    expect(deltas).toHaveLength(1);
    expect(deltas[0]).toMatchObject({
      payload: { content: '', toolCalls: [{ function: { arguments: '{"value":"blo' } }] },
    });
    expect(run.lease.checkOutput).toHaveBeenLastCalledWith('\n{"value":"blocked"}\none\ndouble', {
      final: false,
    });
    await executor.dispose();
  },
);

test.each(['block', 'hook-error'] as const)(
  'growing tool-call IDs stay behind stream output checks: %s',
  async (outcome) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const provider = {
      async invoke() {
        return new AIMessage('');
      },
      bindTools: () => provider,
      async *stream() {
        yield new AIMessageChunk({
          content: '',
          tool_call_chunks: [{ index: 0, id: 'BLOCK', name: 'double', args: '{"value":' }],
        });
        yield new AIMessageChunk({
          content: '',
          tool_call_chunks: [{ index: 0, id: 'ED_ID', args: '2}' }],
        });
      },
    } as unknown as BaseChatModel;
    const executor = await setup(workers, 'pydantic-ai').prepare(
      descriptor,
      { chatModels: { model: provider } },
      preparation,
    );
    const worker = workers[0];
    if (!worker) throw new Error('The fixture Worker is missing.');
    modelRoundTrip(worker, false, { tools: offeredTools, stream: true });
    const run = request();
    vi.mocked(run.lease.checkOutput).mockImplementation(async (text) => {
      if (text.includes('BLOCKED_ID')) {
        if (outcome === 'hook-error')
          throw new GalaxieError('unavailable', 'The requested service is unavailable.');
        throw new GalaxieError('denied', 'Policy denied the request.');
      }
    });
    expect(await collect(executor.run(run.request))).toMatchObject([
      { type: 'error', error: { code: outcome === 'block' ? 'denied' : 'unavailable' } },
    ]);
    const chunks = worker.sent.filter((message) => message.op === 'model-chunk');
    expect(chunks).toHaveLength(1);
    expect(JSON.stringify(chunks)).not.toContain('ED_ID');
    expect(run.lease.end).not.toHaveBeenCalled();
    expect(run.lease.fail).toHaveBeenCalledOnce();
    await executor.dispose();
  },
);

test('final checks retain complete tool arguments dropped by LangChain concatenation', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const provider = {
    async invoke() {
      return new AIMessage('');
    },
    bindTools: () => provider,
    async stream() {
      return (async function* () {
        yield new AIMessageChunk({
          content: '',
          tool_calls: [{ id: 'complete', name: 'double', args: { value: 'blocked' } }],
        });
        yield new AIMessageChunk({
          content: '',
          tool_call_chunks: [{ index: 0, id: 'fragment', name: 'double', args: '{"value":2}' }],
        });
      })();
    },
  } as unknown as BaseChatModel;
  const executor = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: provider } },
    preparation,
  );
  const worker = workers[0];
  if (!worker) throw new Error('The fixture Worker is missing.');
  modelRoundTrip(worker, false, { tools: offeredTools, stream: true });
  const run = request();
  vi.mocked(run.lease.checkOutput).mockImplementation(async (text, { final }) => {
    if (final && text.includes('blocked'))
      throw new GalaxieError('denied', 'Policy denied the request.');
  });
  expect(await collect(executor.run(run.request))).toMatchObject([
    { type: 'error', error: { code: 'denied' } },
  ]);
  expect(run.lease.checkOutput).toHaveBeenLastCalledWith(
    '\n{"value":"blocked"}{"value":2}\n\n{"value":2}\nfragment',
    {
      final: true,
    },
  );
  await executor.dispose();
});

test('final checks include normalized arguments returned after escaped streaming fragments', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const provider = {
    async invoke() {
      return new AIMessage('');
    },
    bindTools: () => provider,
    async stream() {
      return (async function* () {
        yield new AIMessageChunk({
          content: '',
          tool_call_chunks: [
            { index: 0, id: 'one', name: 'double', args: '{"value":"\\u0062locked"}' },
          ],
        });
      })();
    },
  } as unknown as BaseChatModel;
  const executor = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: provider } },
    preparation,
  );
  const worker = workers[0];
  if (!worker) throw new Error('The fixture Worker is missing.');
  modelRoundTrip(worker, false, { tools: offeredTools, stream: true });
  const run = request();
  vi.mocked(run.lease.checkOutput).mockImplementation(async (text) => {
    if (text.includes('blocked')) throw new GalaxieError('denied', 'Policy denied the request.');
  });
  expect(await collect(executor.run(run.request))).toMatchObject([
    { type: 'error', error: { code: 'denied' } },
  ]);
  expect(run.lease.checkOutput).toHaveBeenLastCalledWith(
    '\n{"value":"\\u0062locked"}\n\n{"value":"blocked"}\none',
    { final: true },
  );
  expect(
    worker.sent.filter((message) => message.kind === 'response' && message.op === 'model'),
  ).toMatchObject([{ ok: false, error: { code: 'denied' } }]);
  await executor.dispose();
});

test.each([
  { op: 'get', sessionId: 'session', allowed: true },
  { op: 'get', sessionId: 'other', allowed: false },
  { op: 'delete', sessionId: 'session', allowed: false },
])(
  'pending checkpoint context only permits same-session reads: %j',
  async ({ op, sessionId, allowed }) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const checkpoints = { request: vi.fn(async () => null) };
    const agent = await setup(workers).prepare(
      descriptor,
      { chatModels: { model: model() }, checkpoints },
      preparation,
    );
    const worker = workers[0];
    if (!worker) throw new Error('The fixture Worker is missing.');
    worker.pendingAutomatically = false;
    let pending: BridgeMessage | undefined;
    worker.handle = (message) => {
      if (message.kind === 'request' && message.op === 'pending') {
        pending = message;
        worker.emit({
          v: BRIDGE_VERSION,
          kind: 'request',
          op: 'checkpoint',
          id: `${message.id}/1`,
          payload: { op, sessionId, ...(op === 'get' ? { namespace: '' } : {}) },
        });
      } else if (message.kind === 'response' && message.op === 'checkpoint' && pending) {
        expect(message.ok).toBe(allowed);
        if (!message.ok) expect(message.error.code).toBe('stale');
        worker.emit(success(pending, { interrupts: [] }));
      }
    };
    try {
      expect(await agent.pending('session' as never)).toBeUndefined();
      expect(checkpoints.request).toHaveBeenCalledTimes(allowed ? 1 : 0);
    } finally {
      await agent.dispose();
    }
  },
);

test('validates descriptors and provider factories before fetching or constructing a Worker', async () => {
  const fetcher = vi.fn(async () => new Response('def create_agent(): pass'));
  vi.stubGlobal('fetch', fetcher);
  const workers: FixtureWorker[] = [];
  const adapter = setup(workers);
  expect(workers).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
  expect(adapter.features).toEqual({
    interrupts: true,
    resume: true,
    checkpoints: true,
    streaming: true,
    subgraphs: true,
  });
  await expect(
    adapter.prepare(
      { ...descriptor, files: ['../escape.py'] },
      { chatModels: { model: model() } },
      preparation,
    ),
  ).rejects.toMatchObject({ code: 'invalid' });
  await expect(adapter.prepare(descriptor, { chatModels: {} }, preparation)).rejects.toMatchObject({
    code: 'invalid',
  });
  await expect(
    adapter.prepare(descriptor, { chatModels: { model: () => model() } }, preparation),
  ).rejects.toMatchObject({ code: 'invalid' });
  expect(fetcher).not.toHaveBeenCalled();
  expect(workers).toEqual([]);
});

test.each([undefined, 'pydantic-ai'] as const)(
  'streams are delivered live with their executor, mode and path: %s',
  async (framework) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const agent = await setup(workers, framework).prepare(
      descriptor,
      { chatModels: {} },
      { signal: preparation.signal },
    );
    const worker = workers[0];
    if (!worker) throw new Error('Missing fixture Worker.');
    let running: BridgeMessage | undefined;
    worker.handle = (message) => {
      if (message.kind === 'request' && message.op === 'run') {
        running = message;
        worker.emit({
          v: BRIDGE_VERSION,
          kind: 'notify',
          id: `${message.id}/1`,
          op: 'stream',
          payload: [[], 'custom', { phase: 'working' }],
        });
      }
    };
    const iterator = agent.run(request().request)[Symbol.asyncIterator]();
    try {
      expect(await iterator.next()).toEqual({
        done: false,
        value: {
          type: 'stream',
          executor: framework === 'pydantic-ai' ? 'pydantic-ai-python' : 'langgraph-python',
          path: [],
          mode: 'custom',
          data: { phase: 'working' },
        },
      });
      if (!running) throw new Error('Missing run request.');
      worker.emit(success(running, { output: 'finished' }, 'result'));
      expect(await iterator.next()).toEqual({
        done: false,
        value: { type: 'output', output: 'finished' },
      });
      expect((await iterator.next()).done).toBe(true);
    } finally {
      await agent.dispose();
    }
  },
);

test.each([false, true])(
  'streamed model deltas pass growing and final output checks (block=%s)',
  async (block) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const visited: string[] = [];
    const provider = {
      invoke: vi.fn(),
      async *stream() {
        for (const content of ['allowed ', 'BLOCKED', ' LATER']) {
          visited.push(content);
          yield new AIMessageChunk<StandardMessageStructure>({
            content,
            usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          });
        }
      },
    } as unknown as BaseChatModel;
    const agent = await setup(workers).prepare(
      descriptor,
      { chatModels: { model: provider } },
      preparation,
    );
    const worker = workers[0];
    if (!worker) throw new Error('Missing fixture Worker.');
    modelRoundTrip(worker);
    const original = worker.handle;
    worker.handle = (message) => {
      if (message.kind === 'request' && message.op === 'run') {
        worker.emit({
          v: BRIDGE_VERSION,
          kind: 'request',
          op: 'model',
          id: `${message.id}/1`,
          payload: {
            role: 'answer',
            messages: [{ role: 'user', content: 'capital' }],
            options: { stream: true },
          },
        });
      } else original?.(message);
    };
    // Complete the fake graph from the terminal model response.
    const handle = worker.handle;
    worker.handle = (message) => {
      if (message.kind === 'response' && message.op === 'model') {
        const run = worker.sent.find((item) => item.kind === 'request' && item.op === 'run');
        if (!run) throw new Error('Missing run request.');
        worker.emit(
          message.ok
            ? success(run, { output: message.payload }, 'result')
            : failure(run, message.error.code, 'result'),
        );
      } else handle?.(message);
    };
    const run = request();
    vi.mocked(run.lease.checkOutput).mockImplementation(async (text) => {
      if (block && text.includes('BLOCKED'))
        throw new GalaxieError('denied', 'private hook detail');
    });
    try {
      const events = await collect(agent.run(run.request));
      expect(run.request.models.begin).toHaveBeenCalledWith('answer', {
        signal: run.request.signal,
        requires: ['streaming'],
      });
      const deltas = worker.sent
        .filter((item) => item.kind === 'notify' && item.op === 'model-chunk')
        .map((item) => ('payload' in item ? item.payload : undefined));
      expect(deltas).toEqual(
        (block ? ['allowed '] : ['allowed ', 'BLOCKED', ' LATER']).map((content) => ({ content })),
      );
      expect(run.lease.checkOutput).toHaveBeenCalledWith('allowed ', { final: false });
      if (block) {
        expect(events).toEqual([
          { type: 'error', error: { code: 'denied', message: 'Policy denied the request.' } },
        ]);
        expect(visited).toEqual(['allowed ', 'BLOCKED']);
        expect(JSON.stringify(worker.sent)).not.toContain('BLOCKED');
        expect(JSON.stringify(worker.sent)).not.toContain('private hook detail');
        expect(run.lease.fail).toHaveBeenCalledOnce();
        expect(run.lease.end).not.toHaveBeenCalled();
      } else {
        expect(events).toEqual([
          {
            type: 'output',
            output: {
              content: 'allowed BLOCKED LATER',
              usage: { input_tokens: 3, output_tokens: 3, total_tokens: 6 },
            },
          },
        ]);
        expect(run.lease.checkOutput).toHaveBeenLastCalledWith('allowed BLOCKED LATER', {
          final: true,
        });
        expect(run.lease.end).toHaveBeenCalledWith({ inputTokens: 3, outputTokens: 3 });
        expect(run.lease.fail).not.toHaveBeenCalled();
      }
      expect(provider.invoke).not.toHaveBeenCalled();
    } finally {
      await agent.dispose();
    }
  },
);

test('Worker termination does not finish settlement before an outstanding checkpoint commit', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const entered = Promise.withResolvers<void>();
  const commit = Promise.withResolvers<void>();
  const agent = await setup(workers).prepare(
    descriptor,
    {
      chatModels: { model: model() },
      checkpoints: {
        async request(): Promise<unknown> {
          entered.resolve();
          await commit.promise;
          return null;
        },
      },
    },
    preparation,
  );
  const worker = workers[0];
  if (!worker) throw new Error('The fixture Worker is missing.');
  worker.handle = (message) => {
    if (message.kind === 'request' && message.op === 'run')
      worker.emit({
        v: BRIDGE_VERSION,
        kind: 'request',
        op: 'checkpoint',
        id: `${message.id}/1`,
        payload: {
          op: 'put',
          sessionId: 'session',
          namespace: '',
          id: 'checkpoint',
          parentId: null,
          checkpoint: { type: 'null', bytes: '' },
          metadata: { type: 'null', bytes: '' },
          timestamp: '2026-10-30T00:00:00Z',
        },
      });
  };
  vi.useFakeTimers();
  const controller = new AbortController();
  let settled = false;
  const running = collect(agent.run(request(controller.signal).request)).then((events) => {
    settled = true;
    return events;
  });
  try {
    await entered.promise;
    controller.abort();
    await vi.advanceTimersByTimeAsync(500);
    expect(worker.terminated).toBe(true);
    expect(settled).toBe(false);
    commit.resolve();
    expect(await running).toEqual([]);
    expect(settled).toBe(true);
  } finally {
    commit.resolve();
    await running;
    await agent.dispose();
  }
});

test('routes capability task scopes and checked model replies while keeping credentials on the host', async () => {
  const fetcher = vi.fn(async () => new Response('def create_agent(): pass'));
  vi.stubGlobal('fetch', fetcher);
  const workers: FixtureWorker[] = [];
  const provider = model();
  const factory = vi.fn(() => provider);
  const agent = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: factory } },
    { ...preparation, models: { roles: ['answer'], providers: { model: { credential: true } } } },
  );
  const worker = workers[0];
  if (!worker) throw new Error('Missing fixture Worker.');
  modelRoundTrip(worker, true);
  const run = request(undefined, 'HOST-ONLY-CREDENTIAL');
  expect(await collect(agent.run(run.request))).toEqual([
    {
      type: 'output',
      output: {
        content: 'checked reply',
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      },
    },
  ]);
  expect(fetcher).toHaveBeenCalledWith(
    new URL('agent.py', descriptor.baseUrl),
    expect.objectContaining({ credentials: 'omit', redirect: 'error' }),
  );
  expect(run.request.capabilities.call).toHaveBeenCalledWith(
    'docs.search@1',
    { query: 'capital' },
    { signal: run.request.signal, effectScope: 'parent:task|child:task' },
  );
  expect(run.request.models.begin).toHaveBeenCalledWith('answer', { signal: run.request.signal });
  expect(factory).toHaveBeenCalledWith({ credential: 'HOST-ONLY-CREDENTIAL' });
  expect(run.lease.checkOutput).toHaveBeenCalledWith('checked reply', { final: true });
  expect(run.lease.end).toHaveBeenCalledWith({ inputTokens: 3, outputTokens: 2 });
  expect(run.lease.fail).not.toHaveBeenCalled();
  expect(JSON.stringify(worker.sent)).not.toContain('HOST-ONLY-CREDENTIAL');
  expect(await agent.pending('session' as RunRequest['sessionId'])).toBeUndefined();
  await agent.dispose();
  expect(worker.terminated).toBe(true);
});

test('optional provider token details do not change bridge usage totals', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const provider = {
    invoke: async () =>
      new AIMessage<StandardMessageStructure>({
        content: 'checked reply',
        usage_metadata: {
          input_tokens: 3,
          output_tokens: 2,
          total_tokens: 5,
          input_token_details: { cache_read: 1 },
          output_token_details: { reasoning: 1 },
        },
      }),
  } as unknown as BaseChatModel;
  const agent = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: provider } },
    preparation,
  );
  const worker = workers[0];
  if (!worker) throw new Error('Missing fixture Worker.');
  modelRoundTrip(worker);
  const run = request();
  try {
    expect(await collect(agent.run(run.request))).toEqual([
      {
        type: 'output',
        output: {
          content: 'checked reply',
          usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
        },
      },
    ]);
    expect(run.lease.end).toHaveBeenCalledWith({ inputTokens: 3, outputTokens: 2 });
    expect(run.lease.fail).not.toHaveBeenCalled();
  } finally {
    await agent.dispose();
  }
});

test('a denied output never enters a Worker reply and preserves the fixed error code', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const agent = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: model('BLOCKED-PRIVATE-REPLY') } },
    preparation,
  );
  const worker = workers[0];
  if (!worker) throw new Error('Missing fixture Worker.');
  modelRoundTrip(worker);
  const run = request();
  vi.mocked(run.lease.checkOutput).mockRejectedValue(
    new GalaxieError('denied', 'untrusted hook detail'),
  );
  expect(await collect(agent.run(run.request))).toEqual([
    { type: 'error', error: { code: 'denied', message: 'Policy denied the request.' } },
  ]);
  expect(JSON.stringify(worker.sent)).not.toContain('BLOCKED-PRIVATE-REPLY');
  expect(JSON.stringify(worker.sent)).not.toContain('untrusted hook detail');
  expect(run.lease.fail).toHaveBeenCalledOnce();
  expect(run.lease.end).not.toHaveBeenCalled();
  await agent.dispose();
});

test('broker failures cross as fixed codes without invoking the model', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const provider = model();
  const agent = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: provider } },
    preparation,
  );
  const worker = workers[0];
  if (!worker) throw new Error('Missing fixture Worker.');
  modelRoundTrip(worker, true);
  const run = request();
  vi.mocked(run.request.capabilities.call).mockRejectedValue(
    new GalaxieError('invalid', 'private broker detail'),
  );
  expect(await collect(agent.run(run.request))).toEqual([
    { type: 'error', error: { code: 'invalid', message: 'The request is invalid.' } },
  ]);
  expect(provider.invoke).not.toHaveBeenCalled();
  expect(JSON.stringify(worker.sent)).not.toContain('private broker detail');
  await agent.dispose();
});

test('routed model failures preserve fixed codes without exposing provider details', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const provider = model();
  vi.mocked(provider.invoke).mockRejectedValue(
    new GalaxieError('unavailable', 'private provider detail'),
  );
  const agent = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: provider } },
    preparation,
  );
  const worker = workers[0];
  if (!worker) throw new Error('Missing fixture Worker.');
  modelRoundTrip(worker);
  const run = request();
  expect(await collect(agent.run(run.request))).toEqual([
    {
      type: 'error',
      error: { code: 'unavailable', message: 'The requested service is unavailable.' },
    },
  ]);
  expect(run.lease.fail).toHaveBeenCalledOnce();
  expect(worker.sent.map(encodeBridge).join('\n')).not.toContain('private provider detail');
  await agent.dispose();
});

test.each(['start', 'resume'] as const)(
  'abort during %s settles while an uncooperative model reply is ignored',
  async (command) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const delayed = Promise.withResolvers<AIMessage>();
    const invoke = vi.fn(() => delayed.promise);
    const provider = { invoke } as unknown as BaseChatModel;
    const agent = await setup(workers).prepare(
      descriptor,
      { chatModels: { model: provider } },
      preparation,
    );
    const worker = workers[0];
    if (!worker) throw new Error('Missing fixture Worker.');
    modelRoundTrip(worker);
    const original = worker.handle;
    worker.handle = (message) => {
      if (message.kind === 'request' && message.op === 'abort') worker.emit(success(message, null));
      else original?.(message);
    };
    const controller = new AbortController();
    const run = request(controller.signal);
    if (command === 'resume') {
      worker.pendingData = {
        interrupts: [{ id: 'one', value: interactionRequest }],
      };
      run.request = {
        ...run.request,
        command: { type: 'resume', interactionId: 'one' as never, action: 'submit', payload: {} },
      };
    }
    const events = collect(agent.run(run.request));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
    controller.abort();
    expect(await events).toEqual([]);
    expect(worker.terminated).toBe(true);
    await expect(agent.pending(run.request.sessionId)).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(run.lease.fail).toHaveBeenCalledOnce();
    delayed.resolve(new AIMessage('LATE-REPLY'));
    await Promise.resolve();
    await Promise.resolve();
    expect(JSON.stringify(worker.sent)).not.toContain('LATE-REPLY');
    await agent.dispose();
  },
);

test('a nonresponsive Worker is terminated at the liveness bound and the next run boots fresh', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const agent = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: model() } },
    preparation,
  );
  const first = workers[0];
  if (!first) throw new Error('Missing fixture Worker.');
  const controller = new AbortController();
  const running = collect(agent.run(request(controller.signal).request));
  await vi.waitFor(() => expect(first.sent.some((message) => message.op === 'run')).toBe(true));
  vi.useFakeTimers();
  controller.abort();
  await vi.advanceTimersByTimeAsync(499);
  expect(first.terminated).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await running).toEqual([]);
  expect(first.terminated).toBe(true);
  vi.useRealTimers();
  const next = collect(agent.run(request().request));
  await vi.waitFor(() => expect(workers).toHaveLength(2));
  const second = workers[1];
  if (!second) throw new Error('Missing replacement Worker.');
  await vi.waitFor(() => expect(second.sent.some((message) => message.op === 'run')).toBe(true));
  const run = second.sent.find((message) => message.kind === 'request' && message.op === 'run');
  if (!run) throw new Error('Missing replacement run.');
  second.emit(success(run, { output: { recovered: true } }, 'result'));
  expect(await next).toEqual([{ type: 'output', output: { recovered: true } }]);
  await agent.dispose();
});

test('cancelling preparation terminates a Worker whose boot has not completed', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const worker = new FixtureWorker();
  worker.bootAutomatically = false;
  const controller = new AbortController();
  const adapter = createPyodideAdapter({
    createWorker: () => worker,
    runtimeUrl: '/local/pyodide/',
    wheelsUrl: `${fixtureOrigin}/wheels/`,
    localWheels: [],
  });
  const prepared = adapter.prepare(
    descriptor,
    { chatModels: { model: model() } },
    { ...preparation, signal: controller.signal },
  );
  const rejected = expect(prepared).rejects.toMatchObject({
    code: 'cancelled',
    message: 'The operation was cancelled.',
  });
  await vi.waitFor(() => expect(worker.sent.some((message) => message.op === 'boot')).toBe(true));
  controller.abort();
  await rejected;
  expect(worker.terminated).toBe(true);
});

test.each([
  '{"v":"unknown","secret":"private worker detail"}',
  '{"v":"galaxie.bridge/v1","kind":"response","id":"run-2","op":"result","ok":true,"payload":{"output":{}}}',
  '{"v":"galaxie.bridge/v2","kind":"request","id":"one","op":"unknown","payload":{}}',
  '{"v":"galaxie.bridge/v2","kind":"notify","id":"one","op":"stream","payload":[[],"updates",{}]}',
])('an invalid or unexpected Worker envelope terminates the connection: %s', async (raw) => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const agent = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: model() } },
    preparation,
  );
  const worker = workers[0];
  if (!worker) throw new Error('Missing fixture Worker.');
  const running = collect(agent.run(request().request));
  await vi.waitFor(() => expect(worker.sent.some((message) => message.op === 'run')).toBe(true));
  for (const listener of worker.listeners) listener({ data: raw });
  expect(await running).toEqual([
    { type: 'error', error: { code: 'invalid', message: 'The request is invalid.' } },
  ]);
  expect(worker.terminated).toBe(true);
  await agent.dispose();
});

const interactionRequest = {
  surfaceId: 'main',
  viewRevision: 'r1',
  component: 'conformance.Question/v1',
  props: { question: 'Continue?' },
};

test.each([undefined, 'pydantic-ai'] as const)(
  'reads pending state and resumes once: %s',
  async (framework) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const agent = await setup(workers, framework).prepare(
      descriptor,
      { chatModels: { model: model() } },
      preparation,
    );
    const worker = workers[0];
    if (!worker) throw new Error('Missing fixture Worker.');
    worker.handle = (message) => {
      if (message.kind !== 'request' || message.op !== 'run') return;
      const payload = message.payload as { resume?: unknown; threadId: string };
      expect(payload.threadId).toBe('session');
      if (payload.resume) {
        expect(payload.resume).toEqual({
          interactionId: 'pending-id',
          action: 'submit',
          payload: false,
        });
        worker.pendingData = { interrupts: [] };
        worker.emit(success(message, { output: { answer: false } }, 'result'));
      } else {
        worker.pendingData = {
          interrupts: [{ id: 'pending-id', value: interactionRequest }],
        };
        worker.emit(success(message, { interrupted: true }, 'result'));
      }
    };
    const initial = request().request;
    expect(await collect(agent.run(initial))).toEqual([
      {
        type: 'interaction',
        interaction: {
          interactionId: 'pending-id',
          ...interactionRequest,
        },
      },
    ]);
    expect(await agent.pending(initial.sessionId)).toEqual({
      interactionId: 'pending-id',
      ...interactionRequest,
    });
    const resumed: RunRequest = {
      ...initial,
      command: {
        type: 'resume',
        interactionId: 'pending-id' as never,
        action: 'submit',
        payload: false,
      },
    };
    if (framework === 'pydantic-ai') {
      expect(
        await collect(
          agent.run({
            ...resumed,
            command: {
              type: 'resume',
              interactionId: 'wrong' as never,
              action: 'submit',
              payload: false,
            },
          }),
        ),
      ).toEqual([
        { type: 'error', error: { code: 'stale', message: 'The request targets stale state.' } },
      ]);
      expect(worker.sent.filter((message) => message.op === 'run')).toHaveLength(1);
    }
    expect(await collect(agent.run(resumed))).toEqual([
      { type: 'output', output: { answer: false } },
    ]);
    expect(await agent.pending(initial.sessionId)).toBeUndefined();
    expect(await collect(agent.run(resumed))).toEqual([
      {
        type: 'error',
        error: {
          code: framework === 'pydantic-ai' ? 'stale' : 'unsupported',
          message:
            framework === 'pydantic-ai'
              ? 'The request targets stale state.'
              : 'This operation is unsupported.',
        },
      },
    ]);
    expect(worker.sent.filter((message) => message.op === 'run')).toHaveLength(2);
    await agent.dispose();
  },
);

test('pending rejects parallel, ID-less and static interrupts and validates the request in JavaScript', async () => {
  vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
  const workers: FixtureWorker[] = [];
  const agent = await setup(workers).prepare(
    descriptor,
    { chatModels: { model: model() } },
    preparation,
  );
  const worker = workers[0];
  if (!worker) throw new Error('Missing fixture Worker.');
  for (const interrupts of [
    [
      { id: 'one', value: interactionRequest },
      { id: 'two', value: interactionRequest },
    ],
    [{ value: interactionRequest }],
  ]) {
    worker.pendingData = { interrupts };
    await expect(agent.pending('session' as never)).rejects.toMatchObject({ code: 'unsupported' });
  }
  worker.pendingData = {
    interrupts: [{ id: 'one', value: { ...interactionRequest, component: 'invalid' } }],
  };
  await expect(agent.pending('session' as never)).rejects.toMatchObject({ code: 'invalid' });
  worker.pendingData = { interrupts: [] };
  expect(await agent.pending('session' as never)).toBeUndefined();
  worker.handle = (message) => {
    if (message.kind === 'request' && message.op === 'run')
      worker.emit(success(message, { interrupted: true }, 'result'));
  };
  expect(await collect(agent.run(request().request))).toEqual([
    { type: 'error', error: { code: 'unsupported', message: 'This operation is unsupported.' } },
  ]);
  await agent.dispose();
});

test.each([
  [undefined, 'abort'],
  [undefined, 'crash'],
  ['pydantic-ai', 'abort'],
  ['pydantic-ai', 'crash'],
] as const)(
  'lost paused state for %s after %s fails unavailable without booting a fresh Worker',
  async (framework, reason) => {
    vi.stubGlobal('fetch', async () => new Response('def create_agent(): pass'));
    const workers: FixtureWorker[] = [];
    const agent = await setup(workers, framework).prepare(
      descriptor,
      { chatModels: { model: model() } },
      preparation,
    );
    const worker = workers[0];
    if (!worker) throw new Error('Missing fixture Worker.');
    worker.handle = (message) => {
      if (message.kind === 'request' && message.op === 'run') {
        worker.pendingData = {
          interrupts: [{ id: 'one', value: interactionRequest }],
        };
        worker.emit(success(message, { interrupted: true }, 'result'));
      }
    };
    const controller = new AbortController();
    const initial = request(controller.signal).request;
    expect(await collect(agent.run(initial))).toHaveLength(1);
    if (reason === 'abort') controller.abort();
    else for (const error of worker.errors) error();
    await expect(agent.pending(initial.sessionId)).rejects.toMatchObject({
      code: 'unavailable',
      message: 'The requested service is unavailable.',
    });
    expect(
      await collect(
        agent.run({
          ...request().request,
          command: { type: 'resume', interactionId: 'one' as never, action: 'submit', payload: {} },
        }),
      ),
    ).toEqual([
      {
        type: 'error',
        error: { code: 'unavailable', message: 'The requested service is unavailable.' },
      },
    ]);
    expect(workers).toHaveLength(1);
    await agent.dispose();
  },
);
