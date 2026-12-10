/**
 * The setup wizard's steps, in order, after the setup token. Their labels
 * are setup.steps.<id>. A plain module, so the wizard's page skeleton draws
 * the same number.
 */
export const SETUP_STEPS = [
  { id: 'server' },
  { id: 'auth' },
  { id: 'password' },
] as const;
