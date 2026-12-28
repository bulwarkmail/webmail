// @vitest-environment node
import { createServer, type RequestListener, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkExtensionDirectoryUrl, fetchFromDirectory } from '../directory-url';

// The server fetches the extension directory's JSON on an admin session's
// behalf and hands it back, so a directory URL on an internal address would
// read internal services for that session.

const servers: Server[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

/** A server on this computer, so on a private address. */
async function serve(answer: RequestListener): Promise<string> {
  const server = createServer(answer);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

describe('checkExtensionDirectoryUrl', () => {
  it('refuses private, loopback and local addresses', async () => {
    for (const url of ['http://127.0.0.1:3000', 'http://10.0.0.5', 'https://192.168.1.10/', 'http://[::1]/', 'http://localhost:8080', 'http://admin.localhost']) {
      expect(await checkExtensionDirectoryUrl(url), url).toMatch(/private address|this host/);
    }
  });

  it('accepts a public address and an empty value', async () => {
    expect(await checkExtensionDirectoryUrl('https://203.0.113.5/')).toBeNull();
    expect(await checkExtensionDirectoryUrl('')).toBeNull();
    expect(await checkExtensionDirectoryUrl(undefined)).toBeNull();
  });

  it('refuses other schemes and embedded credentials', async () => {
    expect(await checkExtensionDirectoryUrl('ftp://203.0.113.5/')).toMatch(/http\(s\)/);
    expect(await checkExtensionDirectoryUrl('https://user:pw@203.0.113.5/')).toMatch(/credentials/);
    expect(await checkExtensionDirectoryUrl('not a url')).toMatch(/valid URL/);
  });

  it('lets the operator allow a directory on their own network', async () => {
    vi.stubEnv('EXTENSION_DIRECTORY_ALLOW_PRIVATE', 'true');
    expect(await checkExtensionDirectoryUrl('http://10.0.0.5:3000')).toBeNull();
  });
});

describe('fetchFromDirectory', () => {
  it('asks no private address, and says how to allow one', async () => {
    let asked = 0;
    const url = await serve((_req, res) => { asked += 1; res.end('{}'); });
    vi.stubEnv('EXTENSION_DIRECTORY_URL', undefined);
    await expect(fetchFromDirectory(`${url}/api/v2/extensions`)).rejects.toThrow(/private address.*EXTENSION_DIRECTORY_ALLOW_PRIVATE=true/);
    expect(asked).toBe(0);
  });

  it('asks a private directory the operator allowed, and follows it', async () => {
    const other = await serve((_req, res) => { res.end('moved here'); });
    const url = await serve((_req, res) => { res.writeHead(302, { location: other }).end(); });
    vi.stubEnv('EXTENSION_DIRECTORY_URL', undefined);
    vi.stubEnv('EXTENSION_DIRECTORY_ALLOW_PRIVATE', 'true');
    expect(await (await fetchFromDirectory(url)).text()).toBe('moved here');
  });

  it('asks a private directory named in the environment, but does not follow it to another private one', async () => {
    let asked = 0;
    const other = await serve((_req, res) => { asked += 1; res.end('internal'); });
    const url = await serve((req, res) => {
      if (req.url === '/away') res.writeHead(302, { location: other }).end();
      else if (req.url === '/updates') res.writeHead(308, { location: '/api/updates' }).end();
      else req.pipe(res);
    });
    vi.stubEnv('EXTENSION_DIRECTORY_URL', `${url}/`);
    // A redirect that keeps the method keeps the body too.
    expect(await (await fetchFromDirectory(`${url}/updates`, { method: 'POST', body: 'installed' })).text()).toBe('installed');
    await expect(fetchFromDirectory(`${url}/away`)).rejects.toThrow(/private address/);
    expect(asked).toBe(0);
  });
});
