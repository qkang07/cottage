import { describe, expect, it } from 'vitest';
import { AgentRuntime } from './runtime';
import { InMemoryLeaseManager, InMemoryRunStore } from './memory';

const fixture = () => {
  let now = 1_000;
  let id = 0;
  const runtime = new AgentRuntime({
    store: new InMemoryRunStore(),
    leases: new InMemoryLeaseManager(),
    clock: { now: () => now },
    ids: { next: () => `id-${++id}` },
    leaseTtlMs: 100,
  });
  return {
    runtime,
    tick: (milliseconds: number) => {
      now += milliseconds;
    },
  };
};

describe('AgentRuntime', () => {
  it('persists a pending action and resolves duplicate commands idempotently', async () => {
    const { runtime } = fixture();
    const started = await runtime.dispatch({
      type: 'StartRun', commandId: 'start', ownerId: 'browser', sessionId: 'session-1', input: {},
    });
    const pending = await runtime.dispatch({
      type: 'CreatePendingAction', commandId: 'ask', ownerId: 'browser', runId: started.snapshot.runId,
      action: { actionId: 'action-1', kind: 'ask_user', title: 'Question', payload: {} },
    });
    expect(pending.snapshot.status).toBe('waiting_user');
    expect(pending.snapshot.lease).toBeUndefined();

    const command = {
      type: 'ResolvePendingAction' as const,
      commandId: 'answer', ownerId: 'node', runId: started.snapshot.runId,
      actionId: 'action-1', actionVersion: 1, resolution: { answer: 'yes' },
    };
    const resolved = await runtime.dispatch(command);
    const duplicate = await runtime.dispatch(command);
    expect(resolved.snapshot.status).toBe('running');
    expect(duplicate.idempotent).toBe(true);
    expect(duplicate.snapshot.version).toBe(resolved.snapshot.version);
    await expect(runtime.dispatch({ ...command, commandId: 'stale-answer' }))
      .rejects.toMatchObject({ code: 'action_version_conflict' });
  });

  it('freezes replayable effects at the last durable boundary', async () => {
    const { runtime } = fixture();
    const started = await runtime.dispatch({
      type: 'StartRun', commandId: 'start', ownerId: 'browser', sessionId: 'session-1', input: {},
    });
    await runtime.dispatch({
      type: 'RecordEffectStarted', commandId: 'effect', ownerId: 'browser', runId: started.snapshot.runId,
      effect: { effectId: 'effect-1', kind: 'model', name: 'model', replayPolicy: 'replay', input: {} },
    });
    const frozen = await runtime.dispatch({
      type: 'RequestFreeze', commandId: 'freeze', ownerId: 'observer', runId: started.snapshot.runId,
    });
    expect(frozen.snapshot.status).toBe('frozen');
    expect(frozen.snapshot.replayEffect?.effectId).toBe('effect-1');
    expect(frozen.snapshot.lease).toBeUndefined();

    const thawed = await runtime.dispatch({
      type: 'ThawRun', commandId: 'thaw', ownerId: 'browser', runId: started.snapshot.runId,
    });
    const preamble = await runtime.dispatch({
      type: 'RecordEffectStarted', commandId: 'preamble', ownerId: 'browser', runId: started.snapshot.runId,
      effect: { effectId: 'model-preamble', kind: 'model', name: 'model', replayPolicy: 'replay', input: {} },
    });
    expect(preamble.snapshot.replayEffect?.effectId).toBe('effect-1');
    await runtime.dispatch({
      type: 'RecordEffectCompleted', commandId: 'preamble-done', ownerId: 'browser', runId: started.snapshot.runId,
      effectId: 'model-preamble',
    });
    const replayed = await runtime.dispatch({
      type: 'RecordEffectStarted', commandId: 'replay', ownerId: 'browser', runId: started.snapshot.runId,
      effect: { effectId: 'effect-1', kind: 'model', name: 'model', replayPolicy: 'replay', input: {} },
    });
    expect(thawed.snapshot.status).toBe('running');
    expect(replayed.snapshot.replayEffect).toBeUndefined();
  });

  it('finishes an atomic effect before freezing', async () => {
    const { runtime } = fixture();
    const started = await runtime.dispatch({
      type: 'StartRun', commandId: 'start', ownerId: 'node', sessionId: 'session-1', input: {},
    });
    await runtime.dispatch({
      type: 'RecordEffectStarted', commandId: 'effect', ownerId: 'node', runId: started.snapshot.runId,
      effect: { effectId: 'commit-1', kind: 'workspace_commit', name: 'commit', replayPolicy: 'atomic', input: {} },
    });
    const requested = await runtime.dispatch({
      type: 'RequestFreeze', commandId: 'freeze', ownerId: 'observer', runId: started.snapshot.runId,
    });
    expect(requested.snapshot.status).toBe('freeze_requested');
    const frozen = await runtime.dispatch({
      type: 'RecordEffectCompleted', commandId: 'done', ownerId: 'node', runId: started.snapshot.runId,
      effectId: 'commit-1', output: {},
    });
    expect(frozen.snapshot.status).toBe('frozen');
    expect(frozen.snapshot.activeEffect).toBeUndefined();
  });

  it('finalizes a frozen run after browser ownership was recreated', async () => {
    const { runtime } = fixture();
    const started = await runtime.dispatch({
      type: 'StartRun', commandId: 'start', ownerId: 'browser', sessionId: 'session', input: {},
    });
    await runtime.dispatch({
      type: 'RecordEffectStarted', commandId: 'effect', ownerId: 'browser', runId: started.snapshot.runId,
      effect: { effectId: 'model-1', kind: 'model', name: 'model', replayPolicy: 'replay', input: {} },
    });
    await runtime.dispatch({
      type: 'RequestFreeze', commandId: 'freeze', ownerId: 'browser', runId: started.snapshot.runId,
    });

    const completed = await runtime.dispatch({
      type: 'FinalizeFrozenRun', commandId: 'finalize', ownerId: 'browser-reloaded', runId: started.snapshot.runId,
      result: { observedCompletion: true },
    });

    expect(completed.snapshot.status).toBe('completed');
    expect(completed.snapshot.replayEffect).toBeUndefined();
  });

  it('lets an explicit user continuation take over a frozen run', async () => {
    const { runtime } = fixture();
    const started = await runtime.dispatch({
      type: 'StartRun', commandId: 'start', ownerId: 'browser-1', sessionId: 'session', input: {},
    });
    await runtime.dispatch({
      type: 'RequestFreeze', commandId: 'freeze', ownerId: 'browser-1', runId: started.snapshot.runId,
    });

    const resumed = await runtime.dispatch({
      type: 'TakeOverFrozenRun', commandId: 'take-over', ownerId: 'browser-2', runId: started.snapshot.runId,
    });

    expect(resumed.snapshot.status).toBe('running');
    expect(resumed.snapshot.lease?.ownerId).toBe('browser-2');
  });

  it('never replays an uncertain non-idempotent effect', async () => {
    const { runtime } = fixture();
    const started = await runtime.dispatch({
      type: 'StartRun', commandId: 'start', ownerId: 'node', sessionId: 'session-1', input: {},
    });
    await runtime.dispatch({
      type: 'RecordEffectStarted', commandId: 'effect', ownerId: 'node', runId: started.snapshot.runId,
      effect: { effectId: 'external-1', kind: 'tool', name: 'external-call', replayPolicy: 'never', input: {} },
    });
    const recovery = await runtime.dispatch({
      type: 'RequestFreeze', commandId: 'freeze', ownerId: 'observer', runId: started.snapshot.runId,
    });
    expect(recovery.snapshot.status).toBe('recovery_required');
    expect(recovery.snapshot.pendingActionId).toBeTruthy();
    expect(recovery.snapshot.replayEffect).toBeUndefined();
    const action = recovery.snapshot.actions[recovery.snapshot.pendingActionId!];
    const resumed = await runtime.dispatch({
      type: 'ResolvePendingAction', commandId: 'ack', ownerId: 'node', runId: started.snapshot.runId,
      actionId: action!.actionId, actionVersion: action!.version, resolution: { decision: 'resume' },
    });
    expect(resumed.snapshot.activeEffect).toBeUndefined();
    expect(resumed.snapshot.replayEffect).toBeUndefined();
  });

  it('projects runs through a session container', async () => {
    const { runtime } = fixture();
    const started = await runtime.dispatch({
      type: 'StartRun', commandId: 'start', ownerId: 'node', sessionId: 'session-1', input: {},
    });
    expect(await runtime.listSessions()).toEqual([
      expect.objectContaining({
        schema: 1,
        sessionId: 'session-1',
        activeRunId: started.snapshot.runId,
        runIds: [started.snapshot.runId],
      }),
    ]);
  });

  it('requires recovery after an expired executor and raises the epoch on handoff', async () => {
    const { runtime, tick } = fixture();
    const started = await runtime.dispatch({
      type: 'StartRun', commandId: 'start', ownerId: 'browser', sessionId: 'session-1', input: {},
    });
    tick(101);
    const recovery = await runtime.dispatch({
      type: 'RequireRecovery', commandId: 'recover', ownerId: 'observer', runId: started.snapshot.runId,
      reason: 'lease expired',
    });
    expect(recovery.snapshot.status).toBe('recovery_required');
    const action = recovery.snapshot.actions[recovery.snapshot.pendingActionId!];
    const resumed = await runtime.dispatch({
      type: 'ResolvePendingAction', commandId: 'decision', ownerId: 'node', runId: started.snapshot.runId,
      actionId: action!.actionId, actionVersion: action!.version, resolution: { resume: true },
    });
    await runtime.dispatch({
      type: 'RequestFreeze', commandId: 'freeze', ownerId: 'node', runId: started.snapshot.runId,
    });
    const prepared = await runtime.dispatch({
      type: 'PrepareHandoff', commandId: 'prepare', ownerId: 'node', runId: started.snapshot.runId,
    });
    const accepted = await runtime.dispatch({
      type: 'AcceptHandoff', commandId: 'accept', ownerId: 'browser-2', runId: started.snapshot.runId,
      token: prepared.snapshot.handoff!.token,
    });
    expect(accepted.snapshot.status).toBe('running');
    expect(accepted.snapshot.leaseEpoch).toBeGreaterThan(resumed.snapshot.leaseEpoch);
    expect(accepted.snapshot.lastOwnerId).toBe('browser-2');
    const frozen = await runtime.dispatch({
      type: 'RequestFreeze', commandId: 'freeze-after-handoff', ownerId: 'browser-2', runId: started.snapshot.runId,
    });
    const thawed = await runtime.dispatch({
      type: 'ThawRun', commandId: 'thaw-after-handoff', ownerId: 'browser-2', runId: started.snapshot.runId,
    });
    expect(frozen.snapshot.status).toBe('frozen');
    expect(thawed.snapshot.status).toBe('running');
  });
});
