// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import type { ModelCall, RunTrace, TraceResult } from '@galaxie-ai/core';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage } from '@langchain/core/messages';
import { expect, test, vi } from 'vitest';
import { startModelTrace } from '../src/model-trace.js';

const route = { providerId: 'host-provider', destination: 'user-device' } as const;
const lease: ModelCall = {
  ...route,
  maxTokens: 100,
  credential: 'HOST_ONLY_CREDENTIAL',
  outputSafetyOutcome: 'allowed',
  checkOutput: async () => {},
  end: () => {},
  fail: () => {},
};

function recorder(recordsText: boolean) {
  const end = vi.fn<(result: TraceResult) => void>();
  const start = vi.fn<RunTrace['start']>(() => ({ end }));
  return { trace: { recordsText, start }, start, end };
}

test('projects validated text in order and records the route and selected provider metadata', () => {
  const { trace, start, end } = recorder(true);
  const getLsParams = vi.fn(() => ({ ls_provider: 'observed', ls_model_name: 'requested' }));
  const provider = { getLsParams } as unknown as BaseChatModel;
  const options = { stop: ['stop'] };
  const assistant = {
    role: 'assistant',
    content: 'assistant',
    toolCalls: [{ args: 'INPUT_ARGS' }],
  };
  const span = startModelTrace(
    trace,
    lease,
    provider,
    options,
    [
      { role: 'system', content: 'instructions' },
      { role: 'user', content: 'framework rendered tool result' },
      { role: 'tool', content: 'TOOL_ROLE' },
      assistant,
      { role: 'assistant', content: '' },
    ],
    true,
  );
  const reply = new AIMessage({
    content: 'reply',
    tool_calls: [{ id: 'call', name: 'search', args: { secret: 'OUTPUT_ARGS' } }],
    response_metadata: { model_name: 'response', secret: 'METADATA_ENVELOPE' },
  });
  const usage = { inputTokens: 7, outputTokens: 3 };
  span?.end({ reply, usage });
  expect(getLsParams).toHaveBeenCalledWith(options);
  expect(start).toHaveBeenCalledExactlyOnceWith({
    kind: 'model',
    boundedText: true,
    route,
    provider: 'observed',
    model: 'requested',
    input: [
      { role: 'system', parts: [{ type: 'text', content: 'instructions' }] },
      { role: 'user', parts: [{ type: 'text', content: 'framework rendered tool result' }] },
      { role: 'assistant', parts: [{ type: 'text', content: 'assistant' }] },
    ],
  });
  expect(end).toHaveBeenCalledExactlyOnceWith({
    status: 'ok',
    usage,
    route,
    responseModel: 'response',
    outputSafetyOutcome: 'allowed',
    output: [{ role: 'assistant', parts: [{ type: 'text', content: 'reply' }] }],
  });
});

test.each([
  undefined,
  () => {
    throw new Error('provider detail');
  },
  () => ({ ls_provider: 8, ls_model_name: false }),
])(
  'records a blocked failure with the route when provider metadata is unavailable',
  (getLsParams) => {
    const { trace, start, end } = recorder(true);
    const provider = { getLsParams } as unknown as BaseChatModel;
    startModelTrace(
      trace,
      { ...lease, outputSafetyOutcome: 'blocked' },
      provider,
      {},
      [{ role: 'tool', content: 'TOOL_ROLE' }],
      true,
    )?.end();
    expect(start).toHaveBeenCalledExactlyOnceWith({ kind: 'model', boundedText: true, route });
    expect(end).toHaveBeenCalledExactlyOnceWith({
      status: 'error',
      errorType: 'GalaxieError',
      route,
      outputSafetyOutcome: 'blocked',
    });
  },
);

test.each([
  [false, true],
  [true, false],
] as const)(
  'does not read message text with opt-in = %s and run eligibility = %s',
  (recordsText, allowText) => {
    const provider = {} as BaseChatModel;
    const content = vi.fn(() => 'private');
    const message = {
      role: 'user',
      get content() {
        return content();
      },
    };
    const { trace, start, end } = recorder(recordsText);
    startModelTrace(trace, lease, provider, {}, [message], allowText)?.end({
      reply: new AIMessage('reply'),
      usage: undefined,
    });
    expect(start).toHaveBeenCalledExactlyOnceWith({ kind: 'model', boundedText: true, route });
    expect(end).toHaveBeenCalledExactlyOnceWith({
      status: 'ok',
      route,
      outputSafetyOutcome: 'allowed',
    });
    expect(content).not.toHaveBeenCalled();
  },
);

test.each([
  ['fallback', { model_name: false, model: 'named-response' }, 'named-response'],
  ['invalid names', { model_name: 3, model: true }, undefined],
  [
    'throwing getter',
    {
      get model_name(): never {
        throw new Error('response detail');
      },
    },
    undefined,
  ],
] as const)('settles a successful span with %s response metadata', (_kind, metadata, name) => {
  const { trace, end } = recorder(false);
  const span = startModelTrace(trace, lease, {} as BaseChatModel, {}, [], true);
  span?.end({ reply: { content: 'reply', response_metadata: metadata }, usage: undefined });
  expect(end).toHaveBeenCalledExactlyOnceWith({
    status: 'ok',
    route,
    outputSafetyOutcome: 'allowed',
    ...(name === undefined ? {} : { responseModel: name }),
  });
});
