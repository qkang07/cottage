import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeRuntime } from './runtime.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('node filesystem adapter contract', () => {
  it('imports without DOM and persists a run on disk', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cottage-runtime-'));
    roots.push(root);
    const { endpoint } = createNodeRuntime({ workspaceRoot: root });
    const started = await endpoint.dispatch({
      type: 'StartRun', commandId: 'start', ownerId: 'node', sessionId: 'session-1', input: {},
    });
    await endpoint.dispatch({
      type: 'CompleteRun', commandId: 'complete', ownerId: 'node', runId: started.snapshot.runId,
    });
    expect((await endpoint.getSnapshot(started.snapshot.runId))?.status).toBe('completed');
  });
});
