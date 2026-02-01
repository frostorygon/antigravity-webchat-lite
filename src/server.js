const express = require('express');
const path = require('path');
const { PORT, CONVERSATION_ID, CSRF_TOKEN } = require('./config');
const { getCredentials, clearCache } = require('./credentials');
const { loadHistory, saveMessage } = require('./history');
const { findActiveGrpcPort, makeProtoRequest, makeStreamingRequest } = require('./grpc');
const { buildPayload, buildSubscriptionPayload } = require('./protobuf');

const app = express();

app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

// ========== API Routes ==========
app.get('/api/user', (req, res) => {
    const creds = getCredentials();
    if (!creds) return res.status(401).json({ error: 'Not authenticated' });
    res.json({ name: creds.name, email: creds.email });
});

app.post('/api/refresh', (req, res) => {
    clearCache();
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
    if (!CSRF_TOKEN) console.warn('⚠️  Missing CSRF_TOKEN in .env');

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
