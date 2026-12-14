import type { SharedAccount } from '@/lib/jmap/types';
import type { SieveScript, SieveCapabilities } from '@/lib/jmap/core/sieve';
import { demoSharedAccounts } from './demo-data';
import { generateDemoId } from './demo-utils';
import { DemoDomain } from './demo-domain';

export class DemoSieve extends DemoDomain {
  // ── Sieve / Filters ──────────────────────────────────────────

  getSharedAccounts(): SharedAccount[] {
    return demoSharedAccounts(this.host.profile);
  }

  getSieveAccountId(): string { return this.data.accountId; }

  getSieveAccounts(): { id: string; name: string; isPrimary: boolean }[] {
    return this.host.api.getSharedAccounts()
      .filter((a) => a.isPrimary || a.capabilities.sieve)
      .map(({ id, name, isPrimary }) => ({ id, name, isPrimary }));
  }

  getSieveCapabilities(_accountId?: string): SieveCapabilities | null {
    return { ...this.data.sieveCapabilities };
  }

  async getSieveScripts(_accountId?: string): Promise<SieveScript[]> { return [...this.data.sieveScripts]; }

  async getSieveScriptContent(blobId: string, _accountId?: string): Promise<string> {
    return this.data.sieveContent[blobId] ?? '';
  }

  async createSieveScript(name: string, content: string, activate?: boolean, _accountId?: string): Promise<SieveScript> {
    const blobId = generateDemoId('sieve-blob');
    const script: SieveScript = { id: generateDemoId('sieve'), name, blobId, isActive: activate ?? false };
    this.data.sieveScripts.push(script);
    this.data.sieveContent[blobId] = content;
    if (activate) {
      for (const s of this.data.sieveScripts) {
        if (s.id !== script.id) s.isActive = false;
      }
    }
    return script;
  }

  async updateSieveScript(scriptId: string, content: string, activate?: boolean, _accountId?: string): Promise<void> {
    const script = this.data.sieveScripts.find(s => s.id === scriptId);
    if (!script) return;
    const blobId = generateDemoId('sieve-blob');
    this.data.sieveContent[blobId] = content;
    script.blobId = blobId;
    if (activate !== undefined) {
      script.isActive = activate;
      if (activate) {
        for (const s of this.data.sieveScripts) {
          if (s.id !== scriptId) s.isActive = false;
        }
      }
    }
  }

  async deleteSieveScript(scriptId: string, _accountId?: string): Promise<void> {
    this.data.sieveScripts = this.data.sieveScripts.filter(s => s.id !== scriptId);
  }

  async activateSieveScript(scriptId: string, _accountId?: string): Promise<void> {
    for (const s of this.data.sieveScripts) s.isActive = s.id === scriptId;
  }

  async deactivateSieveScript(_accountId?: string): Promise<void> {
    for (const s of this.data.sieveScripts) s.isActive = false;
  }

  async validateSieveScript(_content?: string, _accountId?: string): Promise<{ isValid: boolean; errors?: string[] }> {
    return { isValid: true };
  }
}
