// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import {
  createRuntime,
  defineAgentDefinition,
  type SessionId,
  type Submission,
  type UserInteractionEvent,
} from '@galaxie-ai/core';
import { isGraphInterrupt, MemorySaver } from '@langchain/langgraph/web';
import { afterEach, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createLangGraphAdapter } from '../../../packages/adapter-langgraph/src/adapter.js';
import type { LangGraphHost } from '../../../packages/adapter-langgraph/src/host.js';
import { MemoryRecoveryStore } from '../../../packages/core/test/support/memory-recovery-store.js';
import { adapterCandidate, authoredAnswer, canonicalJson } from '../src/candidates.js';
import {
  type AskSites,
  answer,
  type BuildNode,
  fixture,
  graphFor,
  type Mode,
  modes,
  question,
  reopenSaver,
} from '../src/fixture.js';

const mechanisms = ['envelope', 'sidecar', 'author'] as const;
type Mechanism = (typeof mechanisms)[number];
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
) {
  const saver = previous === undefined ? new MemorySaver() : reopenSaver(previous.saver);
  const recovery = previous?.recovery ?? new MemoryRecoveryStore();
  const inputs: string[] = [];
  const observedCalls: string[] = [];
  let peek: (() => ReturnType<Awaited<ReturnType<typeof adapter.prepare>>['pending']>) | undefined;
  const candidate = kind === 'author' ? undefined : adapterCandidate(kind);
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
      const graph = graphFor(mode, saver, (ask) => build(ask, host), candidate);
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
    status: (status: string) => vi.waitFor(() => expect(getRun()?.status).toBe(status)),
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
    const seen: Array<{ id: string; accepted: unknown }> = [];
    const build: BuildNode =
      ({ helper }) =>
      (config) => {
        const request = question(id);
        const response = helper(
          kind === 'author' ? { ...request, props: { ...request.props, questionId: id } } : request,
          config,
        );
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
    for (const kind of mechanisms) {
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
      // The changed first question matches the second request. The reloaded sidecar
      // sees only the current pause, so its next binding is shifted to ordinal zero.
      first = 'second';
      const reopened = await setup(mode, kind, build, original);
      expect(await reopened.instance.restore()).toBeDefined();
      await reopened.status(kind === 'sidecar' ? 'succeeded' : 'failed');
      const firstAnswer = responseFor(kind, 'first');
      expect(seen).toEqual([
        { id: 'first', response: firstAnswer },
        ...(kind === 'sidecar' ? [{ id: 'second', response: firstAnswer }] : []),
      ]);
      expect(reopened.getRun()?.error?.code).toBe(kind === 'sidecar' ? undefined : 'unsupported');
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
      await original.runtime.dispose();
      const reopened = await setup(mode, kind, build, original);
      expect(await reopened.instance.restore()).toBeDefined();
      await reopened.status(kind === 'sidecar' ? 'succeeded' : 'failed');
      expect(reopened.inputs).toEqual(['null']);
      expect(seen).toEqual(kind === 'sidecar' ? ['after'] : []);
      expect(reopened.getRun()?.error?.code).toBe(kind === 'sidecar' ? undefined : 'unsupported');
    }
  },
);
