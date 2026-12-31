/** What a stubbed client needs for drafts: every version is the one meant, and goes through its deleteEmail. */
export const draftMethods = (deleteEmail: unknown) => ({
  isDraftVersion: async () => true,
  draftBlobIdOf: async (id: string) => `blob-${id}`,
  removeDraftVersion: async (id: string, accountId?: string) => {
    await (deleteEmail as (id: string, accountId?: string) => Promise<unknown>)(id, accountId);
    return true;
  },
});
