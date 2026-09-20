import type { RuntimeEndpoint } from '@open-cottage/agent-runtime-core';

export interface BrowserRuntimeLifecycleOptions {
  endpoint: RuntimeEndpoint;
  ownerId: string;
  activeRunIds: () => Promise<string[]>;
  checkpoint?: (runId: string) => Promise<void>;
}

/**
 * Embedded browser hosts cannot promise background continuity. Before the page
 * becomes freeze-prone, persist UI-owned drafts and request a durable freeze.
 */
export class BrowserRuntimeLifecycle {
  private readonly onVisibility = () => {
    if (document.visibilityState === 'hidden') void this.freezeForBackgroundRisk();
  };

  constructor(private readonly options: BrowserRuntimeLifecycleOptions) {}

  attach(): () => void {
    document.addEventListener('visibilitychange', this.onVisibility);
    return () => document.removeEventListener('visibilitychange', this.onVisibility);
  }

  async freezeForBackgroundRisk(): Promise<void> {
    for (const runId of await this.options.activeRunIds()) {
      const snapshot = await this.options.endpoint.getSnapshot(runId);
      if (!snapshot || !['queued', 'running', 'freeze_requested'].includes(snapshot.status)) {
        continue;
      }
      await this.options.checkpoint?.(runId);
      await this.options.endpoint.dispatch({
        type: 'RequestFreeze',
        commandId: `browser-risk-freeze:${crypto.randomUUID()}`,
        ownerId: this.options.ownerId,
        runId,
        reason: '浏览器页面进入后台，嵌入式宿主在持久化边界冻结',
      });
    }
  }
}
