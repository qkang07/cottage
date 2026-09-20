export type RuntimeErrorCode =
  | 'run_not_found'
  | 'run_already_active'
  | 'invalid_identifier'
  | 'invalid_transition'
  | 'lease_unavailable'
  | 'stale_lease'
  | 'version_conflict'
  | 'action_not_found'
  | 'action_version_conflict'
  | 'handoff_invalid'
  | 'handoff_required'
  | 'replay_mismatch'
  | 'replay_required';

export class AgentRuntimeError extends Error {
  constructor(
    readonly code: RuntimeErrorCode,
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'AgentRuntimeError';
  }
}
