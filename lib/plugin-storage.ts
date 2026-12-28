// IndexedDB storage for plugin/theme binary blobs (JS bundles, CSS, previews)

const DB_NAME = 'bulwark-plugins';
// Bumped to 3 to add the file-plugin store; existing stores are preserved.
const DB_VERSION = 3;
const STORE_PLUGINS = 'plugin-code';
const STORE_THEMES = 'theme-css';
const STORE_THEME_SKINS = 'theme-skin';
const STORE_PREVIEWS = 'previews';
const STORE_FILE_ACCESS_PLUGIN = 'file-plugin'

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_PLUGINS)) {
        db.createObjectStore(STORE_PLUGINS);
      }
      if (!db.objectStoreNames.contains(STORE_THEMES)) {
        db.createObjectStore(STORE_THEMES);
      }
      if (!db.objectStoreNames.contains(STORE_THEME_SKINS)) {
        db.createObjectStore(STORE_THEME_SKINS);
      }
      if (!db.objectStoreNames.contains(STORE_PREVIEWS)) {
        db.createObjectStore(STORE_PREVIEWS);
      }
      if (!db.objectStoreNames.contains(STORE_FILE_ACCESS_PLUGIN)) {
        db.createObjectStore(STORE_FILE_ACCESS_PLUGIN);
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      // Another tab bumping DB_VERSION needs every older connection gone
      // before its upgrade can run; close ours instead of blocking it.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    // Without this the open request never settles while an older tab keeps
    // the previous version open, and every caller (attachment upload, plugin
    // loading) hangs silently. (#840)
    request.onblocked = () =>
      reject(
        new Error(
          'Plugin storage database is blocked by another open tab. Close other Bulwark tabs and try again.',
        ),
      );
  });
}

/**
 * One change in a transaction of its own. It has failed once the transaction
 * is aborted, which a full disk does without an error event.
 */
async function write(storeName: string, change: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? new Error('The browser did not store the data'));
    };
    change(tx.objectStore(storeName));
  });
}

async function putItem(storeName: string, key: string, value: string | Blob | File): Promise<void> {
  await write(storeName, (store) => store.put(value, key));
}

async function getItem<T = string>(storeName: string, key: string): Promise<T | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const request = tx.objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
    tx.onabort = () => db.close();
  });
}

async function getKeys(storeName: string): Promise<string[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const request = tx.objectStore(storeName).getAllKeys();
    request.onsuccess = () => resolve((request.result ?? []).map(String));
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
    tx.onabort = () => db.close();
  });
}

async function deleteItem(storeName: string, key: string): Promise<void> {
  await write(storeName, (store) => store.delete(key));
}

async function clearItems(storeName: string): Promise<void> {
  await write(storeName, (store) => store.clear());
}

// ─── Public API ──────────────────────────────────────────────

export const pluginStorage = {
  // Plugin JS bundles
  async saveCode(pluginId: string, code: string): Promise<void> {
    await putItem(STORE_PLUGINS, pluginId, code);
  },
  async getCode(pluginId: string): Promise<string | null> {
    return getItem<string>(STORE_PLUGINS, pluginId);
  },
  /** Ids of the plugins with a stored bundle, without reading the bundles. */
  async codeIds(): Promise<string[]> {
    return getKeys(STORE_PLUGINS);
  },
  async deleteCode(pluginId: string): Promise<void> {
    await deleteItem(STORE_PLUGINS, pluginId);
  },

  // Theme CSS blobs
  async saveThemeCSS(themeId: string, css: string): Promise<void> {
    await putItem(STORE_THEMES, themeId, css);
  },
  async getThemeCSS(themeId: string): Promise<string | null> {
    return getItem<string>(STORE_THEMES, themeId);
  },
  async deleteThemeCSS(themeId: string): Promise<void> {
    await deleteItem(STORE_THEMES, themeId);
  },

  // Theme skin CSS - separate store so it can be present/absent independently
  // of the colour-token CSS (e.g. some v2 themes ship colours only).
  async saveThemeSkin(themeId: string, skin: string): Promise<void> {
    await putItem(STORE_THEME_SKINS, themeId, skin);
  },
  async getThemeSkin(themeId: string): Promise<string | null> {
    return getItem<string>(STORE_THEME_SKINS, themeId);
  },
  async deleteThemeSkin(themeId: string): Promise<void> {
    await deleteItem(STORE_THEME_SKINS, themeId);
  },

  // Preview images (stored as data URIs)
  async savePreview(id: string, dataUri: string): Promise<void> {
    await putItem(STORE_PREVIEWS, id, dataUri);
  },
  async deletePreview(id: string): Promise<void> {
    await deleteItem(STORE_PREVIEWS, id);
  },
};

/** Files too large to mail, by staged id: see fileStorage.holdFile. */
const heldFiles = new Map<string, File>();

/**
 * Used in host-api for plugins to access to raw data files
 * to modify them before they are uploaded.
 */
export const fileStorage = {
  /**
   * Stage the picked file itself, without the copy saveFile makes in the
   * browser's storage: a file of some gigabytes would fill it.
   */
  holdFile(fileId: string, file: File): void {
    heldFiles.set(fileId, file);
  },
  async saveFile(fileId: string, file: File): Promise<void> {
    await putItem(STORE_FILE_ACCESS_PLUGIN, fileId, file);
  },
  async getFile(fileId: string): Promise<File | null> {
    return heldFiles.get(fileId) ?? getItem<File>(STORE_FILE_ACCESS_PLUGIN, fileId);
  },
  async deleteFile(fileId: string): Promise<void> {
    if (heldFiles.delete(fileId)) return;
    await deleteItem(STORE_FILE_ACCESS_PLUGIN, fileId);
  },
  /** Drop every staged file, e.g. on sign-out. */
  async clearFiles(): Promise<void> {
    heldFiles.clear();
    await clearItems(STORE_FILE_ACCESS_PLUGIN);
  },
}