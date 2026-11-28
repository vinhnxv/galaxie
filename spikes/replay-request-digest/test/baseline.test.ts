// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from 'vitest';
import { answer, fixture, modes, question } from '../src/fixture.js';

test.each(modes)(
  'B1: the shipped adapter delivers an answer to a changed first question (%s)',
  async (mode) => {
    let current = 'published';
    const received: unknown[] = [];
    const graph = await fixture(mode, ({ helper }) => (config) => {
      const value = helper(question(current), config);
      received.push({ current, value });
      return [value];
    });
    await graph.start();
    const pending = (await graph.pending())!;
    expect(pending.props).toMatchObject({ id: 'published' });
    current = 'changed';
    const events = await graph.resume(pending.interactionId);
    expect(events.at(-1)).toMatchObject({ type: 'output', output: { answers: [answer] } });
    expect(received).toEqual([{ current: 'changed', value: answer }]);
  },
);

test.each(modes)(
  'B2: answering a second question replays the first answer into a changed request (%s)',
  async (mode) => {
    let first = 'published-first';
    const received: unknown[] = [];
    const graph = await fixture(mode, ({ helper }) => (config) => {
      const value = helper(question(first), config);
      received.push({ first, value });
      return [value, helper(question('second'), config)];
    });
    await graph.start();
    await graph.resume((await graph.pending())!.interactionId);
    const next = (await graph.pending())!;
    expect(next.props).toMatchObject({ id: 'second' });
    first = 'changed-first';
    const second = { action: 'submit', payload: 'second-answer' };
    const events = await graph.resume(next.interactionId, second);
    expect(events.at(-1)).toMatchObject({ type: 'output', output: { answers: [answer, second] } });
    expect(received).toEqual([
      { first: 'published-first', value: answer },
      { first: 'changed-first', value: answer },
    ]);
  },
);
