/** A JMAP client that supports nothing it is asked about. */
export const bareClient = new Proxy({}, {
  get: (_t, prop) => (prop === 'then' ? undefined : prop === 'getAccountId' ? () => 'acc' : () => null),
}) as never;
