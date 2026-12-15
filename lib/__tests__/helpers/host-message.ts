import { TEST_HOST_MESSAGE } from '@/lib/plugin-sandbox/protocol';

/**
 * Marks a hand-made 'message' event as the host's, for the plugin sandbox
 * runtime under test. The runtime takes only trusted events (a real
 * postMessage); a test can't make one, so it marks its own. The runtime
 * looks at the mark only while NODE_ENV is "test": the sandbox build
 * defines it as "production", which drops the check.
 */
export function markTestHostMessage(event: MessageEvent): MessageEvent {
  Object.defineProperty(event, TEST_HOST_MESSAGE, { value: true });
  return event;
}
