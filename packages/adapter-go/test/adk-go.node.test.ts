// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import {
  createRuntime,
  defineAgentDefinition,
  type ExecutorEvent,
  type ModelCall,
  type RunEvent,
  type RunRequest,
  type RuntimeOptions,
} from '@galaxie-ai/core';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createSpanRecorder, serializeSpans } from '../../core/test/span-tree.js';
import { createMockLatch, MockChatModel } from '../../models/src/mock.js';
import { adapterFailure } from '../src/errors.js';
import { createGoAdapter, type GoAgent } from '../src/index.js';
import { MAX_BRIDGE_BYTES } from '../src/protocol.js';
import * as goStream from '../src/stream.js';
import { MAX_DELTA_LENGTH } from '../src/stream.js';
import {
  collect,
  FakeGoWorker,
  failResult,
  okResult,
  type Program,
  pausedResult,
} from './support-go.js';

const agent: GoAgent = {
  wasm: { url: 'http://127.0.0.1/go/agent.wasm', sha256: 'a'.repeat(64), bytes: 1024 },
  entry: 'reference',
};
const definition = defineAgentDefinition({
  id: 'conformance/adk-go',
  version: '1.0.0',
  executor: 'adk-go',
  input: z.object({ prompt: z.string() }),
  capabilities: {
    required: {
      'docs.search@1': {
        kind: 'read',
        input: z.object({ query: z.string() }),
        output: z.object({ hits: z.number() }),
      },
    },
  },
  models: {
    answer: { modality: 'text', languages: ['en'], defaultPolicy: 'local-only' },
    summary: { modality: 'text', languages: ['en'], defaultPolicy: 'local-only' },
  },
});
const provider = {
  destination: 'in-browser' as const,
  modality: 'text' as const,
  features: ['tool-calling' as const],
  languages: ['en'],
  pricing: { inputPerToken: 0, outputPerToken: 0 },
};
const userMessage = (content: string): unknown => [{ role: 'user', content }];
const modelPayload = (content: string, options: object = {}): unknown => ({
  role: 'answer',
  messages: userMessage(content),
  options,
});

async function harness(
  program: Program,
  script: ConstructorParameters<typeof MockChatModel>[0],
  workerOptions: ConstructorParameters<typeof FakeGoWorker>[1] = {},
  capability = vi.fn(async () => ({ hits: 2 })),
  adjust: (model: MockChatModel) => void = () => undefined,
  streaming: {
    readonly stream?: boolean;
    /** Pause after each event the adapter yields, as a slow consumer of its generator would. */
    readonly pauseMs?: number;
    readonly safety?: NonNullable<Parameters<typeof createRuntime>[0]['outputSafety']>;
    readonly traceText?: boolean;
    readonly budgets?: RuntimeOptions['budgets'];
    readonly credential?: string;
    readonly wrapLease?: (lease: ModelCall) => ModelCall;
  } = {},
) {
  const worker = new FakeGoWorker(program, workerOptions);
  const model = new MockChatModel(script);
  adjust(model);
  const adapter = createGoAdapter({ createWorker: () => worker });
  const pauseMs = streaming.pauseMs;
  const wrapLease = streaming.wrapLease;
  const executor =
    pauseMs === undefined && wrapLease === undefined
      ? adapter
      : {
          ...adapter,
          prepare: async (...args: Parameters<typeof adapter.prepare>) => {
            const prepared = await adapter.prepare(...args);
            return {
              ...prepared,
              run: (request: Parameters<typeof prepared.run>[0]) =>
                (async function* () {
                  const observed =
                    wrapLease === undefined
                      ? request
                      : {
                          ...request,
                          models: {
                            begin: async (...args: Parameters<typeof request.models.begin>) =>
                              wrapLease(await request.models.begin(...args)),
                          },
                        };
                  for await (const event of prepared.run(observed)) {
                    yield event;
                    if (pauseMs !== undefined)
                      await new Promise<void>((resolve) => setTimeout(resolve, pauseMs));
                  }
                })(),
            };
          },
        };
  const { exporter, provider: tracerProvider } = createSpanRecorder();
  const runtime = createRuntime({
    appId: 'adk-go-test',
    executors: [executor],
    outputSafety: streaming.safety ?? (() => 'allow'),
    tracerProvider,
    ...(streaming.traceText ? { developmentTraceText: { destination: 'user-device' } } : {}),
    ...(streaming.budgets === undefined ? {} : { budgets: streaming.budgets }),
  });
  const credential = streaming.credential;
  const hostModel =
    credential === undefined
      ? model
      : (options: { credential: string }) => {
          expect(options.credential).toBe(credential);
          return model;
        };
  const instance = await runtime.create(definition, {
    principalScope: 'fixture',
    agent: streaming.stream ? { ...agent, stream: true } : agent,
    services: { chatModels: { mock: hostModel } },
    models: {
      providers: { mock: credential === undefined ? provider : { ...provider, credential: true } },
      ...(credential === undefined ? {} : { getCredential: () => credential }),
      roles: {
        answer: { providers: ['mock'], allow: ['in-browser'], maxTokens: 100 },
        summary: { providers: ['mock'], allow: ['in-browser'], maxTokens: 37 },
      },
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
        invoke: capability,
      },
    },
  });
  await instance.prepare();
  const chats = () =>
    exporter
      .getFinishedSpans()
      .filter((span) => span.attributes['gen_ai.operation.name'] === 'chat');
  return { worker, runtime, instance, capability, model, chats, exporter };
}
const last = (events: RunEvent[]): RunEvent | undefined => events.at(-1);

test('a run serves a model request through the router and returns the final text', async () => {
  const { instance, runtime, worker, model, chats } = await harness(
    async (api) => {
      const reply = JSON.parse(await api.call('model', modelPayload('hello'))) as {
        content: string;
      };
      return okResult(`${api.request.prompt}:${reply.content}`);
    },
    {
      hello: {
        id: 'a',
        text: 'hi there',
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      },
    },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  expect(last(await collect(instance.events(runId)))).toMatchObject({
    type: 'output',
    output: 'hello:hi there',
  });
  expect(worker.received.map((message) => message.kind)).toEqual(['run', 'reply']);
  expect(model.maxTokens).toEqual([100]);
  expect(chats()).toHaveLength(1);
  expect(chats()[0]?.attributes).toMatchObject({
    'gen_ai.usage.input_tokens': 3,
    'gen_ai.usage.output_tokens': 2,
    'gen_ai.provider.name': 'galaxie-mock',
    'gen_ai.request.model': 'mock-1',
    'galaxie.model.provider': 'mock',
    'galaxie.destination.class': 'in-browser',
    'galaxie.output_safety': 'allowed',
    'galaxie.step.status': 'ok',
  });
  expect(chats()[0]?.attributes).not.toHaveProperty(['gen_ai.input.messages']);
  expect(chats()[0]?.attributes).not.toHaveProperty(['gen_ai.output.messages']);
  await runtime.dispose();
  expect(worker.terminated).toBe(true);
});

test('model tool calls and capability calls round-trip with an effect scope', async () => {
  const seen: unknown[] = [];
  const { instance, runtime, capability, model } = await harness(
    async (api) => {
      const tools = [
        {
          type: 'function',
          function: { name: 'search', parameters: { type: 'object', properties: {} } },
        },
      ];
      const first = JSON.parse(await api.call('model', modelPayload('hello', { tools }))) as {
        toolCalls: Array<{ id: string; function: { name: string; arguments: string } }>;
      };
      seen.push(first.toolCalls);
      const found = await api.call('capability', {
        name: 'docs.search@1',
        input: { query: 'paris' },
        effectScope: 'adk-go/g1/root/1/0',
      });
      seen.push(JSON.parse(found));
      return okResult('done');
    },
    {
      hello: {
        id: 'a',
        text: '',
        toolCalls: [{ id: 'call-1', name: 'search', args: { query: 'paris' } }],
      },
    },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  expect(last(await collect(instance.events(runId)))).toMatchObject({ output: 'done' });
  expect(seen).toEqual([
    [
      {
        id: 'call-1',
        type: 'function',
        function: { name: 'search', arguments: '{"query":"paris"}' },
      },
    ],
    { hits: 2 },
  ]);
  expect(capability).toHaveBeenCalledTimes(1);
  expect(model.maxTokens).toEqual([100]);
  await runtime.dispose();
});

test('model calls for different roles receive their own route output limits', async () => {
  const { instance, runtime, model } = await harness(
    async (api) => {
      await api.call('model', modelPayload('hello'));
      const reply = JSON.parse(
        await api.call('model', {
          role: 'summary',
          messages: userMessage('summarize'),
          options: {},
        }),
      ) as { content: string };
      return okResult(reply.content);
    },
    {
      hello: { id: 'answer', text: 'hello world' },
      summarize: { id: 'summary', text: 'hello' },
    },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  expect(last(await collect(instance.events(runId)))).toMatchObject({
    type: 'output',
    output: 'hello',
  });
  expect(model.maxTokens).toEqual([100, 37]);
  await runtime.dispose();
});

test('a denied or unavailable bridge reply reaches the program as a code', async () => {
  const codes: string[] = [];
  const { instance, runtime } = await harness(async (api) => {
    for (const payload of [
      { role: 'nobody', messages: userMessage('x'), options: {} },
      'not json',
      { role: 'answer', messages: [], options: {} },
    ])
      await api.call('model', payload).catch((error: Error) => codes.push(error.message));
    await api
      .call('capability', { name: 'missing@1', input: {} })
      .catch((error: Error) => codes.push(error.message));
    return failResult(codes[0] ?? 'none');
  }, {});
  const { runId } = await instance.start({ prompt: 'x' });
  const events = await collect(instance.events(runId));
  expect(codes).toHaveLength(4);
  expect(codes.slice(1, 3)).toEqual(['invalid', 'invalid']);
  expect(last(events)).toMatchObject({ type: 'error' });
  await runtime.dispose();
});

const streamed = (events: readonly RunEvent[], mode: string): Record<string, unknown>[] =>
  events.flatMap((event) =>
    event.type === 'stream' && event.mode === mode ? [event.data as Record<string, unknown>] : [],
  );
const streamRequest = (content: string, options: object = {}): unknown => ({
  role: 'answer',
  author: 'writer',
  messages: userMessage(content),
  options: { stream: true, ...options },
});

async function queuedRun(
  text = Array.from({ length: 1000 }, (_, index) => `${index} `).join(''),
  checkOutput = vi.fn<ModelCall['checkOutput']>(async () => {}),
) {
  const controller = new AbortController();
  const end = vi.fn<ModelCall['end']>();
  const fail = vi.fn<ModelCall['fail']>();
  const lease: ModelCall = {
    providerId: 'mock',
    destination: 'in-browser',
    maxTokens: 100,
    outputSafetyOutcome: 'unset',
    checkOutput,
    end,
    fail,
  };
  const progress = { produced: 0, closed: false };
  const model = new MockChatModel({ hello: { id: 'many', text } });
  const chunks = model._streamResponseChunks.bind(model);
  model._streamResponseChunks = async function* (
    ...args: Parameters<typeof chunks>
  ): ReturnType<typeof chunks> {
    try {
      for await (const chunk of chunks(...args)) {
        progress.produced += 1;
        yield chunk;
      }
    } finally {
      progress.closed = true;
    }
  };
  const worker = new FakeGoWorker(async (api) => {
    const reply = api.call('model', streamRequest('hello'));
    const outcome = await Promise.race([
      reply.then(
        (value) => okResult((JSON.parse(value) as { content: string }).content),
        (error: Error) => failResult(error.message),
      ),
      api.cancelled.then(() => failResult('cancelled')),
    ]);
    return outcome;
  });
  const prepared = await createGoAdapter({ createWorker: () => worker }).prepare(
    { ...agent, stream: true },
    { chatModels: { mock: model } },
    { signal: controller.signal },
  );
  const request: RunRequest = {
    runId: 'queued-run' as RunRequest['runId'],
    sessionId: 'queued-session' as RunRequest['sessionId'],
    command: { type: 'start', input: { prompt: 'hello' } },
    signal: controller.signal,
    trace: { recordsText: false, start: () => ({ end() {} }) },
    capabilities: { call: vi.fn(async () => ({ hits: 2 })) },
    models: { begin: vi.fn(async () => lease) },
    limits: { steps: 10 },
  };
  const source = prepared.run(request);
  const iterator = source[Symbol.asyncIterator]();
  const first = await iterator.next();
  if (first.done) throw new Error('Expected the first stream event');
  expect(first.value).toMatchObject({ type: 'stream', data: { text: '0 ' } });
  return {
    source,
    iterator,
    first: first.value,
    controller,
    worker,
    prepared,
    progress,
    checkOutput,
    end,
    fail,
  };
}

test.each(['cancel', 'abort', 'exit', 'error', 'dispose'] as const)(
  '%s releases a producer waiting for queue room and settles its lease once',
  async (ending) => {
    const fixture = await queuedRun();
    const { iterator, controller, worker, prepared, progress, checkOutput, end, fail } = fixture;
    await vi.waitFor(() => expect(checkOutput).toHaveBeenCalledTimes(258));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const produced = progress.produced;
    expect(progress.closed).toBe(false);
    expect(end).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
    if (ending === 'cancel') await iterator.return?.();
    else if (ending === 'abort') controller.abort();
    else if (ending === 'exit') worker.emit({ v: 1, kind: 'exit', code: 2 });
    else if (ending === 'error') worker.fail();
    else await prepared.dispose();
    await vi.waitFor(() => expect(progress.closed).toBe(true));
    expect(progress.produced).toBe(produced);
    expect(checkOutput).toHaveBeenCalledTimes(258);
    expect(fail).toHaveBeenCalledTimes(1);
    expect(end).not.toHaveBeenCalled();
    expect(worker.received.filter((message) => message.kind === 'reply')).toEqual([]);
    await iterator.return?.();
    await prepared.dispose();
    expect(fail).toHaveBeenCalledTimes(1);
  },
);

test('draining a full run resumes its provider and completes with every delta in order', async () => {
  const fixture = await queuedRun();
  await vi.waitFor(() => expect(fixture.checkOutput).toHaveBeenCalledTimes(258));
  expect(fixture.progress.closed).toBe(false);
  const events: ExecutorEvent[] = [fixture.first];
  for await (const event of fixture.source) events.push(event);
  const texts = Array.from({ length: 1000 }, (_, index) => `${index} `);
  expect(events.filter((event) => event.type === 'stream').map((event) => event.data)).toEqual(
    texts.map((text) => ({ author: 'writer', text })),
  );
  expect(events.at(-1)).toMatchObject({ type: 'output', output: texts.join('') });
  expect(fixture.progress.closed).toBe(true);
  expect(fixture.checkOutput).toHaveBeenCalledTimes(1001);
  expect(fixture.end).toHaveBeenCalledTimes(1);
  expect(fixture.fail).not.toHaveBeenCalled();
  await fixture.prepared.dispose();
  expect(fixture.end).toHaveBeenCalledTimes(1);
  expect(fixture.fail).not.toHaveBeenCalled();
});

test('a blocked chunk never reaches the consumer while the queue is full', async () => {
  const safe = Array.from({ length: 257 }, (_, index) => `${index} `);
  const checkOutput = vi.fn<ModelCall['checkOutput']>(async (text) => {
    if (text.includes('BLOCKED_TEXT')) throw adapterFailure('denied');
  });
  const fixture = await queuedRun(`${safe.join('')}BLOCKED_TEXT after`, checkOutput);
  await vi.waitFor(() => expect(fixture.progress.closed).toBe(true));
  expect(checkOutput).toHaveBeenCalledTimes(258);
  expect(fixture.fail).toHaveBeenCalledTimes(1);
  expect(fixture.end).not.toHaveBeenCalled();
  const events: ExecutorEvent[] = [fixture.first];
  for await (const event of fixture.source) events.push(event);
  expect(events.filter((event) => event.type === 'stream').map((event) => event.data)).toEqual(
    safe.map((text) => ({ author: 'writer', text })),
  );
  expect(events.at(-1)).toMatchObject({ type: 'error', error: { code: 'denied' } });
  expect(JSON.stringify(events)).not.toContain('BLOCKED_TEXT');
  await fixture.prepared.dispose();
});

test('a fast consumer receives every delta from a many-chunk scripted Worker run', async () => {
  const texts = Array.from({ length: 1000 }, (_, index) => `${index} `);
  const { instance, runtime } = await harness(
    async (api) => {
      const reply = JSON.parse(await api.call('model', streamRequest('hello'))) as {
        content: string;
      };
      return okResult(reply.content);
    },
    { hello: { id: 'many', text: texts.join('') } },
    {},
    undefined,
    undefined,
    { stream: true },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  const events = await collect(instance.events(runId));
  expect(streamed(events, 'messages')).toEqual(texts.map((text) => ({ author: 'writer', text })));
  expect(last(events)).toMatchObject({ type: 'output', output: texts.join('') });
  await runtime.dispose();
});

test('a streaming run emits checked text deltas in order and the program gets one final reply', async () => {
  const replies: string[] = [];
  const { instance, runtime, model, chats } = await harness(
    async (api) => {
      const reply = JSON.parse(await api.call('model', streamRequest('hello'))) as {
        content: string;
      };
      replies.push(reply.content);
      return okResult(reply.content);
    },
    {
      hello: {
        id: 'a',
        text: 'alpha beta gamma',
        usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 },
      },
    },
    {},
    undefined,
    undefined,
    { stream: true },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  const events = await collect(instance.events(runId));
  expect(streamed(events, 'messages')).toEqual([
    { author: 'writer', text: 'alpha ' },
    { author: 'writer', text: 'beta ' },
    { author: 'writer', text: 'gamma' },
  ]);
  expect(replies).toEqual(['alpha beta gamma']);
  expect(model.maxTokens).toEqual([100]);
  expect(last(events)).toMatchObject({ type: 'output', output: 'alpha beta gamma' });
  expect(chats()).toHaveLength(1);
  expect(chats()[0]?.attributes).toMatchObject({
    'gen_ai.usage.input_tokens': 5,
    'gen_ai.usage.output_tokens': 3,
    'galaxie.step.status': 'ok',
  });
  expect(
    events.every(
      (event) =>
        event.type !== 'stream' || (event.executor === 'adk-go' && event.path.length === 0),
    ),
  ).toBe(true);
  await runtime.dispose();
});

test('events queued while the adapter generator is suspended still precede the output', async () => {
  const { instance, runtime } = await harness(
    async (api) => {
      await api.call('model', streamRequest('hello'));
      // Later events are queued while the consumer is still suspended on an earlier one.
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      const reply = JSON.parse(await api.call('model', streamRequest('again'))) as {
        content: string;
      };
      return okResult(reply.content);
    },
    { hello: { id: 'a', text: 'alpha beta' }, again: { id: 'b', text: 'delta epsilon' } },
    {},
    undefined,
    undefined,
    { stream: true, pauseMs: 40 },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  const events = await collect(instance.events(runId));
  expect(streamed(events, 'messages').map((item) => item['text'])).toEqual([
    'alpha ',
    'beta',
    'delta ',
    'epsilon',
  ]);
  expect(last(events)).toMatchObject({ type: 'output', output: 'delta epsilon' });
  await runtime.dispose();
});

test('a run that did not ask for a stream refuses a streaming request with a fixed code', async () => {
  let code = '';
  const { instance, runtime } = await harness(
    async (api) => {
      await api.call('model', streamRequest('hello')).catch((error: Error) => {
        code = error.message;
      });
      return okResult('after');
    },
    { hello: { id: 'a', text: 'x' } },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  const events = await collect(instance.events(runId));
  expect(code).toBe('invalid');
  expect(streamed(events, 'messages')).toEqual([]);
  await runtime.dispose();
});

test('a tool turn emits content-free markers and never a call ID, argument or result', async () => {
  const { instance, runtime } = await harness(
    async (api) => {
      const tools = [
        {
          type: 'function',
          function: { name: 'search', parameters: { type: 'object', properties: {} } },
        },
      ];
      const reply = JSON.parse(await api.call('model', streamRequest('hello', { tools }))) as {
        toolCalls: { function: { arguments: string } }[];
      };
      expect(reply.toolCalls).toHaveLength(1);
      await api.call('capability', { name: 'docs.search@1', input: { query: 'secret-arg' } });
      return okResult('done');
    },
    {
      hello: {
        id: 'a',
        text: 'looking',
        toolCalls: [{ id: 'canary-call-id', name: 'search', args: { query: 'secret-arg' } }],
      },
    },
    {},
    vi.fn(async () => ({ hits: 7 })),
    undefined,
    { stream: true },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  const events = await collect(instance.events(runId));
  expect(streamed(events, 'updates')).toEqual([
    { step: 'tool_call', tool: 'search', index: 0 },
    { step: 'tool_result', tool: 'docs.search@1', index: 1 },
  ]);
  const wire = JSON.stringify(events.filter((event) => event.type === 'stream'));
  for (const canary of ['canary-call-id', 'secret-arg', '"hits"'])
    expect(wire).not.toContain(canary);
  await runtime.dispose();
});

test('a mid-stream block fails the call denied and the blocked delta never reaches the host', async () => {
  let code = '';
  const { instance, runtime } = await harness(
    async (api) => {
      await api.call('model', streamRequest('hello')).catch((error: Error) => {
        code = error.message;
      });
      return failResult(code);
    },
    { hello: { id: 'a', text: 'safe BLOCKED_TEXT after' } },
    {},
    undefined,
    undefined,
    { stream: true, safety: ({ text }) => (text.includes('BLOCKED_TEXT') ? 'block' : 'allow') },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  const events = await collect(instance.events(runId));
  expect(code).toBe('denied');
  expect(last(events)).toMatchObject({ type: 'error', error: { code: 'denied' } });
  expect(streamed(events, 'messages')).toEqual([{ author: 'writer', text: 'safe ' }]);
  expect(JSON.stringify(events)).not.toContain('BLOCKED_TEXT');
  await runtime.dispose();
});

test('a long delta is split at the bound and never inside a surrogate pair', async () => {
  const long = `${'a'.repeat(MAX_DELTA_LENGTH - 1)}\u{1F600}${'b'.repeat(5)}`;
  const { instance, runtime } = await harness(
    async (api) => {
      await api.call('model', streamRequest('hello'));
      return okResult('done');
    },
    { hello: { id: 'a', text: long } },
    {},
    undefined,
    undefined,
    { stream: true },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  const texts = streamed(await collect(instance.events(runId)), 'messages').map((data) =>
    String(data['text']),
  );
  expect(texts.join('')).toBe(long);
  expect(texts.every((text) => text.length <= MAX_DELTA_LENGTH)).toBe(true);
  for (const text of texts) expect(text).toBe(text.toWellFormed());
  await runtime.dispose();
});

test('an abort mid-stream stops further deltas and settles the run cancelled', async () => {
  const gate = Promise.withResolvers<void>();
  let checks = 0;
  const { instance, runtime, chats } = await harness(
    async (api) => {
      await api.call('model', streamRequest('hello')).catch(() => undefined);
      await api.cancelled;
      return failResult('cancelled');
    },
    { hello: { id: 'a', text: 'alpha beta gamma' } },
    {},
    undefined,
    undefined,
    {
      stream: true,
      traceText: true,
      safety: async (): Promise<'allow'> => {
        checks += 1;
        if (checks === 2) await gate.promise;
        return 'allow';
      },
    },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  const events: RunEvent[] = [];
  let cancelling: ReturnType<typeof instance.cancel> | undefined;
  for await (const event of instance.events(runId)) {
    events.push(event);
    if (event.type === 'stream' && cancelling === undefined) {
      cancelling = instance.cancel(runId);
      gate.resolve();
    }
  }
  await cancelling;
  expect(last(events)?.type).toBe('cancelled');
  expect(streamed(events, 'messages')).toEqual([{ author: 'writer', text: 'alpha ' }]);
  expectCancelledChat(chats());
  await runtime.dispose();
});

test('a program failure code becomes the run error', async () => {
  const { instance, runtime } = await harness(async () => failResult('budget_exceeded'), {});
  const { runId } = await instance.start({ prompt: 'x' });
  expect(last(await collect(instance.events(runId)))).toMatchObject({
    type: 'error',
    error: { code: 'budget_exceeded' },
  });
  await runtime.dispose();
});

test('an unknown program failure code maps to executor_error', async () => {
  const { instance, runtime } = await harness(async () => failResult('panic: boom'), {});
  const { runId } = await instance.start({ prompt: 'x' });
  expect(last(await collect(instance.events(runId)))).toMatchObject({
    error: { code: 'executor_error' },
  });
  await runtime.dispose();
});

test('cancelling a run asks the program to stop and waits for it', async () => {
  const latch = createMockLatch();
  const { instance, runtime, worker, chats } = await harness(
    async (api) => {
      const pending = api.call('model', modelPayload('slow')).catch(() => '');
      await api.cancelled;
      await pending;
      return failResult('cancelled');
    },
    { slow: { id: 'a', text: 'late', wait: latch } },
  );
  const { runId } = await instance.start({ prompt: 'slow' });
  await vi.waitFor(() =>
    expect(worker.received.some((message) => message.kind === 'run')).toBe(true),
  );
  await latch.entered;
  await instance.cancel(runId);
  const events = await collect(instance.events(runId));
  expect(last(events)).toMatchObject({ type: 'cancelled' });
  expect(worker.received.map((message) => message.kind)).toContain('cancel');
  expect(worker.terminated).toBe(false);
  expectCancelledChat(chats());
  await runtime.dispose();
});

test('a program that ignores cancellation is terminated and the next run fails unavailable', async () => {
  const latch = createMockLatch();
  const { instance, runtime, worker } = await harness(
    async (api) => {
      await api.call('model', modelPayload('slow')).catch(() => '');
      await new Promise<void>(() => {});
      return okResult('never');
    },
    { slow: { id: 'a', text: 'late', wait: latch } },
    { silentOnCancel: true },
  );
  const { runId } = await instance.start({ prompt: 'slow' });
  await latch.entered;
  await instance.cancel(runId);
  await collect(instance.events(runId));
  await vi.waitFor(() => expect(worker.terminated).toBe(true), { timeout: 3000 });
  const next = await instance.start({ prompt: 'again' });
  expect(last(await collect(instance.events(next.runId)))).toMatchObject({
    type: 'error',
    error: { code: expect.stringMatching(/^(unavailable|unrecoverable)$/) },
  });
  await runtime.dispose();
});

test('a reused call ID terminates the Worker', async () => {
  const { instance, runtime, worker } = await harness(
    async (api) => {
      const first = api.call('model', modelPayload('hello'));
      worker.emitCall('c1', 'model', JSON.stringify(modelPayload('hello')));
      await first.catch(() => '');
      return okResult('x');
    },
    { hello: { id: 'a', text: 'x' } },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  await collect(instance.events(runId));
  expect(worker.terminated).toBe(true);
  await runtime.dispose();
});

test('a Worker exit during a run fails the run unavailable', async () => {
  const latch = createMockLatch();
  const { instance, runtime, worker, chats } = await harness(
    async (api) => {
      await api.call('model', modelPayload('slow')).catch(() => '');
      await new Promise<void>(() => {});
      return okResult('never');
    },
    { slow: { id: 'a', text: 'late', wait: latch } },
  );
  const { runId } = await instance.start({ prompt: 'slow' });
  await latch.entered;
  worker.emit({ v: 1, kind: 'exit', code: 2 });
  expect(last(await collect(instance.events(runId)))).toMatchObject({
    error: { code: 'unavailable' },
  });
  await runtime.dispose();
  expect(chats()).toHaveLength(1);
  expect(chats()[0]?.attributes).toMatchObject({
    'galaxie.step.status': 'error',
    'error.type': 'GalaxieError',
  });
});

function expectCancelledChat(
  chats: ReturnType<Awaited<ReturnType<typeof harness>>['chats']>,
): void {
  expect(chats).toHaveLength(1);
  expect(chats[0]?.status.code).toBe(0);
  expect(chats[0]?.attributes).toMatchObject({ 'galaxie.step.status': 'cancelled' });
  expect(chats[0]?.attributes).not.toHaveProperty(['error.type']);
  expect(chats[0]?.attributes).not.toHaveProperty(['gen_ai.output.messages']);
}

test('disposing the Go instance closes one in-flight model span as cancelled', async () => {
  const wait = createMockLatch();
  const { instance, runtime, chats } = await harness(
    async (api) => {
      void api.call('model', modelPayload('slow')).catch(() => undefined);
      await api.cancelled;
      return failResult('cancelled');
    },
    { slow: { id: 'a', text: 'late reply', wait } },
  );
  try {
    const { runId } = await instance.start({ prompt: 'slow' });
    const events = collect(instance.events(runId));
    await wait.entered;
    await instance.dispose();
    expect(last(await events)?.type).toBe('cancelled');
    wait.release();
    expectCancelledChat(chats());
  } finally {
    wait.release();
    await runtime.dispose();
  }
});

test.each(['output', 'interaction'] as const)(
  'closes an in-flight Go span as an error when the segment yields %s',
  async (terminal) => {
    const wait = createMockLatch();
    const { instance, runtime, chats, exporter } = await harness(
      async (api) => {
        void api.call('model', modelPayload('slow')).catch(() => undefined);
        await wait.entered;
        return terminal === 'output' ? okResult('done') : pausedResult();
      },
      {
        slow: {
          id: 'a',
          text: 'late reply',
          wait,
          usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
        },
      },
      {},
      undefined,
      undefined,
      { traceText: true },
    );
    try {
      const { runId } = await instance.start({ prompt: 'slow' });
      for await (const event of instance.events(runId)) {
        if (event.type === terminal || event.type === 'error') break;
      }
      await vi.waitFor(() => {
        const root = exporter
          .getFinishedSpans()
          .find((span) => span.name.startsWith('invoke_agent'));
        expect(root?.attributes['galaxie.run.status']).toBe(
          terminal === 'output' ? 'succeeded' : 'waiting_input',
        );
      });
      expect(chats()).toHaveLength(1);
      expect(chats()[0]?.attributes).toMatchObject({
        'galaxie.step.status': 'error',
        'error.type': 'GalaxieError',
      });
      wait.release();
      await Promise.resolve();
      expect(chats()).toHaveLength(1);
      expect(chats()[0]?.attributes).not.toHaveProperty(['gen_ai.usage.input_tokens']);
      expect(chats()[0]?.attributes).not.toHaveProperty(['gen_ai.output.messages']);
    } finally {
      wait.release();
      await runtime.dispose();
    }
  },
);

test.each([
  ['start', 'success'],
  ['end', 'success'],
  ['start', 'failure'],
  ['end', 'failure'],
] as const)(
  'keeps Go lease settlement on a recorder %s error after provider %s',
  async (at, outcome) => {
    const worker = new FakeGoWorker(async (api) => {
      try {
        await api.call('model', modelPayload('hello'));
        return okResult('done');
      } catch (error) {
        return failResult((error as Error).message);
      }
    });
    const model = new MockChatModel({
      hello:
        outcome === 'failure'
          ? { error: new Error('provider failure') }
          : {
              id: 'a',
              text: 'reply',
              usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
            },
    });
    const end = vi.fn<ModelCall['end']>();
    const fail = vi.fn<ModelCall['fail']>();
    const lease: ModelCall = {
      providerId: 'mock',
      destination: 'in-browser',
      maxTokens: 100,
      outputSafetyOutcome: 'unset',
      checkOutput: async () => {},
      end,
      fail,
    };
    const fault = (): never => {
      throw new Error('recorder failure');
    };
    const start = vi.fn(at === 'start' ? fault : () => ({ end: fault }));
    const signal = new AbortController().signal;
    const prepared = await createGoAdapter({ createWorker: () => worker }).prepare(
      agent,
      { chatModels: { mock: model } },
      { signal },
    );
    const request: RunRequest = {
      runId: 'run' as RunRequest['runId'],
      sessionId: 'session' as RunRequest['sessionId'],
      command: { type: 'start', input: { prompt: 'hello' } },
      signal,
      trace: { recordsText: true, start },
      capabilities: { call: vi.fn() },
      models: { begin: async () => lease },
      limits: { steps: 10 },
    };
    try {
      const events: ExecutorEvent[] = [];
      for await (const event of prepared.run(request)) events.push(event);
      expect(start).toHaveBeenCalledOnce();
      if (outcome === 'success') {
        expect(events.at(-1)).toMatchObject({ type: 'output', output: 'done' });
        expect(end).toHaveBeenCalledExactlyOnceWith({ inputTokens: 3, outputTokens: 2 });
        expect(fail).not.toHaveBeenCalled();
      } else {
        expect(events.at(-1)).toMatchObject({ type: 'error' });
        expect(fail).toHaveBeenCalledOnce();
        expect(end).not.toHaveBeenCalled();
      }
    } finally {
      await prepared.dispose();
    }
  },
);

test.each(['provider', 'blocked', 'budget'] as const)(
  'settles a dispatched model span before the %s run failure',
  async (failure) => {
    const { instance, runtime, chats, exporter } = await harness(
      async (api) => {
        try {
          await api.call('model', modelPayload('hello'));
          await api.cancelled;
          return failResult('cancelled');
        } catch (error) {
          return failResult((error as Error).message);
        }
      },
      {
        hello:
          failure === 'provider'
            ? { error: new Error('PROVIDER_ERROR_CANARY') }
            : {
                id: 'a',
                text: 'reply',
                usage: { input_tokens: 75, output_tokens: 30, total_tokens: 105 },
              },
      },
      {},
      undefined,
      undefined,
      {
        traceText: true,
        budgets: { tokens: 100 },
        safety: () => (failure === 'blocked' ? 'block' : 'allow'),
      },
    );
    try {
      const { runId } = await instance.start({ prompt: 'hello' });
      expect(last(await collect(instance.events(runId)))).toMatchObject({
        type: 'error',
        error: {
          code:
            failure === 'budget'
              ? 'budget_exceeded'
              : failure === 'blocked'
                ? 'denied'
                : 'unavailable',
        },
      });
      expect(chats()).toHaveLength(1);
      const attributes = chats()[0]?.attributes;
      if (failure === 'budget') {
        expect(attributes).toMatchObject({
          'galaxie.step.status': 'ok',
          'gen_ai.usage.input_tokens': 75,
          'gen_ai.usage.output_tokens': 30,
        });
      } else {
        expect(attributes).toMatchObject({
          'galaxie.step.status': 'error',
          'error.type': 'GalaxieError',
        });
        expect(attributes).not.toHaveProperty(['gen_ai.output.messages']);
        if (failure === 'blocked') expect(attributes?.['galaxie.output_safety']).toBe('blocked');
      }
      expect(serializeSpans(exporter.getFinishedSpans())).not.toContain('PROVIDER_ERROR_CANARY');
    } finally {
      await runtime.dispose();
    }
  },
);

test.each([
  { scenario: 'unoffered tool', content: 'reply', tool: 'unoffered', code: 'invalid' },
  {
    scenario: 'non-string content',
    content: [{ type: 'text' as const, text: 'reply' }],
    code: 'unsupported',
  },
  { scenario: 'oversized reply', content: 'x'.repeat(MAX_BRIDGE_BYTES), code: 'unsupported' },
  { scenario: 'cancel during tool marker', content: 'reply', tool: 'search', code: 'cancelled' },
])('settles a dispatched model span for $scenario', async ({ content, tool, code }) => {
  const cancel = code === 'cancelled';
  const tools = [
    { type: 'function', function: { name: 'search', parameters: { type: 'object' } } },
  ];
  const releaseMarker = Promise.withResolvers<void>();
  const emitMarker = goStream.emitMarker;
  const marker = cancel
    ? vi.spyOn(goStream, 'emitMarker').mockImplementation(async (sink, step, name) => {
        await emitMarker(sink, step, name);
        // Keep the bridge call in flight until the consumer cancels on seeing the marker.
        await releaseMarker.promise;
      })
    : undefined;
  const end = vi.fn<ModelCall['end']>();
  const fail = vi.fn<ModelCall['fail']>();
  const { instance, runtime, worker, chats } = await harness(
    (api) =>
      Promise.race([
        api.call('model', modelPayload('hello', { tools })).then(
          () => okResult('done'),
          (error: Error) => failResult(error.message),
        ),
        api.cancelled.then(() => failResult('cancelled')),
      ]),
    {},
    {},
    undefined,
    (model) => {
      const bound = {
        invoke: async () =>
          new AIMessage({
            content,
            tool_calls: tool === undefined ? [] : [{ id: 'call', name: tool, args: {} }],
          }),
      };
      model.bindTools = vi.fn(() => bound as unknown as MockChatModel);
    },
    {
      stream: cancel,
      traceText: true,
      wrapLease: (lease) => ({
        ...lease,
        get outputSafetyOutcome() {
          return lease.outputSafetyOutcome;
        },
        end: (usage) => {
          end(usage);
          lease.end(usage);
        },
        fail: () => {
          fail();
          lease.fail();
        },
      }),
    },
  );
  try {
    const { runId } = await instance.start({ prompt: 'hello' });
    const events: RunEvent[] = [];
    for await (const event of instance.events(runId)) {
      events.push(event);
      if (cancel && event.type === 'stream' && event.mode === 'updates') {
        expect(event.data).toMatchObject({ step: 'tool_call', tool: 'search' });
        await instance.cancel(runId);
        releaseMarker.resolve();
      }
    }
    if (cancel) {
      expect(last(events)).toMatchObject({ type: 'cancelled' });
      expect(marker).toHaveBeenCalledOnce();
      expect(worker.received.some((message) => message.kind === 'reply')).toBe(false);
    } else {
      expect(last(events)).toMatchObject({ type: 'error', error: { code } });
    }
    expect(chats()).toHaveLength(1);
    const attributes = chats()[0]?.attributes;
    expect(attributes).toMatchObject({ 'galaxie.step.status': cancel ? 'cancelled' : 'error' });
    expect(attributes).toHaveProperty(['gen_ai.input.messages']);
    expect(attributes).not.toHaveProperty(['gen_ai.output.messages']);
    expect(fail).toHaveBeenCalledOnce();
    expect(end).not.toHaveBeenCalled();
  } finally {
    releaseMarker.resolve();
    marker?.mockRestore();
    await runtime.dispose();
  }
});

test('projects checked Go model text and omits each over-budget attribute whole', async () => {
  const long = '😀\\"'.repeat(100);
  const credential = 'ADK_GO_HOST_CREDENTIAL_CANARY';
  const { instance, runtime, chats, exporter } = await harness(
    async (api) => {
      await api.call('model', modelPayload(long));
      const tools = [
        { type: 'function', function: { name: 'search', parameters: { type: 'object' } } },
      ];
      await api.call('model', {
        role: 'answer',
        options: { tools, stop: ['halt'] },
        messages: [
          { role: 'system', content: 'instructions' },
          { role: 'user', content: 'short' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'previous',
                type: 'function',
                function: { name: 'search', arguments: '{"q":"INPUT_ARGUMENT_CANARY"}' },
              },
            ],
          },
          { role: 'tool', content: 'TOOL_ROLE_CANARY', tool_call_id: 'previous' },
        ],
      });
      return okResult('done');
    },
    {},
    {},
    undefined,
    (model) => {
      const bound = {
        invoke: async () =>
          new AIMessage({
            content: 'short reply',
            response_metadata: { model: 'responded' },
            tool_calls: [{ id: 'next', name: 'search', args: { q: 'OUTPUT_ARGUMENT_CANARY' } }],
          }),
      };
      model.invoke = vi.fn(async () => new AIMessageChunk(long));
      model.bindTools = vi.fn(() => bound as unknown as MockChatModel);
      const getLsParams = vi.fn<BaseChatModel['getLsParams']>((options) => ({
        ls_model_type: 'chat',
        ls_provider: 'observed',
        ls_model_name: options.stop?.[0] ?? 'long',
      }));
      Object.assign(model, { getLsParams });
    },
    { traceText: true, budgets: { payloadBytes: 256 }, credential },
  );
  try {
    const { runId } = await instance.start({ prompt: 'short' });
    expect(last(await collect(instance.events(runId)))).toMatchObject({
      type: 'output',
      output: 'done',
    });
    const [oversize, short] = chats();
    expect(chats()).toHaveLength(2);
    expect(oversize?.attributes).not.toHaveProperty(['gen_ai.input.messages']);
    expect(oversize?.attributes).not.toHaveProperty(['gen_ai.output.messages']);
    expect(short?.attributes).toMatchObject({
      'gen_ai.provider.name': 'observed',
      'gen_ai.request.model': 'halt',
      'gen_ai.response.model': 'responded',
      'gen_ai.input.messages': JSON.stringify([
        { role: 'system', parts: [{ type: 'text', content: 'instructions' }] },
        { role: 'user', parts: [{ type: 'text', content: 'short' }] },
      ]),
      'gen_ai.output.messages': JSON.stringify([
        { role: 'assistant', parts: [{ type: 'text', content: 'short reply' }] },
      ]),
    });
    expect(serializeSpans(chats())).not.toMatch(
      /INPUT_ARGUMENT_CANARY|OUTPUT_ARGUMENT_CANARY|TOOL_ROLE_CANARY/,
    );
    expect(serializeSpans(exporter.getFinishedSpans())).not.toContain(credential);
    expect(short?.attributes).not.toHaveProperty(['gen_ai.usage.input_tokens']);
    expect(short?.attributes).not.toHaveProperty(['gen_ai.usage.output_tokens']);
  } finally {
    await runtime.dispose();
  }
});

test('a prompt above the bridge limit fails unsupported without reaching the program', async () => {
  const { instance, runtime, worker } = await harness(async () => okResult('unreachable'), {});
  const { runId } = await instance.start({ prompt: 'x'.repeat(1_048_577) });
  expect(last(await collect(instance.events(runId)))).toMatchObject({
    type: 'error',
    error: { code: 'unsupported' },
  });
  expect(worker.received).toEqual([]);
  await runtime.dispose();
});

test('a reply that mirrors raw tool calls into additional_kwargs still serves the checked calls', async () => {
  const seen: unknown[] = [];
  const { instance, runtime } = await harness(
    async (api) => {
      const tools = [
        {
          type: 'function',
          function: { name: 'search', parameters: { type: 'object', properties: {} } },
        },
      ];
      seen.push(
        JSON.parse(await api.call('model', modelPayload('hello', { tools }))) as {
          content: string;
        },
      );
      return okResult('done');
    },
    {
      hello: {
        id: 'a',
        text: '',
        toolCalls: [{ id: 'call-1', name: 'search', args: { query: 'paris' } }],
      },
    },
    {},
    vi.fn(async () => ({ hits: 2 })),
    (model) => {
      const invoke = model.invoke.bind(model);
      model.invoke = (async (...input: Parameters<typeof invoke>) => {
        const reply = await invoke(...input);
        reply.additional_kwargs['tool_calls'] = [
          { id: 'call-1', type: 'function', function: { name: 'search', arguments: '{}' } },
        ];
        return reply;
      }) as typeof model.invoke;
    },
  );
  const { runId } = await instance.start({ prompt: 'hello' });
  expect(last(await collect(instance.events(runId)))).toMatchObject({ output: 'done' });
  expect(seen).toHaveLength(1);
  await runtime.dispose();
});
