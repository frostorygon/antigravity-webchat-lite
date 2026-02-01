const Database = require('better-sqlite3');
const path = require('path');
const os = require('os');

const STATE_DB_PATH = path.join(os.homedir(), 'AppData/Roaming/Antigravity/User/globalStorage/state.vscdb');

let cachedCredentials = null;

function getCredentials() {
    if (cachedCredentials) return cachedCredentials;
    try {
        if (!require('fs').existsSync(STATE_DB_PATH)) {
            return null;
        }
        const db = new Database(STATE_DB_PATH, { readonly: true });
        const row = db.prepare("SELECT value FROM ItemTable WHERE key = 'antigravityAuthStatus'").get();
        db.close();
        if (row?.value) {
            cachedCredentials = JSON.parse(row.value);
            return cachedCredentials;
        }
    } catch (e) {
        // console.error('Failed to load credentials:', e.message);
    }
    return null;
}

function clearCache() {
    cachedCredentials = null;
}

module.exports = {
    getCredentials,
    clearCache
};
