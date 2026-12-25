import { expect, it } from 'vitest';
import { isPublicDemoHost } from '@/lib/demo/public-demo';

// Someone's own instance with demo data is installed already.
it('knows the public demo by its host name', () => {
  for (const host of ['demo.bulwarkmail.org', 'Demo.BulwarkMail.org', 'token.demo.bulwarkmail.org']) expect(isPublicDemoHost(host)).toBe(true);
  for (const host of ['localhost', 'mail.example.com', 'demo.example.com', 'bulwarkmail.org', 'demo.bulwarkmail.org.example.com', 'notdemo.bulwarkmail.org']) {
    expect(isPublicDemoHost(host)).toBe(false);
  }
});
