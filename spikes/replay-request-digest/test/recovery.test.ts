// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import {
  createRuntime,
  defineAgentDefinition,
  type SessionId,
  type Submission,
  type UserInteractionEvent,
} from '@galaxie-ai/core';
import { AIMessage, type ToolMessage } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import {
  isGraphInterrupt,
  type LangGraphRunnableConfig,
  MemorySaver,
} from '@langchain/langgraph/web';
import { InMemoryCache } from '@langchain/langgraph-checkpoint';
import { afterEach, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createLangGraphAdapter } from '../../../packages/adapter-langgraph/src/adapter.js';
import type { LangGraphHost } from '../../../packages/adapter-langgraph/src/host.js';
import { MemoryRecoveryStore } from '../../../packages/core/test/support/memory-recovery-store.js';
import { adapterCandidate, authoredAnswer, canonicalJson } from '../src/candidates.js';
import {
  type AskingCache,
  type AskSites,
  answer,
  type BuildNode,
  fixture,
  graphFor,
  type Mode,
  modes,
  question,
  type RetryShape,
  reopenSaver,
} from '../src/fixture.js';

const mechanisms = ['envelope', 'sidecar', 'author'] as const;
type Mechanism = (typeof mechanisms)[number] | 'baseline';
const definition = defineAgentDefinition({
  id: 'spike/replay-request-digest',
  version: '1.0.0',
  executor: 'langgraph-js',
  input: z.unknown(),
  capabilities: {
    optional: { 'observe@1': { kind: 'read', input: z.string(), output: z.string() } },
  },
});

const runtimes: Array<{ dispose(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
});

async function setup(
  mode: Mode,
  kind: Mechanism,
  build: (ask: AskSites, host: LangGraphHost) => ReturnType<BuildNode>,
  previous?: { saver: MemorySaver; recovery: MemoryRecoveryStore; sessionId: SessionId },
  retry?: RetryShape,
  cache?: AskingCache,
) {
  const saver = previous === undefined ? new MemorySaver() : reopenSaver(previous.saver);
  const recovery = previous?.recovery ?? new MemoryRecoveryStore();
  const inputs: string[] = [];
  const observedCalls: string[] = [];
  let peek: (() => ReturnType<Awaited<ReturnType<typeof adapter.prepare>>['pending']>) | undefined;
  const candidate = kind === 'envelope' || kind === 'sidecar' ? adapterCandidate(kind) : undefined;
  const adapter = createLangGraphAdapter();
  const prepare = adapter.prepare.bind(adapter);
  adapter.prepare = async (...args) => {
    const executor = await prepare(...args);
    peek = () => executor.pending(instance.sessionId, { registerRestoredData: () => {} });
    return executor;
  };
  const runtime = createRuntime({
    appId: 'spike-replay-request-digest',
    executors: [adapter],
    urlAllowlist: [],
  });
  runtimes.push(runtime);
  const instance = await runtime.create(definition, {
    principalScope: 'fixture',
    agent: (host: LangGraphHost) => {
      const graph = graphFor(mode, saver, (ask) => build(ask, host), candidate, retry, cache);
      const instrumented = candidate?.instrument(graph) ?? graph;
      const transform = instrumented.transform.bind(instrumented);
      instrumented.transform = async function* (source, config) {
        const { value } = await source.next();
        inputs.push(value === null ? 'null' : 'input');
        async function* forward(): AsyncGenerator<unknown> {
          yield value;
        }
        yield* transform(forward(), config);
      };
      return instrumented;
    },
    recovery,
    ...(previous === undefined ? {} : { sessionId: previous.sessionId }),
    bindings: {
      'observe@1': {
        kind: 'read',
        destination: 'host-server',
        timeoutMs: 1000,
        concurrency: 1,
        grantScope: 'instance',
        approval: 'none',
        retry: 'none',
        invoke: async (input: unknown) => {
          observedCalls.push(String(input));
          return 'observed';
        },
      },
    },
  });
  await instance.prepare();
  const getRun = () => instance.getSnapshot().run;
  return {
    runtime,
    instance,
    sessionId: instance.sessionId,
    saver,
    recovery,
    observedCalls,
    inputs,
    getRun,
    peek: () => peek?.(),
    status: (status: string) =>
      vi.waitFor(() => expect(getRun()?.status).toBe(status), retry === 'runnable' ? 4000 : 1000),
    async dispatch(submission: Submission): Promise<UserInteractionEvent> {
      const run = getRun()!;
      const event = {
        ...run.pending!,
        instanceId: instance.instanceId,
        runId: run.runId,
        ...submission,
      };
      expect(await instance.dispatch(event)).toMatchObject({ status: 'accepted' });
      return event;
    },
  };
}

const payloadFor = (kind: Mechanism, id: string) => ({
  choice: 'yes',
  ...(kind === 'author' ? { questionId: id } : {}),
});

const responseFor = (kind: Mechanism, id: string) => ({
  action: 'submit',
  payload: payloadFor(kind, id),
});

test.each(modes)('D1: reopened checkpoint and accepted but unconsumed inbox (%s)', async (mode) => {
  for (const kind of mechanisms) {
    let id = 'published';
    const returned: Submission[] = [];
    const seen: Array<{ id: string; accepted: unknown }> = [];
    const build: BuildNode =
      ({ helper }) =>
      (config) => {
        const request = question(id);
        const response = helper(
          kind === 'author' ? { ...request, props: { ...request.props, questionId: id } } : request,
          config,
        );
        returned.push(response);
        if (kind === 'author') authoredAnswer(response, id);
        seen.push({ id, accepted: response });
        return [response];
      };
    const original = await setup(mode, kind, build);
    await original.instance.start({});
    await original.status('waiting_input');
    const pending = original.getRun()!.pending!;
    expect(
      await original.recovery.acceptSubmission(original.sessionId, {
        interactionId: pending.interactionId,
        action: 'submit',
        payload: payloadFor(kind, 'published'),
      }),
    ).toBe('accepted');
    const previousTuple = await original.saver.getTuple({
      configurable: { thread_id: original.sessionId },
    });
    expect(previousTuple?.pendingWrites?.some(([, key]) => key === '__resume__')).toBe(false);
    await original.runtime.dispose();
    id = 'changed';
    const reopened = await setup(mode, kind, build, original);
    expect(await reopened.instance.restore()).toBeDefined();
    await reopened.status('failed');
    expect(reopened.getRun()?.error).toMatchObject({ code: 'unsupported' });
    expect(reopened.getRun()?.pending).toBeUndefined();
    expect(returned).toEqual(kind === 'author' ? [responseFor(kind, 'published')] : []);
    expect(seen).toEqual([]);
    expect(await reopened.recovery.submissions(reopened.sessionId)).toMatchObject([
      { status: 'accepted' },
    ]);
  }
});

test.each(modes)(
  'D2: an earlier changed question at a later answer, then fresh reads and restore (%s)',
  async (mode) => {
    for (const kind of mechanisms) {
      for (const count of [2, 3]) {
        let first = 'first';
        const seen: string[] = [];
        const changedReceipts: Submission[] = [];
        const build: BuildNode =
          ({ helper }) =>
          (config) =>
            [first, 'second', 'third'].slice(0, count).map((id) => {
              const request = question(id);
              const response = helper(
                kind === 'author'
                  ? { ...request, props: { ...request.props, questionId: id } }
                  : request,
                config,
              );
              if (id === 'changed-first') changedReceipts.push(response);
              if (kind === 'author') authoredAnswer(response, id);
              seen.push(id);
              return response;
            });
        const original = await setup(mode, kind, build);
        await original.instance.start({});
        await original.status('waiting_input');
        const firstId = original.getRun()!.pending!.interactionId;
        await original.dispatch(responseFor(kind, 'first'));
        await original.status('waiting_input');
        if (count === 3) {
          await original.dispatch(responseFor(kind, 'second'));
          await original.status('waiting_input');
        }
        const last = original.getRun()!.pending!;
        expect(last.interactionId).toBe(`${firstId}:${count - 1}`);
        expect(last.props).toMatchObject({ id: count === 2 ? 'second' : 'third' });
        first = 'changed-first';
        const sent = await original.dispatch(responseFor(kind, count === 2 ? 'second' : 'third'));
        await original.status('failed');
        expect(original.getRun()?.error).toMatchObject({ code: 'unsupported' });
        expect(original.getRun()?.pending).toBeUndefined();
        expect(changedReceipts).toEqual(kind === 'author' ? [responseFor(kind, 'first')] : []);
        expect(seen).not.toContain('changed-first');
        expect(await original.recovery.submissions(original.sessionId)).toMatchObject([
          ...Array.from({ length: count - 1 }, () => ({ status: 'consumed' })),
          { status: 'accepted' },
        ]);
        const wrongPending = { ...last, interactionId: firstId };
        expect(await original.peek()).toEqual(wrongPending);
        expect(await original.peek()).toEqual(wrongPending);
        await original.runtime.dispose();
        const reopened = await setup(mode, kind, build, original);
        expect(await reopened.peek()).toEqual(wrongPending);
        expect(await reopened.peek()).toEqual(wrongPending);
        expect(await reopened.instance.restore()).toBeDefined();
        await reopened.status('waiting_input');
        expect(reopened.getRun()?.pending).toEqual(wrongPending);
        const dispatch = await reopened.instance.dispatch({
          ...sent,
          instanceId: reopened.instance.instanceId,
        });
        expect(dispatch).toMatchObject({ error: { code: 'stale' } });
        expect(
          await reopened.instance.dispatch({
            ...sent,
            instanceId: reopened.instance.instanceId,
            runId: reopened.getRun()!.runId,
          }),
        ).toMatchObject({ error: { code: 'duplicate' } });
        expect(
          await reopened.instance.dispatch({
            ...sent,
            ...wrongPending,
            instanceId: reopened.instance.instanceId,
            runId: reopened.getRun()!.runId,
          }),
        ).toMatchObject({ error: { code: 'duplicate' } });
        expect(reopened.inputs).toEqual([]);
        expect(seen).not.toContain('changed-first');
        expect(await reopened.recovery.submissions(reopened.sessionId)).toMatchObject(
          Array.from({ length: count }, () => ({ status: 'consumed' })),
        );
      }
    }
  },
);

test.each(modes)(
  'D2 control: a plain error after replay in the shipped adapter (%s)',
  async (mode) => {
    for (const [count, throwAfter] of [
      [2, 1],
      [3, 1],
      [3, 2],
    ] as const) {
      let failingResume = false;
      const ids = ['first', 'second', 'third'].slice(0, count);
      const firstAnswer = { action: 'reject', payload: { choice: 'first-answer' } };
      const secondAnswer = { action: 'submit', payload: { choice: 'second-answer' } };
      const build: BuildNode =
        ({ helper }) =>
        (config) =>
          ids.map((id, index) => {
            const response = helper(question(id), config);
            if (failingResume && index + 1 === throwAfter)
              throw new Error('Scripted replay error.');
            return response;
          });
      const original = await setup(mode, 'baseline', build);
      await original.instance.start({});
      await original.status('waiting_input');
      const firstId = original.getRun()!.pending!.interactionId;
      await original.dispatch(firstAnswer);
      await original.status('waiting_input');
      if (count === 3) {
        await original.dispatch(secondAnswer);
        await original.status('waiting_input');
      }
      const last = original.getRun()!.pending!;
      expect(last.interactionId).toBe(`${firstId}:${count - 1}`);
      const lastAnswer = { action: 'submit', payload: { choice: 'last-answer' } };
      failingResume = true;
      const sent = await original.dispatch(lastAnswer);
      await original.status('failed');
      expect(original.getRun()?.error?.code).toBe('executor_error');
      const tuple = await original.saver.getTuple({
        configurable: { thread_id: original.sessionId },
      });
      expect(tuple?.pendingWrites).toContainEqual([
        expect.any(String),
        '__resume__',
        [firstAnswer, secondAnswer].slice(0, throwAfter),
      ]);
      expect((await original.recovery.submissions(original.sessionId)).at(-1)?.status).toBe(
        'accepted',
      );
      await original.runtime.dispose();
      const reopened = await setup(mode, 'baseline', build, original);
      if (throwAfter === 2) {
        await expect(reopened.peek()).rejects.toMatchObject({ code: 'unsupported' });
        await expect(reopened.instance.restore()).rejects.toMatchObject({ code: 'executor_error' });
        expect(reopened.getRun()?.pending).toBeUndefined();
      } else {
        expect(await reopened.instance.restore()).toBeDefined();
        await reopened.status('waiting_input');
        const wrongPending = { ...last, interactionId: firstId };
        expect(reopened.getRun()?.pending).toEqual(wrongPending);
        expect(
          await reopened.instance.dispatch({
            ...sent,
            ...wrongPending,
            instanceId: reopened.instance.instanceId,
            runId: reopened.getRun()!.runId,
          }),
        ).toMatchObject({ error: { code: 'duplicate' } });
      }
      expect(reopened.inputs).toEqual([]);
    }
  },
);

test.each(modes)(
  'D8: a node retry shifts a later answer into the first question (%s)',
  async (mode) => {
    for (const [kind, retry] of [
      ['baseline', 'node'],
      ['baseline', 'defaults'],
      ['baseline', 'compiled'],
      ['baseline', undefined],
      ['author', 'node'],
    ] as const) {
      let transient = false;
      const acted: Submission[] = [];
      const replayed: Submission[] = [];
      let lastResume = false;
      const original = await setup(
        mode,
        kind,
        ({ helper }) =>
          (config) => {
            const first = question('first');
            const response = helper(
              kind === 'author'
                ? { ...first, props: { ...first.props, questionId: 'first' } }
                : first,
              config,
            );
            if (lastResume) replayed.push(response);
            if (kind === 'author') authoredAnswer(response, 'first');
            if (transient) {
              transient = false;
              throw new Error('Scripted transient replay error.');
            }
            if (lastResume) acted.push(response);
            const second = question('second');
            return [
              response,
              helper(
                kind === 'author'
                  ? { ...second, props: { ...second.props, questionId: 'second' } }
                  : second,
                config,
              ),
            ];
          },
        undefined,
        retry,
      );
      await original.instance.start({});
      await original.status('waiting_input');
      const firstId = original.getRun()!.pending!.interactionId;
      const firstAnswer = {
        action: 'reject',
        payload: { ...payloadFor(kind, 'first'), choice: 'no' },
      };
      await original.dispatch(firstAnswer);
      await original.status('waiting_input');
      expect(original.getRun()?.pending).toMatchObject({
        interactionId: `${firstId}:1`,
        props: { id: 'second' },
      });
      transient = true;
      lastResume = true;
      const laterAnswer = responseFor(kind, 'second');
      await original.dispatch(laterAnswer);
      const shifted = kind === 'baseline' && retry;
      await original.status(shifted ? 'waiting_input' : 'failed');
      expect(replayed).toEqual(retry ? [firstAnswer, laterAnswer] : [firstAnswer]);
      expect(acted).toEqual(shifted ? [laterAnswer] : []);
      if (shifted) {
        expect(original.getRun()?.pending).toMatchObject({
          interactionId: `${firstId}:2`,
          props: { id: 'second' },
        });
      } else {
        expect(original.getRun()?.error?.code).toBe(
          kind === 'author' ? 'unsupported' : 'executor_error',
        );
      }
    }
  },
);

test.each(modes)('D8 control: a node retry re-interrupts with one question (%s)', async (mode) => {
  let transient = false;
  let attempts = 0;
  const acted: Submission[] = [];
  const build: BuildNode =
    ({ helper }) =>
    (config) => {
      attempts += 1;
      const response = helper(question('only'), config);
      if (transient) {
        transient = false;
        throw new Error('Scripted transient replay error.');
      }
      acted.push(response);
      return [response];
    };
  const original = await setup(mode, 'baseline', build, undefined, 'node');
  await original.instance.start({});
  await original.status('waiting_input');
  attempts = 0;
  transient = true;
  await original.dispatch(answer);
  await original.status('failed');
  expect(attempts).toBe(2);
  expect(original.getRun()?.error?.code).toBe('unsupported');
  expect(original.getRun()?.pending).toBeUndefined();
  expect(acted).toEqual([]);
  expect(await original.recovery.submissions(original.sessionId)).toMatchObject([
    { status: 'accepted' },
  ]);
  await original.runtime.dispose();

  const reopened = await setup(mode, 'baseline', build, original, 'node');
  expect(await reopened.instance.restore()).toBeDefined();
  await reopened.status('succeeded');
  expect(acted).toEqual([answer]);
  expect(await reopened.recovery.submissions(reopened.sessionId)).toMatchObject([
    { status: 'consumed' },
  ]);
});

test.each(modes)('D9: two questions in a try/catch retry loop shift answers (%s)', async (mode) => {
  let transient = false;
  let finalResume = false;
  const acted: Submission[] = [];
  const graph = await setup(mode, 'baseline', ({ helper }) => (config) => {
    const ask = () => {
      const first = helper(question('first'), config);
      if (transient) {
        transient = false;
        throw new Error('Scripted transient replay error.');
      }
      if (finalResume) acted.push(first);
      return [first, helper(question('second'), config)];
    };
    try {
      return ask();
    } catch (error) {
      if (isGraphInterrupt(error)) throw error;
      return ask();
    }
  });
  await graph.instance.start({});
  await graph.status('waiting_input');
  const firstId = graph.getRun()!.pending!.interactionId;
  await graph.dispatch({ action: 'reject', payload: { choice: 'first-no' } });
  await graph.status('waiting_input');
  expect(graph.getRun()?.pending).toMatchObject({
    interactionId: `${firstId}:1`,
    props: { id: 'second' },
  });
  transient = true;
  finalResume = true;
  const laterAnswer = { action: 'submit', payload: { choice: 'second-yes' } };
  await graph.dispatch(laterAnswer);
  await graph.status('waiting_input');
  expect(acted).toEqual([laterAnswer]);
  expect(graph.getRun()?.pending).toMatchObject({
    interactionId: `${firstId}:2`,
    props: { id: 'second' },
  });
});

test.each(modes)(
  'D9: withRetry can replace the second question without a plain error (%s)',
  async (mode) => {
    const delivered: Array<{ id: string; response: Submission }> = [];
    const graph = await setup(
      mode,
      'baseline',
      ({ helper }) =>
        (config) =>
          ['first', 'second'].map((id) => {
            const response = helper(question(id), config);
            delivered.push({ id, response });
            return response;
          }),
      undefined,
      'runnable',
    );
    await graph.instance.start({});
    await graph.status('waiting_input');
    const firstId = graph.getRun()!.pending!.interactionId;
    expect(graph.getRun()?.pending?.props).toMatchObject({ id: 'first' });
    const firstAnswer = { action: 'submit', payload: { choice: 'first-yes' } };
    await graph.dispatch(firstAnswer);
    await graph.status('waiting_input');
    expect(graph.getRun()?.pending).toMatchObject({
      interactionId: `${firstId}:1`,
      props: { id: 'first' },
    });
    delivered.length = 0;
    const secondAnswer = { action: 'submit', payload: { choice: 'first-yes-again' } };
    await graph.dispatch(secondAnswer);
    await graph.status('succeeded');
    expect(delivered).toEqual([
      { id: 'first', response: firstAnswer },
      { id: 'second', response: secondAnswer },
    ]);
  },
  12000,
);

test.each(modes)(
  'D9: retrying one question drops a new reject, even with the ID check (%s)',
  async (mode) => {
    for (const retry of ['manual', 'runnable'] as const) {
      let transient = true;
      const acted: Submission[] = [];
      const replayed: Submission[] = [];
      const graph = await setup(
        mode,
        'author',
        ({ helper }) =>
          (config) => {
            const ask = () => {
              const request = question('only');
              const response = helper(
                { ...request, props: { ...request.props, questionId: 'only' } },
                config,
              );
              authoredAnswer(response, 'only');
              replayed.push(response);
              if (transient) {
                transient = false;
                throw new Error('Scripted transient replay error.');
              }
              acted.push(response);
              return [response];
            };
            if (retry === 'runnable') return ask();
            try {
              return ask();
            } catch (error) {
              if (isGraphInterrupt(error)) throw error;
              return ask();
            }
          },
        undefined,
        retry === 'runnable' ? 'runnable' : undefined,
      );
      await graph.instance.start({});
      await graph.status('waiting_input');
      const firstId = graph.getRun()!.pending!.interactionId;
      const approval = responseFor('author', 'only');
      await graph.dispatch(approval);
      await graph.status('waiting_input');
      expect(graph.getRun()?.pending).toMatchObject({
        interactionId: `${firstId}:1`,
        props: { id: 'only', questionId: 'only' },
      });
      await graph.dispatch({ action: 'reject', payload: { questionId: 'only', choice: 'no' } });
      await graph.status('succeeded');
      expect(replayed).toEqual([approval, approval]);
      expect(acted).toEqual([approval]);
    }
  },
  12000,
);

test.each(modes)('D10: concurrent request order can move an approval (%s)', async (mode) => {
  for (const mechanism of ['Promise.all', 'ToolNode'] as const) {
    for (const flip of [false, true]) {
      let firstToAsk = 'B';
      const received: Record<string, Submission> = {};
      const graph = await setup(mode, 'baseline', ({ helper }) => async (config) => {
        const gate = Promise.withResolvers<void>();
        const ask = async (id: string, nodeConfig: LangGraphRunnableConfig) => {
          if (id === firstToAsk) gate.resolve();
          else await gate.promise;
          const response = helper(question(id), nodeConfig);
          received[id] = response;
          return response.action;
        };
        const ids = ['A', 'B'];
        if (mechanism === 'Promise.all') return Promise.all(ids.map((id) => ask(id, config)));
        const askingTool = tool(({ id }, toolConfig) => ask(id, toolConfig!), {
          name: 'ask',
          description: 'Ask a scripted question.',
          schema: z.object({ id: z.string() }),
        });
        const node = new ToolNode([askingTool], { handleToolErrors: false });
        const result = await node.invoke(
          {
            messages: [
              new AIMessage({
                content: '',
                tool_calls: ids.map((id) => ({ id, name: 'ask', args: { id } })),
              }),
            ],
          },
          config,
        );
        return result.messages.map((message: ToolMessage) => message.content);
      });
      await graph.instance.start({});
      await graph.status('waiting_input');
      const firstId = graph.getRun()!.pending!.interactionId;
      expect(graph.getRun()?.pending?.props).toMatchObject({ id: 'B' });
      if (flip) firstToAsk = 'A';
      const approval = { action: 'submit', payload: { choice: 'approve-B' } };
      await graph.dispatch(approval);
      await graph.status('waiting_input');
      expect(received).toEqual({ [flip ? 'A' : 'B']: approval });
      const nextQuestion = flip ? 'B' : 'A';
      expect(graph.getRun()?.pending).toMatchObject({
        interactionId: `${firstId}:1`,
        props: { id: nextQuestion },
      });
      const reject = { action: 'reject', payload: { choice: `reject-${nextQuestion}` } };
      await graph.dispatch(reject);
      await graph.status('succeeded');
      expect(received).toEqual(flip ? { A: approval, B: reject } : { B: approval, A: reject });
    }
  }
});

test.each(modes)(
  'D11: swallowing a pause shifts the answer and rethrow preserves order (%s)',
  async (mode) => {
    for (const rethrow of [false, true]) {
      const received: { A?: Submission; B?: Submission } = {};
      const graph = await setup(mode, 'baseline', ({ helper }) => (config) => {
        let first: Submission;
        try {
          first = helper(question('A'), config);
          received.A = first;
        } catch (error) {
          if (rethrow && isGraphInterrupt(error)) throw error;
          first = { action: 'reject', payload: { choice: 'default' } };
        }
        const second = helper(question('B'), config);
        received.B = second;
        return [first, second];
      });
      await graph.instance.start({});
      await graph.status('waiting_input');
      const firstId = graph.getRun()!.pending!.interactionId;
      const shown = rethrow ? 'A' : 'B';
      expect(graph.getRun()?.pending?.props).toMatchObject({ id: shown });
      const approval = { action: 'submit', payload: { choice: `approve-${shown}` } };
      await graph.dispatch(approval);
      await graph.status('waiting_input');
      expect(received).toEqual({ A: approval });
      expect(graph.getRun()?.pending).toMatchObject({
        interactionId: `${firstId}:1`,
        props: { id: 'B' },
      });
      const reject = { action: 'reject', payload: { choice: 'reject-B' } };
      await graph.dispatch(reject);
      await graph.status('succeeded');
      expect(received).toEqual({ A: approval, B: reject });
    }
  },
);

test.each(modes)('D13: cached questions are skipped across sessions (%s)', async (mode) => {
  for (const source of ['node', 'defaults', undefined] as const) {
    for (const count of [1, 2]) {
      const cache = source === undefined ? undefined : { source, store: new InMemoryCache() };
      let executions = 0;
      const ids = ['first', 'second'].slice(0, count);
      const build: BuildNode =
        ({ helper }) =>
        (config) => {
          executions += 1;
          return ids.map((id) => helper(question(id), config));
        };
      const first = await setup(mode, 'baseline', build, undefined, undefined, cache);
      await first.instance.start({});
      for (const id of ids) {
        await first.status('waiting_input');
        expect(first.getRun()?.pending?.props).toMatchObject({ id });
        await first.dispatch(answer);
      }
      await first.status('succeeded');
      expect(executions).toBe(count + 1);
      await first.runtime.dispose();

      const second = await setup(mode, 'baseline', build, undefined, undefined, cache);
      expect(second.sessionId).not.toBe(first.sessionId);
      await second.instance.start({});
      const reject = { action: 'reject', payload: { choice: 'no' } };
      if (cache === undefined) {
        for (const id of ids) {
          await second.status('waiting_input');
          expect(second.getRun()?.pending?.props).toMatchObject({ id });
          await second.dispatch(reject);
        }
      }
      await second.status('succeeded');
      expect(second.getRun()?.pending).toBeUndefined();
      expect(executions).toBe(cache === undefined ? 2 * (count + 1) : count + 1);
      const tuple = await second.saver.getTuple({ configurable: { thread_id: second.sessionId } });
      const received = ids.map(() => (cache === undefined ? reject : answer));
      expect(tuple?.checkpoint.channel_values['answers']).toEqual(received);
      expect(await second.recovery.submissions(second.sessionId)).toHaveLength(
        cache === undefined ? count : 0,
      );
    }
  }
});

test.each(modes)(
  'D3: single committed answer retry uses null and keeps the previous answer (%s)',
  async (mode) => {
    let fail = true;
    const build: BuildNode =
      ({ helper }) =>
      (config) => {
        const response = helper(question('original'), config);
        if (fail) throw new Error('Scripted failure after the committed answer.');
        return [response];
      };
    const original = await fixture(mode, build);
    await original.start();
    const pending = (await original.pending())!;
    expect((await original.resume(pending.interactionId)).at(-1)).toMatchObject({
      type: 'error',
      error: { code: 'executor_error' },
    });
    fail = false;
    for (const kind of ['envelope', 'sidecar'] as const) {
      const reopened = await fixture(
        mode,
        build,
        reopenSaver(original.saver),
        adapterCandidate(kind),
      );
      const registered: unknown[] = [];
      expect(await reopened.pending((value) => registered.push(value))).toEqual(pending);
      expect(registered).toContainEqual(answer);
      expect(registered.every((value) => JSON.stringify(value) === JSON.stringify(answer))).toBe(
        true,
      );
      expect(
        (await reopened.resume(pending.interactionId, { action: 'reject', payload: 'late' })).at(
          -1,
        ),
      ).toMatchObject({
        type: 'output',
        output: { answers: [answer] },
      });
    }
  },
);

test.each(mechanisms)(
  'D4: a caught %s refusal still dispatches a broker-bound capability',
  async (kind) => {
    let id = 'before';
    const graph = await setup('sync', kind, ({ helper }, host) => async (config) => {
      try {
        const response = helper(question(id), config);
        if (kind === 'author') authoredAnswer(response, id);
        return [response];
      } catch (error) {
        if (isGraphInterrupt(error)) throw error;
        return [await host.capabilities.call('observe@1', 'caught', config)];
      }
    });
    await graph.instance.start({});
    await graph.status('waiting_input');
    id = 'after';
    await graph.dispatch(responseFor(kind, 'before'));
    await graph.status(kind === 'author' ? 'succeeded' : 'failed');
    expect(graph.observedCalls).toEqual(['caught']);
    expect(graph.getRun()?.error?.code).toBe(kind === 'author' ? undefined : 'unsupported');
    expect(await graph.recovery.submissions(graph.sessionId)).toMatchObject([
      { status: kind === 'author' ? 'consumed' : 'accepted' },
    ]);
    await graph.runtime.dispose();
    const restored = await setup('sync', kind, () => () => [], graph);
    expect(await restored.instance.restore()).toBeUndefined();
    expect(await restored.recovery.submissions(restored.sessionId)).toMatchObject([
      { status: 'consumed' },
    ]);
  },
);

test('D5: a committed binding reaches the shipped restored-data hook', async () => {
  for (const kind of ['envelope', 'sidecar'] as const) {
    const graph = await fixture(
      'sync',
      ({ helper }) =>
        (config) => [helper(question('first'), config), helper(question('second'), config)],
      undefined,
      adapterCandidate(kind),
    );
    await graph.start();
    await graph.resume((await graph.pending())!.interactionId);
    const registrations: unknown[] = [];
    await graph.pending((value) => registrations.push(value));
    const expected =
      kind === 'envelope' ? { binding: canonicalJson(question('first')), answer } : answer;
    expect(registrations).toContainEqual(expected);
    expect(registrations).toEqual(registrations.map(() => expected));
  }
});

test.each(modes)(
  'D6: reopening between answers loses the sidecar for the committed answer (%s)',
  async (mode) => {
    const cases = [
      ...mechanisms.map((kind) => ({ kind, changed: 'second' })),
      { kind: 'sidecar', changed: 'neither' } as const,
    ];
    for (const { kind, changed } of cases) {
      let first = 'first';
      const seen: Array<{ id: string; response: Submission }> = [];
      const build: BuildNode =
        ({ helper }) =>
        (config) => {
          const req = question(first);
          const response = helper(
            kind === 'author' ? { ...req, props: { ...req.props, questionId: first } } : req,
            config,
          );
          if (kind === 'author') authoredAnswer(response, first);
          seen.push({ id: first, response });
          return [response, helper(question('second'), config)];
        };
      const original = await setup(mode, kind, build);
      await original.instance.start({});
      await original.status('waiting_input');
      await original.dispatch(responseFor(kind, 'first'));
      await original.status('waiting_input');
      const pending = original.getRun()!.pending!;
      expect(
        await original.recovery.acceptSubmission(original.sessionId, {
          interactionId: pending.interactionId,
          action: 'submit',
          payload: { ...payloadFor(kind, 'second'), choice: 'no' },
        }),
      ).toBe('accepted');
      await original.runtime.dispose();
      // Only the current pause is available to the reloaded sidecar. Changing the
      // first question to match neither request checks that a comparison still runs.
      first = changed;
      const reopened = await setup(mode, kind, build, original);
      expect(await reopened.instance.restore()).toBeDefined();
      const accepted = kind === 'sidecar' && changed === 'second';
      await reopened.status(accepted ? 'succeeded' : 'failed');
      const firstAnswer = responseFor(kind, 'first');
      expect(seen).toEqual([
        { id: 'first', response: firstAnswer },
        ...(accepted ? [{ id: 'second', response: firstAnswer }] : []),
      ]);
      expect(reopened.getRun()?.error?.code).toBe(accepted ? undefined : 'unsupported');
    }
  },
);

test.each(modes)(
  'D7: fresh restore retries a refused first answer through null input (%s)',
  async (mode) => {
    for (const kind of mechanisms) {
      let id = 'before';
      const seen: string[] = [];
      const build: BuildNode =
        ({ helper }) =>
        (config) => {
          const response = helper(question(id), config);
          if (kind === 'author') authoredAnswer(response, id);
          seen.push(id);
          return [response];
        };
      const original = await setup(mode, kind, build);
      await original.instance.start({});
      await original.status('waiting_input');
      id = 'after';
      await original.dispatch(responseFor(kind, 'before'));
      await original.status('failed');
      expect(original.getRun()?.error?.code).toBe('unsupported');
      let previous = original;
      for (let restore = 0; restore < (kind === 'author' ? 3 : 1); restore++) {
        expect(await previous.recovery.submissions(previous.sessionId)).toMatchObject([
          { status: 'accepted' },
        ]);
        if (kind !== 'author' || previous !== original) await previous.runtime.dispose();
        const reopened = await setup(mode, kind, build, previous);
        expect(await reopened.instance.restore()).toBeDefined();
        await reopened.status(kind === 'sidecar' ? 'succeeded' : 'failed');
        expect(reopened.inputs).toEqual(['null']);
        expect(reopened.getRun()?.pending).toBeUndefined();
        expect(reopened.getRun()?.error?.code).toBe(kind === 'sidecar' ? undefined : 'unsupported');
        previous = reopened;
      }
      expect(seen).toEqual(kind === 'sidecar' ? ['after'] : []);
      expect(await previous.recovery.submissions(previous.sessionId)).toMatchObject([
        { status: kind === 'sidecar' ? 'consumed' : 'accepted' },
      ]);
      if (kind === 'author') {
        await expect(previous.instance.start({})).rejects.toMatchObject({ code: 'invalid' });
        const fresh = await setup(mode, kind, build);
        expect(fresh.sessionId).not.toBe(original.sessionId);
        for (const starting of [original, fresh]) {
          await starting.instance.start({});
          await starting.status('waiting_input');
          expect(starting.getRun()?.pending?.props).toMatchObject({ id: 'after' });
          await starting.dispatch(responseFor(kind, 'after'));
          await starting.status('succeeded');
        }
        expect(seen).toEqual(['after', 'after']);
      }
    }
  },
);
