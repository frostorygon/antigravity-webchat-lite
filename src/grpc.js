const http2 = require('http2');
const tls = require('tls');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { CSRF_TOKEN } = require('./config');
const { getCredentials } = require('./credentials');
const { processBuffer } = require('./extractor');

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
            'x-codeium-csrf-token': CSRF_TOKEN,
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
            'x-codeium-csrf-token': CSRF_TOKEN,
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
        'x-codeium-csrf-token': CSRF_TOKEN,
    };

    const req = session.request(headers);
    let buffer = Buffer.alloc(0);
    let userMsgPos = -1;
    let baselinePos = -1;

    req.on('data', chunk => {
        buffer = Buffer.concat([buffer, chunk]);

        // Basic ephemeral message detection for baseline positioning
        if (userMsgPos < 0 && userMessage) {
            const str = buffer.toString('utf8');
            const foundPos = str.lastIndexOf(userMessage);
            if (foundPos > 0) {
                const epEnd = str.indexOf('</EPHEMERAL_MESSAGE>', foundPos);
                userMsgPos = epEnd > 0 ? epEnd + 20 : foundPos + userMessage.length;
                baselinePos = buffer.length;
            }
        }
    });

    req.on('end', () => {
        // Save the buffer for debug/history
        try {
            fs.writeFileSync(path.join(__dirname, '../full_stream.bin'), buffer);
        } catch (e) {
            console.error('Failed to save full_stream.bin:', e.message);
        }

        const { response, thought } = processBuffer(buffer, userMessage);

        if (thought) {
            onData && onData({ type: 'thought', text: thought });
        }

        if (response) {
            onData && onData({ type: 'response', text: response });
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

module.exports = {
    detectGrpcPorts,
    makeProtoRequest,
    makeJsonRequest,
    findActiveGrpcPort,
    makeStreamingRequest
};
