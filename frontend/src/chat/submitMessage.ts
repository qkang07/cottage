import type { ComposedUserMessage } from './userMessageFormat';

interface MessageReceiver {
  watch(event: 'userMessage', listener: () => void): void;
  unwatch(event: 'userMessage', listener: () => void): void;
  next(message: ComposedUserMessage): Promise<void>;
}

/** Acceptance happens when the user message is recorded, before the model reply. */
export function submitMessage(
  receiver: MessageReceiver,
  message: ComposedUserMessage,
  onAccepted: () => void,
  onError: (error: unknown) => void,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const accept = () => {
      receiver.unwatch('userMessage', accept);
      onAccepted();
      resolve(true);
    };
    receiver.watch('userMessage', accept);
    // Also catch a synchronous preflight failure without leaking the listener.
    void Promise.resolve().then(() => receiver.next(message))
      .then(() => resolve(false))
      .catch((error) => {
        onError(error);
        resolve(false);
      })
      .finally(() => receiver.unwatch('userMessage', accept));
  });
}
