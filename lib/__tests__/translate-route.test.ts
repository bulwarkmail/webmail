import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({
      json: async () => data,
      status: init?.status ?? 200,
    }),
  },
}));

const getStalwartCredentials = vi.fn();
vi.mock('@/lib/stalwart/credentials', () => ({
  getStalwartCredentials: (...args: unknown[]) => getStalwartCredentials(...args),
}));

function mockRequest(body: unknown): unknown {
  return {
    json: async () => body,
    headers: { get: () => null },
    nextUrl: { searchParams: { get: () => null } },
  };
}

async function callRoute(body: unknown) {
  const { POST } = await import('@/app/api/translate/route');
  const res = (await POST(mockRequest(body) as Parameters<typeof POST>[0])) as unknown as {
    status: number;
    json: () => Promise<Record<string, unknown>>;
  };
  return { status: res.status, body: await res.json() };
}

describe('translate route authentication (#903)', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('returns 401 without a session and never contacts a backend', async () => {
    getStalwartCredentials.mockResolvedValue(null);

    const { status, body } = await callRoute({ text: 'Hallo Welt', target: 'en' });

    expect(status).toBe(401);
    expect(body).toEqual({ error: 'Not authenticated' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps validating the body once a session is present', async () => {
    process.env.LIBRETRANSLATE_URL = 'https://translate.corp.example';
    getStalwartCredentials.mockResolvedValue({ serverUrl: 'https://mail.example.com', authHeader: 'Basic x' });

    const { status } = await callRoute({ text: '   ', target: 'en' });
    delete process.env.LIBRETRANSLATE_URL;

    expect(status).toBe(400);
  });

  it('translates through the administrator\'s LibreTranslate for an authenticated caller', async () => {
    process.env.LIBRETRANSLATE_URL = 'https://translate.corp.example';
    getStalwartCredentials.mockResolvedValue({ serverUrl: 'https://mail.example.com', authHeader: 'Basic x' });
    fetchSpy.mockResolvedValue(Response.json({ translatedText: 'Hello world' }));

    const { status, body } = await callRoute({ text: 'Hallo Welt', target: 'en', source: 'de' });
    delete process.env.LIBRETRANSLATE_URL;

    expect(status).toBe(200);
    expect(body.translatedText).toBe('Hello world');
    expect(fetchSpy).toHaveBeenCalled();
  });
});

describe('translate route provider and limits', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let user = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchSpy = vi.spyOn(globalThis, 'fetch');
    getStalwartCredentials.mockResolvedValue({ serverUrl: 'https://mail.example.com', authHeader: 'Basic x', username: `user${user++}@example.com` });
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    delete process.env.TRANSLATION_PROVIDER;
    delete process.env.LIBRETRANSLATE_URL;
  });

  function calledHosts(): string[] {
    return fetchSpy.mock.calls.map((c: unknown[]) => new URL(String(c[0])).host);
  }

  it('uses the administrator\'s provider, not the one the plugin names', async () => {
    process.env.TRANSLATION_PROVIDER = 'libretranslate';
    process.env.LIBRETRANSLATE_URL = 'https://translate.corp.example';
    fetchSpy.mockResolvedValue(Response.json({ translatedText: 'Hello world' }));

    const { status, body } = await callRoute({ text: 'Hallo Welt', target: 'en', provider: 'mymemory' });

    expect(status).toBe(200);
    expect(body.provider).toBe('libretranslate');
    expect(calledHosts()).toEqual(['translate.corp.example']);
  });

  it('picks the admin\'s LibreTranslate when the caller names no provider', async () => {
    process.env.LIBRETRANSLATE_URL = 'https://translate.corp.example';
    fetchSpy.mockResolvedValue(Response.json({ translatedText: 'Hello world' }));

    await callRoute({ text: 'Hallo Welt', target: 'en' });

    expect(calledHosts()).toEqual(['translate.corp.example']);
  });

  // MyMemory, the public service this route used when nothing was set up,
  // is gone: the user's consent names the service the administrator set up.
  it.each([
    ['nothing is set up', {}, undefined],
    ['nothing is set up and an old plugin asks for MyMemory', {}, 'mymemory'],
    ['the administrator still names MyMemory', { TRANSLATION_PROVIDER: 'mymemory' }, undefined],
    ['MyMemory is named next to a LibreTranslate', { TRANSLATION_PROVIDER: 'mymemory', LIBRETRANSLATE_URL: 'https://translate.corp.example' }, 'mymemory'],
  ])('sends nothing anywhere and answers not_configured when %s', async (_label, env, provider) => {
    Object.assign(process.env, env);

    const { status, body } = await callRoute({ text: 'Hallo Welt', target: 'en', ...(provider ? { provider } : {}) });

    expect(status).toBe(503);
    expect(body.code).toBe('not_configured');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('says on GET that nothing is set up', async () => {
    const { GET } = await import('@/app/api/translate/route');
    const res = (await GET(mockRequest(undefined) as Parameters<typeof GET>[0])) as unknown as { json: () => Promise<Record<string, unknown>> };
    expect(await res.json()).toEqual({ provider: null, languages: [] });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('answers not_configured when translation is off', async () => {
    process.env.TRANSLATION_PROVIDER = 'off';

    const { status, body } = await callRoute({ text: 'Hallo Welt', target: 'en', provider: 'mymemory' });

    expect(status).toBe(503);
    expect(body.code).toBe('not_configured');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('answers not_configured for LibreTranslate without its address', async () => {
    process.env.TRANSLATION_PROVIDER = 'libretranslate';

    const { status, body } = await callRoute({ text: 'Hallo Welt', target: 'en' });

    expect(status).toBe(503);
    expect(body.code).toBe('not_configured');
  });

  it('limits each user to 30 translations a minute', async () => {
    process.env.LIBRETRANSLATE_URL = 'https://translate.corp.example';
    fetchSpy.mockImplementation(async () => Response.json({ translatedText: 'Hello' }));

    for (let i = 0; i < 30; i++) {
      expect((await callRoute({ text: 'Hallo', target: 'en' })).status).toBe(200);
    }
    const { status, body } = await callRoute({ text: 'Hallo', target: 'en' });

    expect(status).toBe(429);
    expect(body.code).toBe('rate_limited');
    expect(fetchSpy).toHaveBeenCalledTimes(30);

    // Another user still gets through.
    getStalwartCredentials.mockResolvedValue({ serverUrl: 'https://mail.example.com', authHeader: 'Basic y', username: `user${user++}@example.com` });
    expect((await callRoute({ text: 'Hallo', target: 'en' })).status).toBe(200);
  });

  it('says on GET which provider it uses and its languages', async () => {
    const { GET } = await import('@/app/api/translate/route');
    const { resetTranslateLanguageCache } = await import('@/lib/translate-language-cache');
    resetTranslateLanguageCache();
    process.env.LIBRETRANSLATE_URL = 'https://translate.corp.example';
    fetchSpy.mockResolvedValue(Response.json([{ code: 'de' }, { code: 'en' }]));

    const res = (await GET(mockRequest(undefined) as Parameters<typeof GET>[0])) as unknown as { json: () => Promise<Record<string, unknown>> };

    expect(await res.json()).toEqual({ provider: 'libretranslate', languages: ['de', 'en'] });
    expect(String(fetchSpy.mock.calls[0][0])).toBe('https://translate.corp.example/languages');

    process.env.TRANSLATION_PROVIDER = 'off';
    const off = (await GET(mockRequest(undefined) as Parameters<typeof GET>[0])) as unknown as { json: () => Promise<Record<string, unknown>> };
    expect(await off.json()).toEqual({ provider: null, languages: [] });
  });
});
