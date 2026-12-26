// Xingyu v3 Offline-Ready IndexedDB Cache (inspired by Qushui)
// Stores chats and messages locally so reopening offline displays full history seamlessly.
(function (global) {
  const DB_NAME = 'xingyu_v3_cache';
  const DB_VERSION = 1;
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function idbGet(key) {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('kv', 'readonly');
        const req = tx.objectStore('kv').get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function idbSet(key, value) {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  global.xingyuIdbCache = {
    saveChats: (chats) => idbSet('chats', { updatedAt: Date.now(), chats }),
    loadChats: async () => (await idbGet('chats'))?.chats || null,
    saveChatMessages: (chatId, messages, roles) => idbSet(`chat:${chatId}`, { updatedAt: Date.now(), messages, roles }),
    loadChatMessages: async (chatId) => await idbGet(`chat:${chatId}`),
    saveRev: (rev) => idbSet('rev', Number(rev) || 0),
    loadRev: async () => Number(await idbGet('rev')) || 0,
  };
})(window);
