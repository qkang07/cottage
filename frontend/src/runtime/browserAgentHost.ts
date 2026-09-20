import type { CottageAgent } from '../agent/CottageAgent';

/**
 * Compatibility host for legacy CottageAgent instances during the command-kernel
 * migration. Runtime truth lives in snapshots; Pinia may still expose the active
 * instance temporarily for existing chat rendering and interaction components.
 */
export interface BrowserHostedAgent {
  sessionId: string;
  agent: CottageAgent;
  persistTimer: ReturnType<typeof setTimeout> | null;
  onPersist: () => void;
  onUserMessage: () => void;
}

export const browserAgentHostRegistry = new Map<string, BrowserHostedAgent>();
