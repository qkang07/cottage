import { describe, expect, it, vi } from 'vitest';
import { createPlanDefinition, createPlanRun } from './state';
import { createPlanToolGuard } from './scopeGate';

const context = (overrides?: { research?: boolean; approvedRevision?: number }) => {
  const definition = createPlanDefinition(
    {
      goal: '受控修改',
      requirements: [],
      design: '',
      allowedPathPrefixes: ['frontend/src'],
      steps: [
        {
          id: 'step',
          title: '修改文件',
          kind: overrides?.research ? 'research' : 'implementation',
        },
      ],
      finalAcceptance: [],
    },
    { sessionId: 'session', workspaceId: 'workspace', capabilities: [] },
  );
  const base = createPlanRun(definition);
  return {
    definition,
    run: {
      ...base,
      status: 'running' as const,
      approvedRevision: overrides?.approvedRevision ?? definition.revision,
      currentStepId: 'step',
      stepStates: {
        ...base.stepStates,
        step: { ...base.stepStates.step!, status: 'running' as const },
      },
    },
  };
};

describe('plan/scopeGate', () => {
  const create = (active = context()) =>
    createPlanToolGuard({
      getContext: () => active,
      onBlocked: vi.fn(),
      onMutation: vi.fn(),
      onExternalCall: vi.fn(),
    });

  it('allows case-insensitive paths inside an approved prefix', () => {
    const verdict = create().check({
      toolName: 'writeFile',
      args: { path: 'FRONTEND/src/plan/types.ts', content: 'x' },
      source: 'agent',
    });
    expect(verdict.allowed).toBe(true);
  });

  it('rejects traversal, absolute paths, and out-of-scope writes', () => {
    const guard = create();
    for (const path of ['../outside.ts', 'C:/outside.ts', 'docs/outside.md']) {
      expect(
        guard.check({
          toolName: 'writeFile',
          args: { path, content: 'x' },
          source: 'agent',
        }).allowed,
      ).toBe(false);
    }
  });

  it('blocks writes from research steps and revision mismatches', () => {
    expect(
      create(context({ research: true })).check({
        toolName: 'writeFile',
        args: { path: 'frontend/src/a.ts', content: 'x' },
        source: 'agent',
      }).reason,
    ).toContain('只读研究步骤');
    expect(
      create(context({ approvedRevision: 0 })).check({
        toolName: 'writeFile',
        args: { path: 'frontend/src/a.ts', content: 'x' },
        source: 'agent',
      }).reason,
    ).toContain('执行版本不一致');
  });

  it('does not let a step widen the plan scope', () => {
    const active = context();
    active.definition.steps[0]!.allowedPathPrefixes = ['frontend/src/plan'];
    expect(
      create(active).check({
        toolName: 'writeFile',
        args: { path: 'frontend/src/agent/a.ts', content: 'x' },
        source: 'script',
      }).allowed,
    ).toBe(false);
  });

  it('checks Word copy and render output scope instead of the read-only source', () => {
    for (const [toolName, output] of [
      ['editWord', { outputPath: 'frontend/src/result.docx' }],
      ['renderOfficeDocument', { outputDir: 'frontend/src/qa' }],
    ] as const) {
      expect(create().check({ toolName, args: { path: 'reference/source.docx', ...output }, source: 'agent' }).allowed).toBe(true);
      const outside = toolName === 'editWord' ? { outputPath: 'private/result.docx' } : { outputDir: 'private/qa' };
      expect(create().check({ toolName, args: { path: 'frontend/src/source.docx', ...outside }, source: 'agent' }).allowed).toBe(false);
    }
  });

  it('records every executed external call even without a workspace mutation report', async () => {
    const onExternalCall = vi.fn();
    const onMutation = vi.fn();
    const guard = createPlanToolGuard({
      getContext: () => context(),
      onBlocked: vi.fn(),
      onMutation,
      onExternalCall,
    });
    const verdict = guard.check({
      toolName: 'mcp__example__search',
      args: { query: 'plan mode' },
      source: 'agent',
    });
    expect(verdict.allowed).toBe(true);
    await guard.afterExecute(verdict, true);
    expect(onExternalCall).toHaveBeenCalledWith(true);
    expect(onMutation).not.toHaveBeenCalled();
  });

  it('uses an injected isolated runtime without weakening lock, path, or checkpoint checks', async () => {
    const captureStepPaths = vi.fn(async () => undefined);
    const release = vi.fn();
    const guard = createPlanToolGuard({
      getContext: () => context(),
      onBlocked: vi.fn(),
      onMutation: vi.fn(),
      onExternalCall: vi.fn(),
      runtime: {
        webLocksAvailable: () => true,
        acquireWriteLease: async (workspaceId, planId) => ({
          id: 'eval-lease',
          workspaceId,
          planId,
          acquiredAt: 1,
          release,
        }),
        resolveWorkspacePath: async (path) => path.split('/'),
        captureStepPaths,
      },
    });
    const verdict = guard.check({
      toolName: 'writeFile',
      args: { path: 'frontend/src/a.ts', content: 'x' },
      source: 'agent',
    });
    await guard.beforeExecute(verdict);
    expect(verdict.lease?.workspaceId).toBe('workspace');
    expect(captureStepPaths).toHaveBeenCalledWith(
      expect.any(String),
      'step',
      ['frontend/src/a.ts'],
    );
    await guard.afterExecute(verdict, true, {
      created: [{ path: 'frontend/src/a.ts', kind: 'file' }],
      modified: [],
      deleted: [],
      moved: [],
    });
    expect(release).toHaveBeenCalledOnce();
  });
});
