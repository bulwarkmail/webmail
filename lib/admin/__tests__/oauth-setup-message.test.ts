import { describe, it, expect } from 'vitest';
import { createTranslator } from 'use-intl/core';
import messages from '@/locales/en/common.json';
import { oauthSetupSuccessMessage, type Translate } from '../oauth-setup-message';

// The sentences come from the catalog (admin.auth): read them in English.
const auth = createTranslator({ locale: 'en', messages, namespace: 'admin.auth' as never });
const t: Translate = (key, values) => auth(key as never, values as never);

const RESULT = {
  action: 'created',
  issuerUrl: 'https://mail.example.org',
  origin: 'https://webmail.example.org',
  redirectUriCount: 32,
  mobileClient: 'created',
  mobileClientId: 'bulwark-mobile',
  mobileRedirectUri: 'org.bulwarkmail.mobile:/auth/callback',
  stalwartScopes: ['urn:stalwart:oauth:scope:full'],
};

describe('oauthSetupSuccessMessage', () => {
  it('says that everyone has to sign in again (#1611)', () => {
    // Sessions from before can't renew their tokens, which otherwise looks
    // like something broke.
    expect(oauthSetupSuccessMessage(RESULT, t)).toMatch(/Everyone who is signed in has to sign in again\.$/);
    expect(oauthSetupSuccessMessage({ ...RESULT, action: 'updated', mobileClient: 'skipped', stalwartScopes: [] }, t))
      .toMatch(/has to sign in again/);
  });

  it('names the clients it set up', () => {
    const text = oauthSetupSuccessMessage(RESULT, t);
    expect(text).toContain('OAuth client created on Stalwart (https://mail.example.org).');
    expect(text).toContain('32 redirect URIs registered for https://webmail.example.org.');
    expect(text).toContain('Bulwark Mobile client created (bulwark-mobile, org.bulwarkmail.mobile:/auth/callback).');
    expect(text).not.toContain('Only a Stalwart superuser');
  });

  it('says where signing out returns to, when the setup registered it', () => {
    expect(oauthSetupSuccessMessage({ ...RESULT, postLogoutRedirectUri: 'https://webmail.example.org/login' }, t))
      .toContain('Signing out of SSO returns to https://webmail.example.org/login.');
    expect(oauthSetupSuccessMessage(RESULT, t)).not.toContain('Signing out');
  });

  it('says when the client got less than the full access the admin asked for', () => {
    const limited = {
      ...RESULT,
      stalwartScopes: ['urn:stalwart:oauth:scope:security', 'urn:stalwart:oauth:scope:settings'],
    };
    expect(oauthSetupSuccessMessage({ ...limited, fullAccessRequested: true }, t))
      .toContain('Only a Stalwart superuser can allow full access');
    // Security and settings are the default: nothing was refused (#1611).
    expect(oauthSetupSuccessMessage(limited, t)).not.toContain('Only a Stalwart superuser');
  });

  it('says when the setup turned off revoking tokens on sign-out (#1611)', () => {
    expect(oauthSetupSuccessMessage({ ...RESULT, revokeOnSignOutTurnedOff: true }, t))
      .toContain('Revoke tokens on sign-out is now off');
    expect(oauthSetupSuccessMessage(RESULT, t)).not.toContain('Revoke tokens');
  });
});
