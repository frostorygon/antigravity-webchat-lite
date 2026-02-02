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
    // console.log('[DEBUG extractAllResponses] startPos:', startPos, 'endPos:', endPos, 'bufLen:', buffer.length);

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
                        // Skip past this message to avoid re-reading content as headers
                        i = j + len - 1;
                    } else if (text.length < 200 && /^[A-Z*]/.test(text) && text.includes(' ')) {
                        // Lower priority - clean sentences without emoji
                        responses.push({ text, pos: i, hasEmoji: false });
                        // Skip past this message
                        i = j + len - 1;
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

function processBuffer(buffer, userMessage) {
    const responses = extractAllResponses(buffer, userMessage);
    const str = buffer.toString('utf8');
    const userMsgPos = str.lastIndexOf(userMessage);

    let newResponse = null;
    let bestStringPos = -1;
    for (const r of responses) {
        const respStringPos = str.lastIndexOf(r.text);
        if (respStringPos > userMsgPos && respStringPos > bestStringPos) {
            bestStringPos = respStringPos;
            newResponse = r;
        }
    }

    let extractedThought = '';
    if (newResponse && newResponse.text) {
        const respTextPos = str.lastIndexOf(newResponse.text);
        if (respTextPos > 0) {
            const thoughtWindow = str.substring(respTextPos, respTextPos + 500);
            const thoughtPatterns = [
                /The user (is|was|asked|wants|just|said|needs|simply)[^.]{10,150}\./i,
                /This is (just|a simple|casual|a trivial|an? )[^.]{10,100}\./i,
            ];
            for (const pattern of thoughtPatterns) {
                const match = pattern.exec(thoughtWindow);
                if (match && match[0].length > 20) {
                    extractedThought = match[0].trim();
                    extractedThought = extractedThought.replace(/[\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();
                    break;
                }
            }
        }
    }

    return {
        response: newResponse ? cleanText(newResponse.text) : null,
        thought: extractedThought
    };
}

function cleanText(text) {
    if (!text) return text;
    if (text.startsWith('z.') || text.startsWith('z ')) return text.substring(2);
    if (text.startsWith('z') && text.length > 1 && text[1] !== ' ') return text.substring(1);
    return text;
}

module.exports = {
    extractAllResponses,
    extractThinking,
    extractConversationHistory,
    processBuffer
};
