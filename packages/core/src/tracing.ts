// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import {
  type Attributes,
  type Context,
  type Span,
  type SpanContext,
  SpanKind,
  SpanStatusCode,
  type Tracer,
  trace,
} from '@opentelemetry/api';
import type { CapabilityContext, CapabilityKind } from './capabilities.js';
import type { ErrorCode, ErrorInfo } from './errors.js';
import type { RunStatus } from './lifecycle.js';
import {
  type BudgetLimits,
  type DataLabel,
  type DestinationAllowlist,
  type DestinationClass,
  inBrowserOnly,
  labelsAllow,
} from './policy.js';
import type { RunTrace, TraceHandle, TraceResult } from './trace.js';

// open-telemetry/semantic-conventions-genai@51a0f580f8a6ad804ca4de5e033683c6fbbe5906
// schema_url https://opentelemetry.io/schemas/gen-ai-dev/1.42.0-dev; core semconv v1.44.0.
const ALLOWED = new Set([
  'gen_ai.operation.name',
  'gen_ai.tool.name',
  'galaxie.capability.kind',
  'galaxie.destination.class',
  'galaxie.model.provider',
  'galaxie.output_safety',
  'galaxie.run.labels',
  'galaxie.budget.name',
  'galaxie.render.status',
  'galaxie.render.error.code',
  'gen_ai.agent.name',
  'galaxie.app.id',
  'galaxie.agent.version',
  'galaxie.instance.id',
  'galaxie.session.id',
  'galaxie.run.id',
  'galaxie.run.segment',
  'galaxie.executor.id',
  'galaxie.executor.version',
  'galaxie.run.status',
  'error.type',
  'galaxie.error.code',
  'galaxie.node.name',
  'galaxie.node.step',
  'galaxie.step.status',
  'gen_ai.provider.name',
  'gen_ai.request.model',
  'gen_ai.response.model',
  'gen_ai.usage.input_tokens',
  'gen_ai.usage.output_tokens',
]);
const NOOP_HANDLE: TraceHandle = { end: () => {} };
const MAX_TRACE_TEXT_BYTES = 16 * 1024;

/** Count a lower bound for a JSON projection before allocating its encoded form. */
function remainingTextBytes(value: unknown, remaining: number): number {
  if (typeof value === 'string') return remaining - value.length - 2;
  if (typeof value !== 'object' || value === null) return remaining - 1;
  remaining -= 2;
  if (Array.isArray(value)) {
    // Even holes and nonserializable entries need a value in a JSON array.
    if (value.length > remaining) return -1;
    remaining -= Math.max(0, value.length - 1);
    for (const item of value) {
      remaining = remainingTextBytes(item, remaining);
      if (remaining < 0) break;
    }
    return remaining;
  }
  let separator = 0;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    remaining -= separator + key.length + 3;
    if (remaining < 0) break;
    remaining = remainingTextBytes(Reflect.get(value, key), remaining);
    if (remaining < 0) break;
    separator = 1;
  }
  return remaining;
}

function safeName(value: string): string {
  return value.length >= 1 && value.length <= 128 && !/\p{Cc}/u.test(value) ? value : '_OTHER';
}

function attributes(values: Readonly<Record<string, unknown>>): Attributes {
  const filtered: Attributes = {};
  for (const [key, value] of Object.entries(values)) {
    if (!ALLOWED.has(key)) continue;
    if (typeof value === 'string') filtered[key] = safeName(value);
    else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))
      filtered[key] = value;
    else if (
      Array.isArray(value) &&
      value.every(
        (item) =>
          typeof item === typeof value[0] &&
          (typeof item === 'string' ||
            typeof item === 'boolean' ||
            (typeof item === 'number' && Number.isFinite(item))),
      )
    ) {
      filtered[key] = value.map((item) => (typeof item === 'string' ? safeName(item) : item));
    }
  }
  return filtered;
}

function errorType(value: string | undefined): string {
  return value !== undefined && /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(value) ? value : '_OTHER';
}

const capabilityContexts = new WeakMap<CapabilityContext, () => SpanContext | undefined>();

export function bindTraceContext(
  context: CapabilityContext,
  spanContext: () => SpanContext | undefined,
): void {
  const current = spanContext();
  if (current !== undefined && trace.isSpanContextValid(current))
    capabilityContexts.set(context, spanContext);
}

/** Add only W3C trace context for a live, broker-created host-server invocation.
 * Unregistered, ended or invalid contexts leave headers unchanged. Never injects baggage. */
export function injectTraceContext(context: CapabilityContext, headers: Headers): void {
  const current = capabilityContexts.get(context)?.();
  if (current === undefined || !trace.isSpanContextValid(current)) return;
  headers.set(
    'traceparent',
    `00-${current.traceId}-${current.spanId}-${current.traceFlags.toString(16).padStart(2, '0')}`,
  );
  const state = current.traceState?.serialize();
  if (state !== undefined && state !== '') headers.set('tracestate', state);
}

export interface RunMetadata {
  readonly appId: string;
  readonly agentId: string;
  readonly agentVersion: string;
  readonly instanceId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly segment?: number;
  readonly executorId: string;
  readonly executorVersion: string;
}

export type CapabilityResult =
  | { readonly status: 'ok' | 'cancelled' }
  | { readonly status: 'error'; readonly code: ErrorCode };
export interface CapabilitySpan {
  spanContext(): SpanContext | undefined;
  arguments(value: unknown): void;
  end(result: CapabilityResult): void;
}

export interface RunInstrumentation {
  readonly recorder: RunTrace;
  startCapability(
    meta: {
      readonly name?: string;
      readonly kind?: CapabilityKind;
      readonly destination?: DestinationClass;
    },
    parent?: TraceHandle,
  ): CapabilitySpan;
  setLabels(labels: readonly DataLabel[]): void;
  recordBudget(name: keyof BudgetLimits): void;
  recordRender(status: 'rendered' | 'failed', code?: ErrorCode): void;
  recordOutput(value: unknown): void;
  finish(status: RunStatus, error?: ErrorInfo): void;
}

interface StepRecord {
  readonly kind: 'node' | 'model' | 'capability';
  readonly span: Span;
  readonly context: Context;
  readonly depth: number;
  readonly boundedText?: true;
  ended: boolean;
}

export function startRunTrace(
  tracer: Tracer,
  parent: Context,
  metadata: RunMetadata,
  options?: {
    readonly developmentTraceText?: {
      readonly destination: DestinationClass;
      readonly root?: {
        readonly input?: unknown;
        readonly unlabelledString: (input: string) => boolean;
        readonly payloadBytes: number;
      };
    };
    readonly policy: Readonly<Record<DataLabel, DestinationAllowlist>>;
    readonly labels: (root: boolean) => Iterable<DataLabel>;
  },
): RunInstrumentation {
  const root = tracer.startSpan(
    `invoke_agent ${safeName(metadata.agentId)}`,
    {
      kind: SpanKind.INTERNAL,
      attributes: attributes({
        'gen_ai.operation.name': 'invoke_agent',
        'gen_ai.agent.name': metadata.agentId,
        'galaxie.app.id': metadata.appId,
        'galaxie.agent.version': metadata.agentVersion,
        'galaxie.instance.id': metadata.instanceId,
        'galaxie.session.id': metadata.sessionId,
        'galaxie.run.id': metadata.runId,
        'galaxie.run.segment': metadata.segment ?? 0,
        'galaxie.executor.id': metadata.executorId,
        'galaxie.executor.version': metadata.executorVersion,
      }),
    },
    parent,
  );
  const rootContext = trace.setSpan(parent, root);
  const steps = new Map<object, StepRecord>();
  const labels: { value: readonly DataLabel[] } = { value: [] };
  let closed = false;
  const { developmentTraceText, labels: liveLabels, policy } = options ?? {};
  const { destination, root: rootText } = developmentTraceText ?? {};
  const textLimit = Math.min(MAX_TRACE_TEXT_BYTES, rootText?.payloadBytes ?? MAX_TRACE_TEXT_BYTES);
  // UTF-16 code units are a lower bound on the size after JSON escaping and UTF-8 encoding.
  const candidate = (value: unknown): string | undefined =>
    rootText !== undefined &&
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= textLimit
      ? value
      : undefined;
  let input = candidate(rootText?.input);
  const privateInput = input !== undefined && rootText?.unlabelledString(input) === true;
  let output: string | undefined;
  const text = (
    span: Span,
    key: 'gen_ai.input.messages' | 'gen_ai.output.messages' | 'gen_ai.tool.call.arguments',
    value: unknown,
    bound?: 'model' | 'root',
    privateUser = false,
  ): void => {
    if (
      (closed && bound !== 'root') ||
      destination === undefined ||
      liveLabels === undefined ||
      policy === undefined
    )
      return;
    const currentLabels = [...liveLabels(bound === 'root')];
    if (privateUser) currentLabels.push('private-user');
    if (inBrowserOnly(policy, currentLabels) || !labelsAllow(policy, currentLabels, destination))
      return;
    try {
      if (bound === 'model' && remainingTextBytes(value, textLimit) < 0) return;
      const encoded = JSON.stringify(value);
      if (
        encoded !== undefined &&
        (bound === undefined || new TextEncoder().encode(encoded).byteLength <= textLimit)
      )
        span.setAttribute(key, encoded);
    } catch {}
  };
  const recordRootMessage = (
    role: 'user' | 'assistant',
    content: string | undefined,
    privateUser: boolean,
  ): void => {
    if (content === undefined) return;
    text(
      root,
      role === 'user' ? 'gen_ai.input.messages' : 'gen_ai.output.messages',
      [{ role, parts: [{ type: 'text', content }] }],
      'root',
      privateUser,
    );
  };
  const end = (record: StepRecord, result: TraceResult | CapabilityResult): void => {
    if (record.ended) return;
    record.ended = true;
    if (record.kind === 'model' && result.status === 'ok' && 'output' in result)
      text(
        record.span,
        'gen_ai.output.messages',
        result.output,
        record.boundedText ? 'model' : undefined,
      );
    record.span.setAttributes(
      attributes({
        'galaxie.step.status': result.status,
        ...(record.kind === 'model' && 'outputSafetyOutcome' in result
          ? { 'galaxie.output_safety': result.outputSafetyOutcome }
          : {}),
        ...(record.kind === 'model' && 'route' in result && result.route !== undefined
          ? {
              'galaxie.destination.class': result.route.destination,
              'galaxie.model.provider': result.route.providerId,
            }
          : {}),
        ...(result.status === 'error'
          ? record.kind === 'capability'
            ? {
                'error.type': 'GalaxieError',
                'galaxie.error.code': 'code' in result ? result.code : 'cancelled',
              }
            : { 'error.type': errorType('errorType' in result ? result.errorType : undefined) }
          : {}),
        ...(result.status === 'ok' && record.kind === 'model'
          ? {
              'gen_ai.response.model': 'responseModel' in result ? result.responseModel : undefined,
              'gen_ai.usage.input_tokens':
                'usage' in result ? result.usage?.inputTokens : undefined,
              'gen_ai.usage.output_tokens':
                'usage' in result ? result.usage?.outputTokens : undefined,
            }
          : {}),
      }),
    );
    if (result.status === 'error') record.span.setStatus({ code: SpanStatusCode.ERROR });
    record.span.end();
  };
  return {
    recorder: {
      recordsText: developmentTraceText !== undefined,
      start(step, parentHandle): TraceHandle {
        if (closed) return NOOP_HANDLE;
        const ancestor = parentHandle === undefined ? undefined : steps.get(parentHandle);
        const name =
          step.kind === 'node'
            ? `galaxie.node ${safeName(step.name)}`
            : step.model === undefined
              ? 'chat'
              : `chat ${safeName(step.model)}`;
        const span = tracer.startSpan(
          name,
          {
            kind: step.kind === 'node' ? SpanKind.INTERNAL : SpanKind.CLIENT,
            attributes: attributes(
              step.kind === 'node'
                ? {
                    'galaxie.node.name': step.name,
                    'galaxie.node.step': step.step,
                  }
                : {
                    'gen_ai.operation.name': 'chat',
                    'gen_ai.provider.name': step.provider ?? '_OTHER',
                    'gen_ai.request.model': step.model,
                    'galaxie.destination.class': step.route?.destination,
                    'galaxie.model.provider': step.route?.providerId,
                  },
            ),
          },
          ancestor?.context ?? rootContext,
        );
        const boundedText = step.kind === 'model' ? step.boundedText : undefined;
        if (step.kind === 'model')
          text(span, 'gen_ai.input.messages', step.input, boundedText ? 'model' : undefined);
        const record: StepRecord = {
          kind: step.kind,
          span,
          context: trace.setSpan(ancestor?.context ?? rootContext, span),
          depth: (ancestor?.depth ?? 0) + 1,
          ...(boundedText === undefined ? {} : { boundedText }),
          ended: false,
        };
        const handle: TraceHandle = {
          end(result): void {
            if (!closed) end(record, result);
          },
        };
        steps.set(handle, record);
        return handle;
      },
    },
    startCapability(meta, parentHandle): CapabilitySpan {
      if (closed) return { spanContext: () => undefined, arguments: () => {}, end: () => {} };
      const ancestor = parentHandle === undefined ? undefined : steps.get(parentHandle);
      const span = tracer.startSpan(
        meta.name === undefined ? 'execute_tool' : `execute_tool ${safeName(meta.name)}`,
        {
          kind: SpanKind.INTERNAL,
          attributes: attributes({
            'gen_ai.operation.name': 'execute_tool',
            'gen_ai.tool.name': meta.name,
            'galaxie.capability.kind': meta.kind,
            'galaxie.destination.class': meta.destination,
          }),
        },
        ancestor?.context ?? rootContext,
      );
      const record: StepRecord = {
        kind: 'capability',
        span,
        context: trace.setSpan(ancestor?.context ?? rootContext, span),
        depth: (ancestor?.depth ?? 0) + 1,
        ended: false,
      };
      const handle: CapabilitySpan = {
        spanContext: () => (closed || record.ended ? undefined : span.spanContext()),
        arguments(value): void {
          if (!record.ended) text(span, 'gen_ai.tool.call.arguments', value);
        },
        end(result): void {
          if (!closed) end(record, result);
        },
      };
      steps.set(handle, record);
      return handle;
    },
    setLabels(value): void {
      if (!closed) labels.value = [...value].sort();
    },
    recordBudget(name): void {
      if (!closed) root.setAttributes(attributes({ 'galaxie.budget.name': name }));
    },
    recordRender(status, code): void {
      // A page renders a pause only after the segment's run span has closed, so each outcome is its
      // own short child span of that run span (a child may start after its parent ended).
      tracer
        .startSpan(
          'galaxie.render',
          {
            kind: SpanKind.INTERNAL,
            attributes: attributes({
              'galaxie.render.status': status,
              ...(status === 'failed' && code !== undefined
                ? { 'galaxie.render.error.code': code }
                : {}),
            }),
          },
          rootContext,
        )
        .end();
    },
    recordOutput(value): void {
      if (!closed) output = candidate(value);
    },
    finish(status, error): void {
      if (closed) return;
      closed = true;
      const result =
        status === 'cancelled'
          ? { status: 'cancelled' as const }
          : status === 'failed'
            ? { status: 'error' as const, errorType: errorType(error?.type) }
            : { status: 'ok' as const };
      for (const record of [...steps.values()]
        .filter((record) => !record.ended)
        .sort((a, b) => b.depth - a.depth))
        end(record, record.kind === 'capability' ? { status: 'cancelled' } : result);
      root.setAttributes(
        attributes({
          'galaxie.run.status': status,
          'galaxie.run.labels': labels.value,
          ...(status === 'failed'
            ? { 'error.type': errorType(error?.type), 'galaxie.error.code': error?.code }
            : {}),
        }),
      );
      if (status === 'failed') root.setStatus({ code: SpanStatusCode.ERROR });
      if (status === 'succeeded' || status === 'waiting_input') {
        // Root text is a development aid: a failure here must never keep the root open.
        try {
          recordRootMessage('user', input, privateInput);
          if (status === 'succeeded') recordRootMessage('assistant', output, true);
        } catch {
          // The attributes stay absent.
        }
      }
      input = undefined;
      output = undefined;
      root.end();
      steps.clear();
    },
  };
}
