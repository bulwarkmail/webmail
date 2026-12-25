import { createHash } from 'node:crypto';
import { pluginDocs } from '../../extension-store';

export const VIDEO_PLUGIN = {
  id: 'video-embed', name: 'Video', version: '1.0.0', author: 'a', description: '', type: 'hook',
  permissions: [], entrypoint: 'index.js', enabled: true, installedAt: 'x', updatedAt: 'x',
};

/**
 * What an install writes: the bundle, its signatures made with the
 * deployment's keys, and the registry entry. The CSP takes the frame origins
 * only from a verified statement (frameOriginsSigned). Nothing announces the
 * change, as savePlugin would.
 */
export async function writeInstalled(frameOrigins: string[]) {
  const { signForInstall, storeSignatures } = await import('../../plugin-bundle-signatures');
  const code = `module.exports = ${JSON.stringify(frameOrigins)};`;
  const entry = { ...VIDEO_PLUGIN, frameOrigins, bundleHash: createHash('sha256').update(code).digest('hex') };
  await pluginDocs().put(`${VIDEO_PLUGIN.id}.js`, code);
  await storeSignatures(VIDEO_PLUGIN.id, await signForInstall(entry, code));
  await pluginDocs().put('registry.json', JSON.stringify({ plugins: [entry] }));
}
