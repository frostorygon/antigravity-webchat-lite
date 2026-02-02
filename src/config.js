const path = require('path');
const fs = require('fs');

// Load environment variables from .env file
const envPath = path.join(__dirname, '../.env');
if (fs.existsSync(envPath)) {
    fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
        const [key, ...val] = line.split('=');
        if (key && !key.startsWith('#')) {
            process.env[key.trim()] = val.join('=').trim();
        }
    });
}

module.exports = {
    PORT: process.env.PORT || 3000,
    CSRF_TOKEN: process.env.CSRF_TOKEN || '',
    CONVERSATION_ID: process.env.CONVERSATION_ID || '',
};
