// store.js - the recordings, in the browser's own database on this device.
// A recording is saved in small parts while it runs, so a crash or an empty battery loses about a second.
'use strict';

const STORE = {
    db: null,

    async open() {
        const request = indexedDB.open('can-recorder', 1);
        request.onupgradeneeded = () => {
            request.result.createObjectStore('recordings', { keyPath: 'id', autoIncrement: true });
            request.result.createObjectStore('parts', { keyPath: ['recording', 'part'] });
        };
        STORE.db = await STORE.result(request);
    },

    result: request => new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    }),

    // Runs `work` as one step: it is saved completely or not at all
    change(work) {
        return new Promise((resolve, reject) => {
            const t = STORE.db.transaction(['recordings', 'parts'], 'readwrite', { durability: 'strict' });
            t.oncomplete = () => resolve();
            t.onabort = () => reject(t.error);
            work(t.objectStore('recordings'), t.objectStore('parts'));
        });
    },

    async add(info) { return STORE.result(STORE.db.transaction('recordings', 'readwrite').objectStore('recordings').add(info)); },
    save(info, part, text) {
        return STORE.change((recordings, parts) => {
            recordings.put(info);
            if (text) parts.put({ recording: info.id, part, text });
        });
    },
    remove(id) {
        return STORE.change((recordings, parts) => {
            recordings.delete(id);
            parts.delete(IDBKeyRange.bound([id], [id, []]));
        });
    },
    all() { return STORE.result(STORE.db.transaction('recordings').objectStore('recordings').getAll()); },
    async texts(id) {
        const parts = await STORE.result(STORE.db.transaction('parts').objectStore('parts').getAll(IDBKeyRange.bound([id], [id, []])));
        return parts.map(p => p.text);
    },
};
