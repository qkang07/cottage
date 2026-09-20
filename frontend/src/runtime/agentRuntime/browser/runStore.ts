import {
  AgentRuntimeError,
  isTerminalRunStatus,
  type RunSnapshot,
  type RunStore,
  type RunStoreCommit,
  type RunSummary,
  type RuntimeEnvelope,
  type StoredCommandResult,
} from '@open-cottage/agent-runtime-core';
import type { BrowserRuntimeStorage } from './storage';

const parse = <T>(text: string | null): T | null =>
  text == null ? null : (JSON.parse(text) as T);
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const pad = (value: number): string => String(value).padStart(12, '0');
const segment = (value: string): string => encodeURIComponent(value);
const runRoot = (sessionId: string, runId: string): string =>
  `sessions/${segment(sessionId)}/runtime/v1/runs/${segment(runId)}`;

interface LocatedRun {
  root: string;
  snapshot: RunSnapshot;
}

export class BrowserRunStore implements RunStore {
  private readonly roots = new Map<string, string>();

  constructor(private readonly storage: BrowserRuntimeStorage) {}

  async load(runId: string): Promise<RunSnapshot | null> {
    return (await this.locate(runId))?.snapshot ?? null;
  }

  async findActiveBySession(sessionId: string): Promise<RunSnapshot | null> {
    const heads = await this.storage.listFiles(`sessions/${segment(sessionId)}/runtime/v1/runs`);
    for (const path of heads.filter((value) => value.endsWith('/head.json'))) {
      const snapshot = parse<RunSnapshot>(await this.storage.readText(path));
      if (snapshot && !isTerminalRunStatus(snapshot.status)) return snapshot;
    }
    return null;
  }

  async listSummaries(): Promise<RunSummary[]> {
    const files = await this.storage.listFiles('sessions');
    const summaries: RunSummary[] = [];
    for (const path of files.filter((value) => /\/runtime\/v1\/runs\/[^/]+\/head\.json$/.test(value))) {
      const snapshot = parse<RunSnapshot>(await this.storage.readText(path));
      if (!snapshot) continue;
      this.roots.set(snapshot.runId, path.slice(0, -'/head.json'.length));
      summaries.push({
        sessionId: snapshot.sessionId,
        runId: snapshot.runId,
        status: snapshot.status,
        pendingActionKind: snapshot.pendingActionId
          ? snapshot.actions[snapshot.pendingActionId]?.kind
          : undefined,
        updatedAt: snapshot.updatedAt,
      });
    }
    return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async readCommandResult(runId: string, commandId: string): Promise<StoredCommandResult | null> {
    const located = await this.locate(runId);
    if (!located) return null;
    const result = parse<StoredCommandResult & { committedVersion: number }>(
      await this.storage.readText(`${located.root}/commands/${segment(commandId)}.json`),
    );
    return result && result.committedVersion <= located.snapshot.version ? result : null;
  }

  async create(commit: RunStoreCommit): Promise<void> {
    const root = runRoot(commit.snapshot.sessionId, commit.snapshot.runId);
    await this.storage.withLock(`runtime-session:${commit.snapshot.sessionId}`, async () => {
      if (await this.findActiveBySession(commit.snapshot.sessionId)) {
        throw new AgentRuntimeError('run_already_active', '当前会话已有未结束运行');
      }
      await this.storage.withLock(`runtime-run:${commit.snapshot.runId}`, async () => {
        if (await this.storage.readText(`${root}/head.json`)) {
          throw new AgentRuntimeError('version_conflict', '运行已存在');
        }
        await this.persist(root, commit);
        this.roots.set(commit.snapshot.runId, root);
      });
    });
  }

  async append(commit: RunStoreCommit): Promise<void> {
    await this.storage.withLock(`runtime-run:${commit.snapshot.runId}`, async () => {
      const located = await this.locate(commit.snapshot.runId, true);
      if (!located) throw new AgentRuntimeError('run_not_found', '运行不存在');
      if (located.snapshot.version !== commit.expectedVersion) {
        throw new AgentRuntimeError('version_conflict', '运行版本已变化');
      }
      if (
        commit.expectedLeaseEpoch !== undefined &&
        located.snapshot.lease?.epoch !== commit.expectedLeaseEpoch
      ) {
        throw new AgentRuntimeError('stale_lease', '执行租约已经失效');
      }
      await this.persist(located.root, commit);
    });
  }

  async eventsAfter(runId: string, sequence: number): Promise<RuntimeEnvelope[]> {
    const located = await this.locate(runId);
    if (!located) return [];
    const files = await this.storage.listFiles(`${located.root}/events`);
    const events: RuntimeEnvelope[] = [];
    for (const path of files.filter((value) => value.endsWith('.json')).sort()) {
      const item = parse<RuntimeEnvelope>(await this.storage.readText(path));
      if (item && item.sequence > sequence && item.sequence <= located.snapshot.version) {
        events.push(item);
      }
    }
    return events;
  }

  private async locate(runId: string, refresh = false): Promise<LocatedRun | null> {
    const cached = refresh ? undefined : this.roots.get(runId);
    if (cached) {
      const snapshot = parse<RunSnapshot>(await this.storage.readText(`${cached}/head.json`));
      if (snapshot) return { root: cached, snapshot };
    }
    const files = await this.storage.listFiles('sessions');
    for (const path of files.filter((value) => value.endsWith(`/runs/${segment(runId)}/head.json`))) {
      const snapshot = parse<RunSnapshot>(await this.storage.readText(path));
      if (!snapshot) continue;
      const root = path.slice(0, -'/head.json'.length);
      this.roots.set(runId, root);
      return { root, snapshot };
    }
    return null;
  }

  private async persist(root: string, commit: RunStoreCommit): Promise<void> {
    await this.storage.writeText(
      `${root}/commits/${pad(commit.snapshot.version)}.json`,
      json(commit),
    );
    for (const event of commit.events) {
      await this.storage.writeText(`${root}/events/${pad(event.sequence)}.json`, json(event));
    }
    await this.storage.writeText(
      `${root}/commands/${segment(commit.commandId)}.json`,
      json({
        commandId: commit.commandId,
        snapshot: commit.snapshot,
        events: commit.events,
        committedVersion: commit.snapshot.version,
      }),
    );
    await this.storage.writeText(`${root}/head.json`, json(commit.snapshot));
  }
}
