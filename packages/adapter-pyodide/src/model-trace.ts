// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import type { ModelCall, ModelUsage, RunTrace, SelectedModelRoute } from '@galaxie-ai/core';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { BaseMessage } from '@langchain/core/messages';

interface MessageText {
  readonly role: string;
  readonly content: string;
}

export interface ModelTraceReply {
  readonly reply: Pick<BaseMessage, 'content' | 'response_metadata'>;
  readonly usage: ModelUsage | undefined;
}

export interface BrokeredModelTrace {
  end(result?: ModelTraceReply): void;
}

function project(messages: readonly MessageText[]) {
  const text = messages.flatMap(({ role, content }) =>
    content && (role === 'system' || role === 'user' || role === 'assistant')
      ? [{ role, parts: [{ type: 'text', content }] }]
      : [],
  );
  return text.length === 0 ? undefined : text;
}

function modelParams(
  provider: BaseChatModel,
  options: BaseChatModel['ParsedCallOptions'],
): { provider?: unknown; model?: unknown } {
  try {
    const params = provider.getLsParams?.({ ...options });
    return { provider: params?.ls_provider, model: params?.ls_model_name };
  } catch {
    return {};
  }
}

function responseModel(reply: ModelTraceReply['reply']): string | undefined {
  try {
    const metadata = reply.response_metadata;
    const name = metadata?.['model_name'];
    if (typeof name === 'string') return name;
    const model = metadata?.['model'];
    return typeof model === 'string' ? model : undefined;
  } catch {
    return undefined;
  }
}

/** Starts a root child at dispatch and offers only the broker's validated text and metadata. */
export function startModelTrace(
  trace: RunTrace,
  lease: ModelCall,
  provider: BaseChatModel,
  options: BaseChatModel['ParsedCallOptions'],
  messages: readonly MessageText[],
  withholdText?: () => boolean,
): BrokeredModelTrace | undefined {
  try {
    const route: SelectedModelRoute = {
      providerId: lease.providerId,
      destination: lease.destination,
    };
    const { provider: observedProvider, model } = modelParams(provider, options);
    const recordsText = trace.recordsText && !withholdText?.();
    const input = recordsText ? project(messages) : undefined;
    const span = trace.start({
      kind: 'model',
      boundedText: true,
      route,
      ...(input === undefined ? {} : { input }),
      ...(typeof observedProvider === 'string' ? { provider: observedProvider } : {}),
      ...(typeof model === 'string' ? { model } : {}),
    });
    return {
      end(result): void {
        try {
          const outcome = lease.outputSafetyOutcome;
          const attributes = {
            route,
            ...(outcome === undefined ? {} : { outputSafetyOutcome: outcome }),
          };
          if (result === undefined) {
            span.end({ status: 'error', errorType: 'GalaxieError', ...attributes });
            return;
          }
          const name = responseModel(result.reply);
          const content = recordsText && !withholdText?.() ? result.reply.content : undefined;
          const output =
            typeof content === 'string' ? project([{ role: 'assistant', content }]) : undefined;
          span.end({
            status: 'ok',
            ...attributes,
            ...(result.usage === undefined ? {} : { usage: result.usage }),
            ...(name === undefined ? {} : { responseModel: name }),
            ...(output === undefined ? {} : { output }),
          });
        } catch {
          // Instrumentation must not alter lease settlement or the bridge reply.
        }
      },
    };
  } catch {
    return undefined;
  }
}
