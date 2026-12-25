/**
 * @vitest-environment node
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { probeJmapServer } from '@/lib/setup/jmap-probe';

// What the wizard says about a server has to match what the first sign-in
// does there: `bulwark setup` took a 401 for a mail server and the wizard
// warned about the same one.

let server: Server | undefined;
afterEach(async () => { await new Promise((resolve) => (server ? server.close(resolve) : resolve(null))); server = undefined; });

async function serve(answers: Record<string, (res: ServerResponse) => void>): Promise<string> {
  server = createServer((req, res) => {
    const answer = answers[req.url!];
    if (answer) answer(res);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
const unauthorized = (type: string) => (res: ServerResponse) => { res.writeHead(401, { 'content-type': type, 'www-authenticate': 'Bearer' }).end('{}'); };
const discovery = (scopes: string[]) => (res: ServerResponse) => {
  res.writeHead(200, { 'content-type': 'application/json' })
    .end(JSON.stringify({ issuer: 'https://m.example.com', token_endpoint: 'https://m.example.com/auth/token', scopes_supported: scopes }));
};

describe('probeJmapServer', () => {
  it('takes a server that asks for a login for a mail server', async () => {
    const url = await serve({
      '/.well-known/jmap': (res) => { res.writeHead(307, { location: '/jmap/session' }).end(); },
      '/jmap/session': unauthorized('application/problem+json'),
    });
    expect(await probeJmapServer(url)).toEqual({ status: 'jmap_detected' });
  });

  it('tells a web server\'s password prompt from the mail server\'s', async () => {
    const page = unauthorized('text/html');
    const url = await serve({ '/.well-known/jmap': page, '/jmap/session': page, '/jmap': page });
    expect(await probeJmapServer(url)).toMatchObject({ status: 'login_in_front' });
  });

  it('does not take every refusal for a mail server', async () => {
    const refused = (res: ServerResponse) => { res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}'); };
    const url = await serve({ '/.well-known/jmap': refused, '/jmap/session': refused, '/jmap': refused });
    expect(await probeJmapServer(url)).toMatchObject({ status: 'reachable_no_jmap' });
  });

  it('names a Stalwart that sign-in refuses, before the sign-in', async () => {
    const login = unauthorized('application/problem+json');
    const old = await serve({ '/.well-known/jmap': login, '/.well-known/oauth-authorization-server': discovery(['openid']) });
    expect(await probeJmapServer(old)).toEqual({ status: 'too_old' });
    await new Promise((resolve) => server!.close(resolve));
    const current = await serve({ '/.well-known/jmap': login, '/.well-known/oauth-authorization-server': discovery(['openid', 'urn:stalwart:oauth:scope:full']) });
    expect(await probeJmapServer(current)).toMatchObject({ status: 'jmap_detected' });
  });

  it('knows a web site is no mail server', async () => {
    const url = await serve({ '/.well-known/jmap': (res) => { res.writeHead(200, { 'content-type': 'text/html' }).end('<html>hello</html>'); } });
    expect(await probeJmapServer(url)).toMatchObject({ status: 'reachable_no_jmap' });
  });

  it('asks a server that does not answer once, not once per path', async () => {
    let asked = 0;
    const hang = () => { asked += 1; };
    const url = await serve({ '/.well-known/jmap': hang, '/jmap/session': hang, '/jmap': hang, '/': hang });
    expect(await probeJmapServer(url)).toMatchObject({ status: 'unreachable', reason: 'timeout' });
    expect(asked).toBe(1);
    server!.closeAllConnections();
  }, 10_000);
});
