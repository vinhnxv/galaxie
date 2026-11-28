// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import type { ExecutorEvent, Submission } from '@galaxie-ai/core';
import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { RunnableLambda } from '@langchain/core/runnables';
import { tool } from '@langchain/core/tools';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import { type LangGraphRunnableConfig, NodeInterrupt } from '@langchain/langgraph/web';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { adapterCandidate, authoredAnswer, canonicalJson } from '../src/candidates.js';
import { answer, type BuildNode, fixture, modes, question, surfaceRecord } from '../src/fixture.js';

const mechanisms = ['envelope', 'sidecar', 'author'] as const;
const refusal = { type: 'error', error: { code: 'unsupported' } };
const output = (answers: unknown[]) => ({ type: 'output', output: { answers } });
const echoed = (id: string, action = 'submit'): Submission => ({
  action,
  payload: { questionId: id, choice: 'yes' },
});

const changes = {
  unchanged: (value: ReturnType<typeof question>) => value,
  'object key order': (value: ReturnType<typeof question>) => ({
    ...value,
    props: { choices: value.props.choices, id: value.props.id },
  }),
  'array order': (value: ReturnType<typeof question>) => ({
    ...value,
    props: { ...value.props, choices: [...value.props.choices].reverse() },
  }),
  props: (value: ReturnType<typeof question>) => ({
    ...value,
    props: { ...value.props, id: 'changed' },
  }),
  component: (value: ReturnType<typeof question>) => ({ ...value, component: 'tests.Other/v1' }),
  surfaceId: (value: ReturnType<typeof question>) => ({ ...value, surfaceId: 'other' }),
  viewRevision: (value: ReturnType<typeof question>) => ({ ...value, viewRevision: 'v2' }),
} as const;

for (const kind of mechanisms) {
  test.each(Object.entries(changes))('C1: %s comparison for ' + kind, async (field, change) => {
    for (const check of [true, false]) {
      const original = question('published');
      let value = original;
      const received: Submission[] = [];
      const build: BuildNode =
        ({ helper }) =>
        (config) => {
          const expected = canonicalJson(value);
          const request =
            kind === 'author'
              ? { ...value, props: { ...value.props, questionId: expected } }
              : value;
          const response = helper(request, config);
          if (kind === 'author') authoredAnswer(response, expected, check);
          received.push(response);
          return [response];
        };
      const graph = await fixture(
        'sync',
        build,
        undefined,
        kind === 'author' ? undefined : adapterCandidate(kind, check),
      );
      await graph.start();
      const pending = (await graph.pending())!;
      const submission = kind === 'author' ? echoed(canonicalJson(original)) : answer;
      value = change(original);
      const events = await graph.resume(pending.interactionId, submission);
      const mismatch = check && field !== 'unchanged' && field !== 'object key order';
      expect(events.at(-1)).toMatchObject(mismatch ? refusal : output([submission]));
      expect(received).toEqual(mismatch ? [] : [submission]);
    }
  });

  test.each(['unchanged', 'dataModel', 'child', 'catalogId'] as const)(
    'C2: surface %s for ' + kind,
    async (field) => {
      for (const check of [true, false]) {
        const value = surfaceRecord();
        const initialBinding = canonicalJson(value);
        const received: Submission[] = [];
        const graph = await fixture(
          'sync',
          ({ surface }) =>
            (config) => {
              const response = surface(value, config);
              if (kind === 'author') authoredAnswer(response, canonicalJson(value), check);
              received.push(response);
              return [response];
            },
          undefined,
          kind === 'author' ? undefined : adapterCandidate(kind, check),
        );
        await graph.start();
        const pending = (await graph.pending())!;
        expect(pending.surface).toMatchObject({
          revision: 1,
          components: { root: value.components.root },
        });
        if (field === 'dataModel') value.dataModel.amount = 20;
        if (field === 'child') value.components.child.text = 'changed';
        if (field === 'catalogId') value.catalogId = 'other';
        const response = kind === 'author' ? echoed(initialBinding) : answer;
        const events = await graph.resume(pending.interactionId, response);
        const mismatch = check && field !== 'unchanged';
        expect(events.at(-1)).toMatchObject(mismatch ? refusal : output([response]));
        expect(received).toEqual(mismatch ? [] : [response]);
      }
    },
  );
}

function streams(events: ExecutorEvent[]): unknown {
  return events
    .filter((event): event is Extract<ExecutorEvent, { type: 'stream' }> => event.type === 'stream')
    .map(({ data, mode, path }) => ({
      mode,
      path,
      data:
        typeof data === 'object' && data !== null && '__interrupt__' in data
          ? {
              __interrupt__: (data.__interrupt__ as { value: unknown }[]).map(({ value }) => value),
            }
          : data,
    }));
}

test.each(modes)('C3: helper and raw stream and answer parity (%s)', async (mode) => {
  const startStreams: Array<ReturnType<typeof streams>> = [];
  for (const site of ['helper', 'raw'] as const) {
    const build: BuildNode = (ask) => (config) => [ask[site](question('same-value'), config)];
    const baseline = await fixture(mode, build);
    const baselineStart = await baseline.start();
    startStreams.push(streams(baselineStart));
    const baselineResult = await baseline.resume((await baseline.pending())!.interactionId);
    for (const kind of ['envelope', 'sidecar'] as const) {
      const graph = await fixture(mode, build, undefined, adapterCandidate(kind));
      expect(streams(await graph.start())).toEqual(streams(baselineStart));
      const result = await graph.resume((await graph.pending())!.interactionId);
      if (kind === 'envelope' && site === 'raw') {
        expect(result.at(-1)).toMatchObject(
          output([{ binding: canonicalJson(question('same-value')), answer }]),
        );
        expect(streams(result)).not.toEqual(streams(baselineResult));
      } else {
        expect(result.at(-1)).toMatchObject(output([answer]));
        expect(streams(result)).toEqual(streams(baselineResult));
      }
    }
  }
  expect(startStreams[0]).toEqual(startStreams[1]);
});

test('C10: changed props with the same author ID receive the old answer', async () => {
  const id = 'fixed';
  let choice = 'original';
  const received: Array<{ choice: string; response: Submission }> = [];
  const graph = await fixture('sync', ({ helper }) => (config) => {
    const request = question('same-question');
    const response = helper(
      {
        ...request,
        props: { ...request.props, choices: [choice], questionId: id },
      },
      config,
    );
    authoredAnswer(response, id);
    received.push({ choice, response });
    return [response];
  });
  await graph.start();
  const pending = (await graph.pending())!;
  expect(pending.props).toMatchObject({ choices: ['original'], questionId: id });
  choice = 'changed';
  const submission = echoed(id);
  expect((await graph.resume(pending.interactionId, submission)).at(-1)).toMatchObject(
    output([submission]),
  );
  expect(received).toEqual([{ choice: 'changed', response: submission }]);
});

test.each([
  { label: 'matching reject', submission: echoed('stable', 'reject'), accepted: true },
  { label: 'unexpected action', submission: echoed('stable', 'unexpected'), accepted: false },
  {
    label: 'missing ID',
    submission: { action: 'submit', payload: { choice: 'yes' } },
    accepted: false,
  },
  {
    label: 'non-string choice',
    submission: { action: 'submit', payload: { questionId: 'stable', choice: 1 } },
    accepted: false,
  },
])('C11: author validation of $label', async ({ submission, accepted }) => {
  const graph = await fixture('sync', ({ helper }) => (config) => {
    const request = question('stable');
    const response = helper(
      { ...request, props: { ...request.props, questionId: 'stable' } },
      config,
    );
    authoredAnswer(response, 'stable');
    return [response.action];
  });
  await graph.start();
  const pending = (await graph.pending())!;
  expect((await graph.resume(pending.interactionId, submission)).at(-1)).toMatchObject(
    accepted ? output(['reject']) : refusal,
  );
});

for (const ordinal of [0, 1]) {
  test.each(['helper', 'raw'] as const)(
    'C4: shift %s away from ordinal ' + ordinal,
    async (firstSite) => {
      const nextSite = firstSite === 'helper' ? 'raw' : 'helper';
      for (const kind of ['baseline', 'envelope', 'sidecar', 'author'] as const) {
        let shifted = false;
        const received: unknown[] = [];
        const graph = await fixture(
          'sync',
          (ask) => (config) => {
            if (ordinal === 1) ask.helper(question('prefix'), config);
            const site = shifted ? nextSite : firstSite;
            const id = shifted ? 'changed' : 'published';
            const value = ask[site](question(id), config);
            if (kind === 'author' && site === 'helper') authoredAnswer(value, id);
            received.push({ site, value });
            return [value];
          },
          undefined,
          kind === 'envelope' || kind === 'sidecar' ? adapterCandidate(kind) : undefined,
        );
        await graph.start();
        if (ordinal === 1) await graph.resume((await graph.pending())!.interactionId);
        const pending = (await graph.pending())!;
        expect(pending.props).toMatchObject({ id: 'published' });
        shifted = true;
        const submitted = kind === 'author' ? echoed('published') : answer;
        const result = await graph.resume(pending.interactionId, submitted);
        if (nextSite === 'helper' && kind !== 'baseline') {
          expect(result.at(-1)).toMatchObject(refusal);
          expect(received).toEqual([]);
        } else {
          const expected =
            kind === 'envelope'
              ? { binding: canonicalJson(question('published')), answer }
              : submitted;
          expect(result.at(-1)).toMatchObject(output([expected]));
          expect(received).toEqual([{ site: nextSite, value: expected }]);
        }
      }
    },
  );
}

test.each([1, 2])(
  'C5: reject is ignored when replay skips the last of %i questions',
  async (count) => {
    for (const kind of mechanisms) {
      let skip = false;
      const graph = await fixture(
        'sync',
        ({ helper }) =>
          (config) => {
            const values = count === 2 ? [helper(question('prefix'), config)] : [];
            if (!skip) {
              const response = helper(question('rejected'), config);
              if (kind === 'author') authoredAnswer(response, 'rejected');
              values.push(response);
            }
            return values;
          },
        undefined,
        kind === 'author' ? undefined : adapterCandidate(kind),
      );
      await graph.start();
      if (count === 2) await graph.resume((await graph.pending())!.interactionId);
      const pending = (await graph.pending())!;
      expect(pending.props).toMatchObject({ id: 'rejected' });
      skip = true;
      expect(
        (await graph.resume(pending.interactionId, echoed('rejected', 'reject'))).at(-1),
      ).toMatchObject(output(count === 2 ? [answer] : []));
    }
  },
);

test.each([
  ...mechanisms.map((kind) => ({ kind, handleToolErrors: true })),
  { kind: 'author', handleToolErrors: false } as const,
])(
  'C6: $kind refusal under ToolNode with handleToolErrors=$handleToolErrors',
  async ({ kind, handleToolErrors }) => {
    let id = 'before';
    const graph = await fixture(
      'sync',
      ({ helper }) =>
        async (config) => {
          const askingTool = tool(
            (_, toolConfig) => {
              const response = helper(question(id), toolConfig!);
              if (kind === 'author') authoredAnswer(response, id);
              return 'answered';
            },
            { name: 'ask', description: 'Ask a scripted question.', schema: z.object({}) },
          );
          const node = handleToolErrors
            ? new ToolNode([askingTool])
            : new ToolNode([askingTool], { handleToolErrors });
          const result = await node.invoke(
            {
              messages: [
                new AIMessage({ content: '', tool_calls: [{ id: 'call', name: 'ask', args: {} }] }),
              ],
            },
            config,
          );
          expect(result.messages[0]).toBeInstanceOf(ToolMessage);
          expect(result.messages[0]?.status).toBe('error');
          return ['caught'];
        },
      undefined,
      kind === 'author' ? undefined : adapterCandidate(kind),
    );
    await graph.start();
    const pending = (await graph.pending())!;
    id = 'after';
    const events = await graph.resume(
      pending.interactionId,
      kind === 'author' ? echoed('before') : answer,
    );
    expect(events.at(-1)).toMatchObject(
      kind === 'author' && handleToolErrors ? output(['caught']) : refusal,
    );
    if (handleToolErrors) expect(await graph.pending()).toBeUndefined();
  },
);

test.each(modes)('D12: a non-asking fallback can swallow a pause (%s)', async (mode) => {
  for (const withFallback of [false, true]) {
    const graph = await fixture(mode, ({ helper }) => {
      const ask = RunnableLambda.from<unknown, unknown[], LangGraphRunnableConfig>((_, config) => [
        helper(question('only'), config),
      ]);
      const runner = withFallback
        ? ask.withFallbacks({ fallbacks: [RunnableLambda.from(() => ['fallback'])] })
        : ask;
      return (config) => runner.invoke({}, config);
    });
    const events = await graph.start();
    if (withFallback) {
      expect(events.filter((event) => event.type === 'interaction')).toEqual([]);
      expect(events.at(-1)).toMatchObject(output(['fallback']));
      expect(await graph.pending()).toBeUndefined();
    } else {
      const pending = (await graph.pending())!;
      expect(pending.props).toMatchObject({ id: 'only' });
      expect((await graph.resume(pending.interactionId)).at(-1)).toMatchObject(output([answer]));
    }
  }
});

test.each(modes)('C7: ordinal-zero ID-less request, unchanged and changed (%s)', async (mode) => {
  for (const kind of ['baseline', ...mechanisms] as const) {
    for (const changed of [false, true]) {
      let id = 'before';
      const observed: Submission[] = [];
      const graph = await fixture(
        mode,
        ({ helper }) =>
          async (config) => {
            const configurable = { ...config.configurable };
            delete configurable['checkpoint_ns'];
            const value = question(id);
            const request =
              kind === 'author' ? { ...value, props: { ...value.props, questionId: id } } : value;
            const response = await RunnableLambda.from((_, inner) =>
              helper(request, inner as LangGraphRunnableConfig),
            ).invoke({}, { ...config, configurable });
            if (kind === 'author') authoredAnswer(response, id);
            observed.push(response);
            return [response];
          },
        undefined,
        kind === 'envelope' || kind === 'sidecar' ? adapterCandidate(kind) : undefined,
      );
      await graph.start();
      const pending = (await graph.pending())!;
      expect(pending.interactionId).toMatch(/^idless:.+:0$/);
      if (changed) id = 'after';
      const submission = kind === 'author' ? echoed('before') : answer;
      const result = await graph.resume(pending.interactionId, submission);
      const refused = changed && kind !== 'baseline';
      expect(result.at(-1)).toMatchObject(refused ? refusal : output([submission]));
      expect(observed).toEqual(refused ? [] : [submission]);
    }
  }
});

test('C8: a raw ID-less NodeInterrupt publishes but has no answer return site', async () => {
  for (const kind of ['baseline', 'envelope', 'sidecar'] as const) {
    const graph = await fixture(
      'sync',
      () => () => {
        throw new NodeInterrupt(question('raw'));
      },
      undefined,
      kind === 'baseline' ? undefined : adapterCandidate(kind),
    );
    await graph.start();
    const pending = (await graph.pending())!;
    expect(pending.interactionId).toMatch(/^idless:.+:0$/);
    expect((await graph.resume(pending.interactionId)).at(-1)).toMatchObject(refusal);
  }
});

test.each(['helper', 'raw'] as const)(
  'C9: swap two actual call sites, initially %s first',
  async (initial) => {
    for (const kind of ['baseline', ...mechanisms] as const) {
      let swapped = false;
      const delivered: Array<{ site: 'helper' | 'raw'; answer: Submission }> = [];
      const graph = await fixture(
        'sync',
        (ask) => (config) => {
          const helper = () => {
            const request = question('helper');
            const value = ask.helper(
              { ...request, props: { ...request.props, questionId: 'helper' } },
              config,
            );
            if (kind === 'author') authoredAnswer(value, 'helper');
            delivered.push({ site: 'helper', answer: value });
            return value;
          };
          const raw = () => {
            const value = ask.raw(question('raw'), config);
            delivered.push({ site: 'raw', answer: value });
            return value;
          };
          return (initial === 'helper') !== swapped ? [helper(), raw()] : [raw(), helper()];
        },
        undefined,
        kind === 'envelope' || kind === 'sidecar' ? adapterCandidate(kind) : undefined,
      );
      await graph.start();
      const pending = (await graph.pending())!;
      const submission = kind === 'author' ? echoed(initial) : answer;
      swapped = true;
      const events = await graph.resume(pending.interactionId, submission);
      if (initial === 'raw' && kind !== 'baseline') {
        expect(events.at(-1)).toMatchObject(refusal);
        expect(delivered).toEqual([]);
      } else {
        const site = initial === 'raw' ? 'helper' : 'raw';
        const request = question('helper');
        const expected =
          kind === 'envelope'
            ? {
                binding: canonicalJson({
                  ...request,
                  props: { ...request.props, questionId: 'helper' },
                }),
                answer,
              }
            : submission;
        expect(delivered).toEqual([{ site, answer: expected }]);
        expect(events.at(-1)).toMatchObject({
          type: 'interaction',
          interaction: { interactionId: `${pending.interactionId}:1`, props: { id: initial } },
        });
      }
    }
  },
);
