// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import {
  GalaxieError,
  parseInteractionRequest,
  parseSurfaceRecord,
  type Submission,
  toErrorInfo,
} from '@galaxie-ai/core';
import { Command } from '@langchain/langgraph/web';
import type { Ask, Candidate } from './fixture.js';

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.entries(item).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    );
  });
}

function unsupported(): GalaxieError {
  return new GalaxieError('unsupported', toErrorInfo('unsupported').message);
}

interface Envelope {
  binding: string;
  answer: Submission;
}

function isEnvelope(value: unknown): value is Envelope {
  return (
    typeof value === 'object' &&
    value !== null &&
    'binding' in value &&
    typeof value.binding === 'string' &&
    'answer' in value
  );
}

export function adapterCandidate(kind: 'envelope' | 'sidecar', check = true): Candidate {
  const history = new Map<string, string[]>();
  let active: { bindings: string[]; ordinal: number; refused: boolean } | undefined;
  const wrap =
    (ask: Ask, parse: (value: unknown) => unknown): Ask =>
    (value, config) => {
      const resumed = ask(value, config);
      const run = active;
      const expected =
        kind === 'envelope'
          ? isEnvelope(resumed)
            ? resumed.binding
            : undefined
          : run?.bindings[run.ordinal++];
      if (check && expected !== undefined && expected !== canonicalJson(parse(value))) {
        if (run !== undefined) run.refused = true;
        throw unsupported();
      }
      return isEnvelope(resumed) ? resumed.answer : resumed;
    };
  return {
    wrap: ({ helper, surface, raw }) => ({
      helper: wrap(helper, parseInteractionRequest),
      surface: wrap(surface, parseSurfaceRecord),
      raw,
    }),
    instrument(graph) {
      const transform = graph.transform.bind(graph);
      graph.transform = async function* (source, config) {
        const { value: input } = await source.next();
        const run = { bindings: [] as string[], ordinal: 0, refused: false };
        let command = input;
        if (input instanceof Command || input === null) {
          const state = await graph.getState(config);
          const task = state.tasks.find(({ interrupts }) => interrupts.length === 1);
          const pause = task?.interrupts[0];
          if (task !== undefined && pause !== undefined) {
            if (kind === 'sidecar') {
              run.bindings = history.get(task.id) ?? [];
              if (input instanceof Command) run.bindings.push(canonicalJson(pause.value));
              history.set(task.id, run.bindings);
            } else if (input instanceof Command) {
              const resume = input.resume as Record<string, Submission> | Submission;
              const binding = canonicalJson(pause.value);
              const replacement =
                pause.id === undefined
                  ? { binding, answer: resume as Submission }
                  : {
                      [pause.id]: {
                        binding,
                        answer: (resume as Record<string, Submission>)[pause.id],
                      },
                    };
              command = new Command({ resume: replacement });
            }
          }
        }
        async function* forwarded(): AsyncGenerator<unknown> {
          yield command;
        }
        active = run;
        try {
          yield* transform(forwarded(), config);
          if (run.refused) throw unsupported();
        } finally {
          active = undefined;
        }
      };
      return graph;
    },
  };
}

/** The author chooses the identity and validates the echoed value before branching. */
export function authoredAnswer(submission: Submission, expectedId: string, check = true): string {
  const payload = submission.payload;
  if (
    (submission.action !== 'submit' && submission.action !== 'reject') ||
    typeof payload !== 'object' ||
    payload === null ||
    !('choice' in payload) ||
    typeof payload.choice !== 'string' ||
    !('questionId' in payload) ||
    (check && payload.questionId !== expectedId)
  ) {
    throw unsupported();
  }
  return payload.choice;
}
