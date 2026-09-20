import {
  AgentRuntime,
  InProcessRuntimeEndpoint,
  type RuntimePorts,
} from '@open-cottage/agent-runtime-core';
import { randomUUID } from 'node:crypto';
import { NodeRuntimeFileStorage } from './fileStorage.js';
import { NodeFileLeaseManager } from './lease.js';
import { NodeFileRunStore } from './runStore.js';

export interface NodeRuntimeOptions {
  workspaceRoot: string;
  leaseTtlMs?: number;
  /** Node, Bun or another JS host can inject its own model/tool/workspace ports. */
  ports?: Omit<Partial<RuntimePorts>, 'store' | 'leases' | 'leaseTtlMs'>;
}

export function createNodeRuntime(options: NodeRuntimeOptions) {
  const storage = new NodeRuntimeFileStorage(options.workspaceRoot);
  const runtime = new AgentRuntime({
    ...options.ports,
    store: new NodeFileRunStore(storage),
    leases: new NodeFileLeaseManager(storage),
    clock: options.ports?.clock ?? { now: () => Date.now() },
    ids: options.ports?.ids ?? { next: () => randomUUID() },
    capabilities: options.ports?.capabilities ?? {
      snapshot: async () => ({
        hostKind: 'node',
        files: ['未注入 Agent 文件端口；仅运行时状态存储可用'],
        scripts: ['未注入脚本端口'],
        network: ['未注入网络端口'],
        verification: ['未注册验证 provider'],
        capturedAt: Date.now(),
      }),
    },
    leaseTtlMs: options.leaseTtlMs,
  });
  return {
    runtime,
    endpoint: new InProcessRuntimeEndpoint(runtime),
    storage,
  };
}
