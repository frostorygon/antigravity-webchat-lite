const path = require('path');
const fs = require('fs');

const HISTORY_FILE = path.join(__dirname, '../history.json');

function loadHistory() {
    try {
        if (fs.existsSync(HISTORY_FILE)) {
            return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
        }
    } catch (e) { }
    return [];
}

function saveMessage(role, text, thought = null) {
    const history = loadHistory();
    const entry = { role, text, timestamp: Date.now() };
    if (thought) entry.thought = thought;
    history.push(entry);
    // Keep last 100 messages
    const trimmed = history.slice(-100);
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(trimmed, null, 2));
}

module.exports = {
    loadHistory,
    saveMessage
};
