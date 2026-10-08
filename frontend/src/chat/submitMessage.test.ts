import { describe, expect, it, vi } from 'vitest';
import { submitMessage } from './submitMessage';

const message = { userText: 'hello', llmContent: 'hello', references: [] };

function receiver(next: () => Promise<void>) {
  const listeners = new Set<() => void>();
  return {
    next,
    watch: (_event: 'userMessage', listener: () => void) => { listeners.add(listener); },
    unwatch: (_event: 'userMessage', listener: () => void) => { listeners.delete(listener); },
    accept: () => { for (const listener of [...listeners]) listener(); },
    listeners,
  };
}

describe('chat message acceptance', () => {
  it('acknowledges a recorded message before the model response completes', async () => {
    let finish!: () => void;
    const response = new Promise<void>((resolve) => { finish = resolve; });
    const target = receiver(() => response);
    const accepted = vi.fn();
    const result = submitMessage(target, message, accepted, vi.fn());
    await Promise.resolve();
    target.accept();
    expect(await result).toBe(true);
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(target.listeners.size).toBe(0);
    finish();
  });

  it('retains the draft when attachment persistence or preflight fails', async () => {
    const error = new Error('attachment write failed');
    const target = receiver(async () => { throw error; });
    const accepted = vi.fn();
    const failed = vi.fn();
    expect(await submitMessage(target, message, accepted, failed)).toBe(false);
    expect(accepted).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledWith(error);
    await Promise.resolve();
    expect(target.listeners.size).toBe(0);
  });

  it('does not treat a no-op submission as accepted', async () => {
    const target = receiver(async () => {});
    const accepted = vi.fn();
    expect(await submitMessage(target, message, accepted, vi.fn())).toBe(false);
    expect(accepted).not.toHaveBeenCalled();
  });

  it('reports a later model failure without undoing acceptance', async () => {
    let fail!: (error: Error) => void;
    const response = new Promise<void>((_resolve, reject) => { fail = reject; });
    const target = receiver(() => response);
    let errorReported!: () => void;
    const reported = new Promise<void>((resolve) => { errorReported = resolve; });
    const failed = vi.fn(() => errorReported());
    const result = submitMessage(target, message, vi.fn(), failed);
    await Promise.resolve();
    target.accept();
    expect(await result).toBe(true);
    fail(new Error('model unavailable'));
    await reported;
    expect(await result).toBe(true);
    expect(failed).toHaveBeenCalledTimes(1);
  });
});
