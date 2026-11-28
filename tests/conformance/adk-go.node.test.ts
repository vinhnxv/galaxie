// SPDX-FileCopyrightText: 2026 Nguyễn Xuân Vĩnh
// SPDX-License-Identifier: Apache-2.0

import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  comparable,
  type RunCaseOptions,
  runCase,
} from '../../examples/rag-browser/test/support/adk-go-ref/run.js';
import { createGoAdapter } from '../../packages/adapter-go/src/index.js';
import { assertSpanTree, createSpanRecorder } from '../../packages/core/test/span-tree.js';
import {
  buildReference,
  disposeReference,
  goAvailable,
  maxColdStartMs,
  maxWasmBytes,
  missingGo,
  type NodeHost,
  type Observed,
  type Reference,
  readGolden,
  readScripts,
  type Script,
  startNodeHost,
} from './support/adk-go.node.js';

const scripts = await readScripts();
const caseNames = Object.keys(scripts);
let reference: Reference | undefined;
let host: NodeHost | undefined;

beforeAll(async () => {
  if (!goAvailable) return;
  reference = await buildReference();
  host = await startNodeHost(reference);
}, 600000);
afterAll(async () => {
  await host?.close();
  await disposeReference();
});

test('the matrix lists every case and the adapter features', async () => {
  const matrix = JSON.parse(
    await readFile(new URL('./compatibility-matrix-adk-go.json', import.meta.url), 'utf8'),
  ) as { cases: string[]; differences: unknown[]; features: Record<string, boolean> };
  expect([...matrix.cases].sort()).toEqual([...caseNames].sort());
  expect(matrix.differences).toEqual([]);
  const adapter = createGoAdapter({
    createWorker: () => {
      throw new Error('The matrix check starts no Worker.');
    },
  });
  expect(matrix.features).toEqual(adapter.features);
});

function runOnNode(name: string, script: Script, options?: RunCaseOptions): Promise<Observed> {
  if (!host) throw new Error('The host did not start.');
  const nodeHost = host;
  return runCase(name, script, nodeHost.wasm, () => nodeHost.createWorker(), undefined, options);
}

test.skipIf(!goAvailable).each(caseNames)(
  goAvailable ? 'the Node Worker reproduces the native golden for %s' : missingGo,
  async (name) => {
    const script = scripts[name] as Script;
    const golden = await readGolden(name);
    const observed = await runOnNode(name, script);
    expect(comparable(observed)).toEqual(golden);
    // Page-side stream events are not on the wire, so the script lists the ones a case expects.
    expect(observed.streams).toEqual(script.streams ?? []);
  },
  120000,
);

function tracing() {
  const { exporter, provider: tracerProvider } = createSpanRecorder();
  return { tracerProvider, spans: () => exporter.getFinishedSpans() };
}

test.skipIf(!goAvailable)(
  'the Go capability-tool transcript keeps its golden and records two chats and one tool',
  async () => {
    const name = 'capability-tool';
    const { tracerProvider, spans } = tracing();
    const usage = [
      { input_tokens: 9, output_tokens: 2, total_tokens: 11 },
      { input_tokens: 24, output_tokens: 5, total_tokens: 29 },
    ];
    try {
      const observed = await runOnNode(name, scripts[name] as Script, { tracerProvider, usage });
      expect(comparable(observed)).toEqual(await readGolden(name));
      const tree = assertSpanTree(spans());
      expect(tree.children.map((child) => child.name.split(' ')[0])).toEqual([
        'chat',
        'chat',
        'execute_tool',
      ]);
      expect(tree.children.every((child) => child.children.length === 0)).toBe(true);
      const chats = spans().filter((span) => span.attributes['gen_ai.operation.name'] === 'chat');
      expect(
        chats.map((span) => ({
          input: span.attributes['gen_ai.usage.input_tokens'],
          output: span.attributes['gen_ai.usage.output_tokens'],
          status: span.attributes['galaxie.step.status'],
        })),
      ).toEqual([
        { input: 9, output: 2, status: 'ok' },
        { input: 24, output: 5, status: 'ok' },
      ]);
    } finally {
      await tracerProvider.shutdown();
    }
  },
  120000,
);

test.skipIf(!goAvailable).each(['public', 'private-user'] as const)(
  'Go transfer model spans respect %s live labels for ADK-rendered tool activity',
  async (inputLabel) => {
    const name = 'transfer';
    const { tracerProvider, spans } = tracing();
    try {
      const observed = await runOnNode(name, scripts[name] as Script, {
        tracerProvider,
        inputLabel,
        developmentTraceText: { destination: 'user-device' },
      });
      expect(comparable(observed)).toEqual(await readGolden(name));
      const chats = spans().filter((span) => span.attributes['gen_ai.operation.name'] === 'chat');
      expect(chats).toHaveLength(2);
      const text = chats[1]?.attributes['gen_ai.input.messages'];
      if (inputLabel === 'public') {
        expect(JSON.parse(text as string)).toEqual(
          expect.arrayContaining([
            {
              role: 'user',
              parts: [
                {
                  type: 'text',
                  content:
                    'For context:[root] called tool `transfer_to_agent` with parameters: {"agent_name":"helper"}',
                },
              ],
            },
            {
              role: 'user',
              parts: [
                {
                  type: 'text',
                  content: 'For context:[root] `transfer_to_agent` tool returned result: {}',
                },
              ],
            },
          ]),
        );
      } else
        for (const span of chats) {
          expect(span.attributes).not.toHaveProperty(['gen_ai.input.messages']);
          expect(span.attributes).not.toHaveProperty(['gen_ai.output.messages']);
        }
    } finally {
      await tracerProvider.shutdown();
    }
  },
  120000,
);

test.skipIf(!goAvailable)(
  'Go confirmation settles every span and parents each chat to its segment',
  async () => {
    const name = 'confirm-approve';
    const { tracerProvider, spans } = tracing();
    try {
      const observed = await runOnNode(name, scripts[name] as Script, { tracerProvider });
      expect(comparable(observed)).toEqual(await readGolden(name));
      const roots = spans().filter(
        (span) => span.attributes['gen_ai.operation.name'] === 'invoke_agent',
      );
      const chats = spans().filter((span) => span.attributes['gen_ai.operation.name'] === 'chat');
      expect(roots.map((span) => span.attributes['galaxie.run.status'])).toEqual([
        'waiting_input',
        'succeeded',
      ]);
      expect(chats).toHaveLength(2);
      expect(chats.map((span) => span.parentSpanContext?.spanId)).toEqual(
        roots.map((span) => span.spanContext().spanId),
      );
      expect(
        chats.every((span) => span.ended && span.attributes['galaxie.step.status'] === 'ok'),
      ).toBe(true);
    } finally {
      await tracerProvider.shutdown();
    }
  },
  120000,
);

/** Reads a module's checksum from go.sum, the file the build verifies against. */
async function goSum(path: string, version: string): Promise<string> {
  const sums = await readFile(new URL('../../go/go.sum', import.meta.url), 'utf8');
  const line = sums.split('\n').find((entry) => entry.startsWith(`${path} ${version} h1:`));
  if (!line) throw new Error(`go.sum has no ${path} ${version}.`);
  return line.split(' ')[2] as string;
}

test.skipIf(!goAvailable)(
  goAvailable ? 'the module reports the pinned toolchain and Go dependencies' : missingGo,
  async () => {
    if (!host) throw new Error('The host did not start.');
    const nodeHost = host;
    const expected = {
      go: 'go1.27.3',
      adk: { version: 'v1.9.0', sum: await goSum('google.golang.org/adk', 'v1.9.0') },
      genai: { version: 'v1.57.0', sum: await goSum('google.golang.org/genai', 'v1.57.0') },
    };
    const agent = { wasm: nodeHost.wasm, entry: 'single' };
    const services = { chatModels: {} };
    const signal = new AbortController().signal;
    const matching = await createGoAdapter({
      createWorker: () => nodeHost.createWorker(),
      expectedBuild: expected,
    }).prepare(agent, services, { signal });
    await matching.dispose();
    await expect(
      createGoAdapter({
        createWorker: () => nodeHost.createWorker(),
        expectedBuild: { ...expected, adk: { ...expected.adk, sum: 'h1:tampered' } },
      }).prepare(agent, services, { signal }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  },
  120000,
);

test.skipIf(!goAvailable)(
  goAvailable ? 'the reference module stays within the size and cold-start limits' : missingGo,
  async () => {
    if (!reference) throw new Error('The reference module was not built.');
    const raw = (await readFile(reference.file)).byteLength;
    const observed = await runOnNode('plain-text', scripts['plain-text'] as Script);
    console.info(
      `adk-go node ${JSON.stringify({ wasmBytes: raw, coldStartMs: observed.coldStartMs })}`,
    );
    expect(raw).toBeLessThanOrEqual(maxWasmBytes);
    expect(observed.coldStartMs ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(maxColdStartMs);
  },
  120000,
);
