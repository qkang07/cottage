import { describe, expect, it } from 'vitest';
import { AgentRuntime, InProcessRuntimeEndpoint } from '@open-cottage/agent-runtime-core';
import { BrowserLeaseManager } from './lease';
import { BrowserRunStore } from './runStore';
import type { BrowserRuntimeStorage } from './storage';

const fakeStorage = (): BrowserRuntimeStorage => {
  const files = new Map<string, string>();
  let queue = Promise.resolve();
  return {
    readText: async (path) => files.get(path) ?? null,
    writeText: async (path, value) => { files.set(path, value); },
    listFiles: async (prefix) => [...files.keys()].filter((path) => path === prefix || path.startsWith(`${prefix}/`)),
    withLock: async (_name, task) => {
      const previous = queue;
      let release!: () => void;
      queue = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      try { return await task(); } finally { release(); }
    },
  };
};

describe('browser adapter contract', () => {
  it('persists snapshots and catches up event sequences', async () => {
    const storage = fakeStorage();
    const runtime = new AgentRuntime({
      store: new BrowserRunStore(storage),
      leases: new BrowserLeaseManager(storage),
      clock: { now: () => 1_000 },
      ids: { next: () => 'run-1' },
    });
    const endpoint = new InProcessRuntimeEndpoint(runtime);
    const started = await endpoint.dispatch({
      type: 'StartRun', commandId: 'start', ownerId: 'browser', sessionId: 'session-1', input: {},
    });
    await endpoint.dispatch({
      type: 'CompleteRun', commandId: 'complete', ownerId: 'browser', runId: started.snapshot.runId,
    });
    expect((await endpoint.getSnapshot('run-1'))?.status).toBe('completed');
    expect((await endpoint.eventsAfter('run-1', 1)).map((event) => event.sequence)).toEqual([2]);
  });
});
