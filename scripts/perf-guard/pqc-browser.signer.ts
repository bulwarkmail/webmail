/**
 * The server's plugin signer (lib/admin/plugin-signing.ts) for
 * pqc-browser.spec.ts, bundled by esbuild for Node: what a privileged frame
 * checks in the browser is made here exactly as the server makes it. Keys go
 * to ADMIN_CONFIG_DIR, which the spec points at a temporary folder.
 */

export { getFrameKey, signStatementHybrid } from '@/lib/admin/plugin-signing';
export { statementText } from '@/lib/plugin-sandbox/bundle-statement';
