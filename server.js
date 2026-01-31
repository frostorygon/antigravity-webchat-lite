const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http2 = require('http2');
const tls = require('tls');
const { execSync } = require('child_process');

// Load environment variables from .env file
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
    fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
        const [key, ...val] = line.split('=');
        if (key && !key.startsWith('#')) {
            process.env[key.trim()] = val.join('=').trim();
        }
    });
}

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static('public'));

const STATE_DB_PATH = path.join(os.homedir(), 'AppData/Roaming/Antigravity/User/globalStorage/state.vscdb');

// Loaded from .env file
let csrfToken = process.env.CSRF_TOKEN || '';
const CONVERSATION_ID = process.env.CONVERSATION_ID || '';

// ========== Credentials ==========
let cachedCredentials = null;

function getCredentials() {
    if (cachedCredentials) return cachedCredentials;
    try {
        const db = new Database(STATE_DB_PATH, { readonly: true });
        const row = db.prepare("SELECT value FROM ItemTable WHERE key = 'antigravityAuthStatus'").get();
        db.close();
        if (row?.value) {
            cachedCredentials = JSON.parse(row.value);
            return cachedCredentials;
        }
    } catch (e) { }
    return null;
}

// ========== Simple JSON History ==========
const HISTORY_FILE = path.join(__dirname, 'history.json');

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

// ========== Port Detection ==========
function detectGrpcPorts() {
    try {
        const netstat = execSync('netstat -ano 2>nul').toString();
        const ports = [];
        const matches = netstat.matchAll(/127\.0\.0\.1:(5\d{4}|6[0-3]\d{3})\s+.*LISTENING/g);
        for (const match of matches) {
            ports.push(parseInt(match[1]));
        }
        return ports.sort((a, b) => b - a);
    } catch (e) {
        return [59922];
    }
}

// ========== Protobuf Encoding ==========
function encodeVarint(value) {
    const bytes = [];
    while (value > 127) {
        bytes.push((value & 0x7f) | 0x80);
        value >>= 7;
    }
    bytes.push(value & 0x7f);
    return Buffer.from(bytes);
}

function encodeString(fieldNumber, value) {
    const bytes = Buffer.from(value, 'utf8');
    const header = Buffer.from([(fieldNumber << 3) | 2]);
    return Buffer.concat([header, encodeVarint(bytes.length), bytes]);
}

function encodeNestedMessage(fieldNumber, innerContent) {
    const header = Buffer.from([(fieldNumber << 3) | 2]);
    return Buffer.concat([header, encodeVarint(innerContent.length), innerContent]);
}

function buildPayload(conversationId, messageText, oauthToken) {
    const parts = [];
    parts.push(encodeString(1, conversationId));
    const field2Inner = encodeString(1, messageText);
    parts.push(encodeNestedMessage(2, field2Inner));

    const innerField1 = encodeString(1, 'antigravity');
    const innerField3 = encodeString(3, oauthToken);
    const innerField4 = encodeString(4, 'en');
    const innerField7 = encodeString(7, '1.15.8');
    const innerField12 = encodeString(12, 'antigravity');
    const field3Inner = Buffer.concat([innerField1, innerField3, innerField4, innerField7, innerField12]);
    parts.push(encodeNestedMessage(3, field3Inner));

    const optionsBytes = Buffer.from([
        0x0a, 0x22, 0x12, 0x04, 0x20, 0x01, 0x70, 0x01,
        0x6a, 0x0b, 0x42, 0x04, 0x1a, 0x02, 0x30, 0x03,
        0x8a, 0x02, 0x02, 0x08, 0x02, 0x7a, 0x03, 0x08,
        0xf4, 0x07, 0xaa, 0x01, 0x02, 0x08, 0x01, 0x82,
        0x02, 0x02, 0x08, 0x01, 0x3a, 0x02, 0x08, 0x01
    ]);
    parts.push(encodeNestedMessage(5, optionsBytes));
    parts.push(Buffer.from([0x58, 0x01]));

    return Buffer.concat(parts);
}

function buildSubscriptionPayload(conversationId) {
    const parts = [];
    parts.push(Buffer.from([0x08, 0x01]));
    parts.push(encodeString(2, conversationId));
    parts.push(encodeString(3, 'chat-client-trajectories'));
    return Buffer.concat(parts);
}

// ========== HTTP/2 Requests ==========
function makeProtoRequest(method, payload, port) {
    return new Promise((resolve, reject) => {
        const session = http2.connect(`https://127.0.0.1:${port}`, {
            rejectUnauthorized: false,
            secureContext: tls.createSecureContext({ minVersion: 'TLSv1.2' }),
        });

        session.on('error', (err) => reject(err));

        const headers = {
            ':method': 'POST',
            ':path': `/exa.language_server_pb.LanguageServerService/${method}`,
            ':scheme': 'https',
            ':authority': `127.0.0.1:${port}`,
            'content-type': 'application/proto',
            'accept': '*/*',
            'origin': 'vscode-file://vscode-app',
            'accept-language': 'en-US',
            'connect-protocol-version': '1',
            'x-codeium-csrf-token': csrfToken,
            'content-length': payload.length.toString(),
        };

        const req = session.request(headers);
        const chunks = [];
        let responseHeaders = null;

        const timeout = setTimeout(() => {
            session.close();
            resolve({ status: responseHeaders?.[':status'], headers: responseHeaders, data: Buffer.concat(chunks) });
        }, 30000);

        req.on('response', (hdrs) => { responseHeaders = hdrs; });
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            clearTimeout(timeout);
            session.close();
            resolve({ status: responseHeaders?.[':status'], headers: responseHeaders, data: Buffer.concat(chunks) });
        });
        req.on('error', (err) => { clearTimeout(timeout); session.close(); reject(err); });

        req.write(payload);
        req.end();
    });
}

function makeJsonRequest(method, jsonPayload, port) {
    return new Promise((resolve, reject) => {
        const session = http2.connect(`https://127.0.0.1:${port}`, {
            rejectUnauthorized: false,
            secureContext: tls.createSecureContext({ minVersion: 'TLSv1.2' }),
        });

        session.on('error', (err) => reject(err));
        const body = JSON.stringify(jsonPayload);

        const headers = {
            ':method': 'POST',
            ':path': `/exa.language_server_pb.LanguageServerService/${method}`,
            ':scheme': 'https',
            ':authority': `127.0.0.1:${port}`,
            'content-type': 'application/json',
            'accept': '*/*',
            'origin': 'vscode-file://vscode-app',
            'connect-protocol-version': '1',
            'x-codeium-csrf-token': csrfToken,
            'content-length': Buffer.byteLength(body).toString(),
        };

        const req = session.request(headers);
        const chunks = [];
        let responseHeaders = null;

        req.on('response', (hdrs) => { responseHeaders = hdrs; });
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            session.close();
            resolve({ status: responseHeaders?.[':status'], data: Buffer.concat(chunks) });
        });
        req.on('error', (err) => { session.close(); reject(err); });

        req.write(body);
        req.end();
    });
}

async function findActiveGrpcPort() {
    const ports = detectGrpcPorts();
    const creds = getCredentials();

    for (const port of ports) {
        try {
            const result = await makeJsonRequest('GetCommandModelConfigs', {
                metadata: { ideName: 'antigravity', apiKey: creds?.apiKey || '', locale: 'en', ideVersion: '1.15.8', extensionName: 'antigravity' }
            }, port);
            if (result.status === 200) return { port, working: true };
        } catch (e) { }
    }
    return null;
}

// ========== Streaming Request ==========
function makeStreamingRequest(method, payload, port, onData, onEnd, onError, userMessage = '') {
    const session = http2.connect(`https://127.0.0.1:${port}`, {
        rejectUnauthorized: false,
        secureContext: tls.createSecureContext({ minVersion: 'TLSv1.2' }),
    });

    session.on('error', (err) => onError && onError(err));

    const headers = {
        ':method': 'POST',
        ':path': `/exa.language_server_pb.LanguageServerService/${method}`,
        ':scheme': 'https',
        ':authority': `127.0.0.1:${port}`,
        'content-type': 'application/connect+proto',
        'accept': '*/*',
        'origin': 'vscode-file://vscode-app',
        'accept-language': 'en-US',
        'connect-protocol-version': '1',
        'x-codeium-csrf-token': csrfToken,
    };

    const req = session.request(headers);
    let buffer = Buffer.alloc(0);
    let userMsgPos = -1;
    let baselinePos = -1;
    let lastSentText = '';
    let thoughtSentForThisTurn = false;  // Track if we've sent thought for THIS turn
    let userMessageSeen = false;  // Track if we've seen our user message yet


    req.on('data', chunk => {
        // NOTE: Thought extraction disabled - gRPC re-broadcasts entire conversation history
        // in every response, making position-based correlation impossible. The same thought
        // patterns appear multiple times at different positions, preventing accurate alignment.
        // Future work: Implement proper protobuf Field 17 parsing for structured thought data.

        buffer = Buffer.concat([buffer, chunk]);

        if (userMsgPos < 0 && userMessage) {
            const str = buffer.toString('utf8');
            const foundPos = str.lastIndexOf(userMessage);
            if (foundPos > 0) {
                const epEnd = str.indexOf('</EPHEMERAL_MESSAGE>', foundPos);
                userMsgPos = epEnd > 0 ? epEnd + 20 : foundPos + userMessage.length;
                baselinePos = buffer.length;
                userMessageSeen = true;  // Mark that we've seen the user message
            }
        }

        if (userMsgPos < 0) return;

        const str = buffer.toString('utf8');
        const newContent = str.substring(baselinePos);
        if (newContent.length < 100) return;

        const epEndTag = '</EPHEMERAL_MESSAGE>';
        const epEnd = newContent.indexOf(epEndTag);
        if (epEnd < 0) return;

        const afterEp = newContent.substring(epEnd + epEndTag.length, epEnd + 5000);


        // NOTE: Thought extraction disabled - buffer re-broadcast makes accurate correlation impossible
        // The gRPC stream re-broadcasts entire conversation history, so "new content" still contains
        // thoughts from older turns that appear earlier in the protobuf sequence.
        // TODO: Implement proper Field 17 protobuf parsing for thought association



        // ===== Delta streaming DISABLED =====
        // The delta extraction was picking up garbage from the buffer (e.g., "Test successful!").
        // Disabling until a proper streaming strategy is implemented.
        // For now, only the final clean response from extractAllResponses is used.
        // TODO: Re-enable with proper protobuf field parsing for real-time streaming

    });

    req.on('end', () => {
        // Save the buffer for history persistence
        fs.writeFileSync(path.join(__dirname, 'full_stream.bin'), buffer);

        // Debug: log extraction state
        console.log('[DEBUG] Stream ended, buffer size:', buffer.length, 'baselinePos:', baselinePos);

        // ===== EXTRACT RESPONSE =====
        const responses = extractAllResponses(buffer, userMessage);
        console.log('[DEBUG] extractAllResponses returned', responses.length, 'responses');

        // CHANGED: Instead of using buffer positions (affected by UTF-8 encoding),
        // find responses by their position in the decoded string AFTER the user message
        const str = buffer.toString('utf8');
        const userMsgPos = str.lastIndexOf(userMessage);

        // Find the LAST response after user message (closest to END of buffer)
        // New AI responses are appended at the end, old ones are from re-broadcast
        let newResponse = null;
        let bestStringPos = -1;
        for (const r of responses) {
            const respStringPos = str.lastIndexOf(r.text);  // Find latest occurrence
            if (respStringPos > userMsgPos && respStringPos > bestStringPos) {
                bestStringPos = respStringPos;
                newResponse = r;
            }
        }
        console.log('[DEBUG] Selected response at string pos:', bestStringPos, 'text:', newResponse?.text?.substring(0, 20));

        // ===== EXTRACT THOUGHT (search near response position) =====
        // Thoughts appear AFTER the response in protobuf (z. response followed by zu thought)
        // Note: 'str' was already declared above when finding responses

        let extractedThought = '';
        if (newResponse && newResponse.text) {
            // Find the response TEXT position in STRING (not buffer byte pos - UTF-8 causes offset)
            const respTextPos = str.lastIndexOf(newResponse.text);
            if (respTextPos > 0) {
                // Search 500 char window after the response text
                const thoughtWindow = str.substring(respTextPos, respTextPos + 500);
                console.log('[DEBUG] Response text at string pos:', respTextPos);

                const thoughtPatterns = [
                    /The user (is|was|asked|wants|just|said|needs|simply)[^.]{10,150}\./i,
                    /This is (just|a simple|casual|a trivial|an? )[^.]{10,100}\./i,
                ];

                for (const pattern of thoughtPatterns) {
                    const match = pattern.exec(thoughtWindow);
                    if (match && match[0].length > 20) {
                        extractedThought = match[0].trim();
                        extractedThought = extractedThought.replace(/[\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();
                        console.log('[DEBUG] Found thought:', extractedThought.substring(0, 60));
                        break;
                    }
                }
            }
        }

        // Send thought if found
        if (extractedThought) {
            onData && onData({ type: 'thought', text: extractedThought });
        }

        // Send response
        if (newResponse && newResponse.text) {
            console.log('[DEBUG] Sending response:', newResponse.text.substring(0, 50));
            onData && onData({ type: 'response', text: newResponse.text });
        } else {
            console.log('[DEBUG] No response found! Responses:', responses.map(r => ({ pos: r.pos, text: r.text.substring(0, 30) })).slice(0, 3));
        }

        session.close();
        onEnd && onEnd();
    });


    req.on('error', (err) => {
        session.close();
        onError && onError(err);
    });

    const frameHeader = Buffer.alloc(5);
    frameHeader[0] = 0x00;
    frameHeader.writeUInt32BE(payload.length, 1);
    const framedPayload = Buffer.concat([frameHeader, payload]);

    req.write(framedPayload);
    req.end();

    return { session, req };
}

// ========== Extraction ==========
function extractAllResponses(buffer, userMessage = '') {
    const responses = [];
    const emojiResponses = []; // High priority - emoji responses
    const seen = new Set();
    const str = buffer.toString('utf8');

    // Start from 50% of buffer by default (most AI responses are in the latter half)
    let startPos = Math.floor(buffer.length * 0.50);
    let endPos = buffer.length;  // Always scan to end of buffer

    if (userMessage) {
        // Find the user message in the buffer
        const userReqPattern = '<USER_REQUEST>\n' + userMessage;
        let userPos = str.lastIndexOf(userReqPattern);
        if (userPos < 0) userPos = str.lastIndexOf(userMessage);
        else userPos = userPos + userReqPattern.length;

        if (userPos > 0) {
            // Start searching from after the user message metadata
            const metaEnd = str.indexOf('</ADDITIONAL_METADATA>', userPos);
            if (metaEnd > 0) {
                startPos = metaEnd + 22;
            } else {
                startPos = userPos + userMessage.length;
            }
            // DO NOT limit endPos - scan the entire rest of the buffer
            // The AI response can appear anywhere after the user message
        }
    }
    console.log('[DEBUG extractAllResponses] startPos:', startPos, 'endPos:', endPos, 'bufLen:', buffer.length);

    // AGGRESSIVE thinking patterns to filter
    const thinkingPatterns = [
        /^The user (is|was|asked|wants|just|said|still)/i,
        /^This is (a |the |casual|simple)/i,
        /^I (should|need|will|'ll|'ve|am )/i,
        /^Let me /i,
        /^Looking at /i,
        /^notify_user/i,
        /^task_boundary/i,
        /no task/i,
        /no tools needed/i,
        /tool call/i,
        /EPHEMERAL|METADATA|CodeContent/i,
        /browser_subagent/i,
        /^[a-f0-9]{8,}/i,  // UUIDs/hex
    ];

    // ===== SCAN: Field 15 (0x7a) encoded strings =====
    for (let i = startPos; i < endPos - 20 && i < buffer.length - 20; i++) {
        if (buffer[i] === 0x7a) {
            let len = 0, shift = 0, j = i + 1;
            while (j < buffer.length && j < i + 6 && (buffer[j] & 0x80)) {
                len |= (buffer[j] & 0x7f) << shift;
                shift += 7;
                j++;
            }
            if (j < buffer.length) {
                len |= buffer[j] << shift;
                j++;
            }

            if (len >= 2 && len <= 500 && j + len <= buffer.length) {
                try {
                    const rawBytes = buffer.slice(j, j + len);
                    const text = rawBytes.toString('utf8').trim();

                    if (seen.has(text) || text.length < 2) continue;
                    if (text.startsWith('<')) continue;

                    // Skip ALL thinking patterns
                    let isThinking = false;
                    for (const p of thinkingPatterns) {
                        if (p.test(text)) { isThinking = true; break; }
                    }
                    if (isThinking) continue;

                    // Skip file paths, UUIDs, and system garbage
                    if (/^[A-Z]:\\/i.test(text)) continue;           // Windows paths
                    if (/file:\/\/\//i.test(text)) continue;        // file:/// URIs
                    if (/\.(exe|dll|js|ts|py|md|json|bin)$/i.test(text)) continue;  // File extensions
                    if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(text)) continue;  // UUIDs
                    if (/\\users\\|\\program files\\|\/usr\/|\/home\//i.test(text)) continue;  // Common paths

                    // Check for emoji (high-value indicator of actual response)
                    let hasEmoji = false;
                    for (let k = 0; k < rawBytes.length - 3; k++) {
                        if (rawBytes[k] === 0xF0 && rawBytes[k + 1] === 0x9F) {
                            hasEmoji = true;
                            break;
                        }
                    }
                    // Also check unicode emoji ranges
                    if (!hasEmoji) {
                        hasEmoji = /[\u2600-\u27BF]|[\u{1F300}-\u{1F9FF}]/u.test(text);
                    }

                    const printableRatio = (text.match(/[a-zA-Z0-9 .,!?'"()\-*\n:;]/g) || []).length / text.length;
                    if (printableRatio < 0.6) continue;

                    // Skip base64
                    if (text.length > 30 && !text.includes(' ')) continue;

                    seen.add(text);

                    if (hasEmoji) {
                        // HIGH PRIORITY - emoji responses are almost certainly real
                        emojiResponses.push({ text, pos: i, hasEmoji: true });
                    } else if (text.length < 200 && /^[A-Z*]/.test(text) && text.includes(' ')) {
                        // Lower priority - clean sentences without emoji
                        responses.push({ text, pos: i, hasEmoji: false });
                    }
                } catch (e) { }
            }
        }
    }

    // Return emoji responses first (they're the real responses)
    // If multiple emoji responses, take the LAST one (most recent)
    if (emojiResponses.length > 0) {
        emojiResponses.sort((a, b) => a.pos - b.pos);
        return emojiResponses;
    }

    // Fallback to regular responses
    responses.sort((a, b) => a.pos - b.pos);
    return responses;
}

function extractThinking(buffer, userMessage = '') {
    const str = buffer.toString('utf8');
    let startPos = 0;

    if (userMessage) {
        // Find THIS user message (not any previous occurrence)
        const userPos = str.lastIndexOf(userMessage);
        if (userPos > 0) {
            const epEnd = str.indexOf('</EPHEMERAL_MESSAGE>', userPos);
            if (epEnd > 0) startPos = epEnd + 20;
            else startPos = userPos + userMessage.length;
        }
    }

    // STRICT WINDOW: Only search 3KB after the user message anchor
    // This prevents picking up thoughts from OTHER messages in the buffer
    const endPos = Math.min(startPos + 3000, str.length);
    const searchWindow = str.slice(startPos, endPos);

    const patterns = [
        /The user (is|was|asked|wants|just|said|needs)[^.]{5,80}\./i,
        /This is (just|a simple|casual|a trivial)[^.]{5,80}\./i,
    ];

    // Return FIRST match only (closest to our anchor = most likely correct)
    for (const pattern of patterns) {
        const match = pattern.exec(searchWindow);
        if (match && match[0].length > 15) {
            return match[0].trim();
        }
    }

    return '';
}

function extractConversationHistory(buffer) {
    const str = buffer.toString('utf8');
    const messages = [];
    const seenUserMsgs = new Set();
    const seenAiMsgs = new Set();

    // ===== STEP 1: Extract USER messages from <USER_REQUEST> tags =====
    const userRequestRegex = /<USER_REQUEST>\n?([\s\S]*?)<\/USER_REQUEST>/g;
    let userMatch;
    const userMsgs = [];
    while ((userMatch = userRequestRegex.exec(str)) !== null) {
        const text = userMatch[1].trim();
        // Only short, simple user messages (not system-injected stuff)
        if (text.length >= 3 && text.length <= 100 && !seenUserMsgs.has(text)) {
            // Skip system messages
            if (/EPHEMERAL|ADDITIONAL_METADATA|Do not overreact|Step Id|USER_REQUEST/i.test(text)) continue;
            // Skip if it looks like code or markdown
            if (/^#|```|function|const |let |import /i.test(text)) continue;
            seenUserMsgs.add(text);
            userMsgs.push({ text, pos: userMatch.index });
        }
    }

    // ===== STEP 2: Extract AI responses with emojis =====
    const emojiPattern = /[\u{1F300}-\u{1F9FF}]/gu;
    const aiResponses = [];

    // Look for short emoji-containing responses using z. marker
    for (let i = 0; i < buffer.length - 20; i++) {
        if (buffer[i] === 0x7a) {  // 'z' marker
            let len = 0, shift = 0, j = i + 1;
            while (j < buffer.length && j < i + 6 && (buffer[j] & 0x80)) {
                len |= (buffer[j] & 0x7f) << shift;
                shift += 7;
                j++;
            }
            if (j < buffer.length) {
                len |= buffer[j] << shift;
                j++;
            }

            // Short responses only (2-300 chars)
            if (len >= 2 && len <= 300 && j + len <= buffer.length) {
                try {
                    const rawBytes = buffer.slice(j, j + len);
                    const text = rawBytes.toString('utf8').trim();

                    if (seenAiMsgs.has(text) || text.length < 2) continue;
                    if (text.startsWith('<')) continue;

                    // Must have emoji
                    if (!emojiPattern.test(text)) continue;
                    emojiPattern.lastIndex = 0; // Reset regex

                    // Skip thinking/system patterns
                    if (/^(The user|I should|This is|Let me|EPHEMERAL|task_boundary|Step Id)/i.test(text)) continue;

                    // Must be mostly printable
                    const printableRatio = (text.match(/[a-zA-Z0-9 .,!?'"()\-:;\n]/g) || []).length / text.length;
                    if (printableRatio < 0.6) continue;

                    seenAiMsgs.add(text);
                    aiResponses.push({ text, pos: i });
                } catch (e) { }
            }
        }
    }

    // ===== STEP 3: Pair user messages with AI responses =====
    // For each user message, find the next AI response after it
    for (const userMsg of userMsgs) {
        messages.push({ role: 'user', text: userMsg.text, pos: userMsg.pos });

        // Find first AI response after this user message
        const nextAi = aiResponses.find(ai => ai.pos > userMsg.pos);
        if (nextAi) {
            messages.push({ role: 'assistant', text: nextAi.text, pos: nextAi.pos });
        }
    }

    // Return only the last 10 messages (5 pairs) to avoid clutter
    return messages.slice(-10);
}

// ========== API Routes ==========
app.get('/api/user', (req, res) => {
    const creds = getCredentials();
    if (!creds) return res.status(401).json({ error: 'Not authenticated' });
    res.json({ name: creds.name, email: creds.email });
});

app.post('/api/refresh', (req, res) => {
    cachedCredentials = null;
    const creds = getCredentials();
    res.json({ success: !!creds });
});

app.get('/api/history', (req, res) => {
    const history = loadHistory();
    res.json({ messages: history });
});

app.post('/api/chat', async (req, res) => {
    // Handle both formats: {message: "..."} and {messages: [{content: "..."}]}
    const { message, messages } = req.body;
    const userMessage = message || (messages && messages.length > 0 ? messages[messages.length - 1]?.content : '') || '';


    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const creds = getCredentials();
    if (!creds) { res.write(`data: ${JSON.stringify({ error: 'Not logged in' })}\n\n`); res.end(); return; }

    const portResult = await findActiveGrpcPort();
    if (!portResult?.working) { res.write(`data: ${JSON.stringify({ error: 'gRPC not available' })}\n\n`); res.end(); return; }

    // Save user message to history immediately
    saveMessage('user', userMessage);

    try {
        // Step 1: Send message
        const messagePayload = buildPayload(CONVERSATION_ID, userMessage, creds.apiKey);
        const result = await makeProtoRequest('SendUserCascadeMessage', messagePayload, portResult.port);

        if (result.status !== 200) {
            res.write(`data: ${JSON.stringify({ error: `Send failed: ${result.status}` })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
            return;
        }

        // Step 2: Wait then subscribe
        await new Promise(r => setTimeout(r, 500));

        // Step 3: Subscribe to stream
        const subscriptionPayload = buildSubscriptionPayload(CONVERSATION_ID);
        let gotNewResponse = false;
        let lastResponse = '';  // Track the final response text
        let lastThought = '';   // Track the thought text

        const stream = makeStreamingRequest(
            'StreamCascadeReactiveUpdates',
            subscriptionPayload,
            portResult.port,
            (data) => {
                if (data && typeof data === 'object' && data.type) {
                    res.write(`data: ${JSON.stringify(data)}\n\n`);
                    if (data.type === 'response') {
                        gotNewResponse = true;
                        lastResponse = data.text;  // Capture the response
                    }
                    if (data.type === 'thought' && data.text) {
                        lastThought = data.text;  // Capture the thought
                    }
                }
            },
            () => { },
            (err) => console.error('[Stream error]:', err.message),
            userMessage
        );

        // Step 4: Wait for response
        const startTime = Date.now();
        await new Promise((resolve) => {
            const checkInterval = setInterval(() => {
                const elapsed = Date.now() - startTime;
                if (elapsed > 25000 || (gotNewResponse && elapsed > 3000)) {
                    clearInterval(checkInterval);
                    resolve();
                }
            }, 200);
        });

        stream.session.close();

        // Save AI response to history if we got one (include thought if available)
        if (lastResponse) {
            saveMessage('assistant', lastResponse, lastThought || null);
        }

        if (!gotNewResponse) {
            res.write(`data: ${JSON.stringify({ type: 'thinking', text: '[!] No response received yet.' })}\n\n`);
        }

        res.write('data: [DONE]\n\n');
        res.end();

    } catch (error) {
        res.write(`data: ${JSON.stringify({ error: error.message })}\n\n`);
        res.end();
    }
});

// ========== Start Server ==========
app.listen(PORT, async () => {
    const result = await findActiveGrpcPort();
    const creds = getCredentials();

    // Validation warnings
    if (!CONVERSATION_ID) console.warn('⚠️  Missing CONVERSATION_ID in .env');
    if (!csrfToken) console.warn('⚠️  Missing CSRF_TOKEN in .env');

    console.log(`
╔═══════════════════════════════════════════╗
║     Antigravity Chat Lite (Neon Blue)     ║
║     http://localhost:${PORT}                  ║
╚═══════════════════════════════════════════╝
  User: ${creds?.email || 'Not logged in'}
  gRPC: ${result?.working ? '[OK] port ' + result.port : '[!] Not available'}
  Conv: ${CONVERSATION_ID || '(not set)'}
  `);
});
