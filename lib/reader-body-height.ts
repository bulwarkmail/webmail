import { remembered } from '@/lib/remembered';

/**
 * How tall each message's body was drawn last, for this tab: the reader holds
 * that height while the body loads again (after a reload too), so what sits
 * under the body doesn't move when it arrives.
 */
const heights = remembered<number>({
  key: 'bulwark-body-heights-v1',
  max: 200,
  session: true,
  parse: (raw) => (typeof raw === 'number' && Number.isFinite(raw) && raw > 0 && raw < 1_000_000 ? raw : undefined),
});

/** `scope` is the login, `emailKey` the JMAP account and email id. */
export function rememberedBodyHeight(scope: string, emailKey: string): number | undefined {
  return heights.get(scope, emailKey);
}

export function rememberBodyHeight(scope: string, emailKey: string, height: number): void {
  if (!Number.isFinite(height) || height <= 0) return;
  heights.set(scope, emailKey, Math.round(height));
}
