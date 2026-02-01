const { processBuffer, extractAllResponses } = require('../src/extractor');
const { encodeString } = require('../src/protobuf');

function createSyntheticBuffer(userMessage, response, thought) {
    const parts = [];

    // Some history context
    parts.push(Buffer.from('Some previous conversation history...\n'));

    // User message
    parts.push(Buffer.from(`<USER_REQUEST>\n${userMessage}</USER_REQUEST>\n`));
    parts.push(Buffer.from('<ADDITIONAL_METADATA>...</ADDITIONAL_METADATA>\n'));
    parts.push(Buffer.from('<EPHEMERAL_MESSAGE>Some ephemeral info</EPHEMERAL_MESSAGE>\n'));

    // AI Response (Field 15)
    // 15 = 0xF. (15 << 3) | 2 = 120 | 2 = 122 = 0x7a
    parts.push(encodeString(15, 'z.' + response + ' ✨')); // Often prefixed with z.

    // Thought (Field 15, often appearing after)
    // The code says "z. response followed by zu thought" or similar, but the extraction logic
    // searches for text patterns in the decoded string.
    parts.push(encodeString(15, 'zu.The user asked a question about math. ' + thought));

    // More binary data
    parts.push(Buffer.from([0x00, 0x01, 0x02]));

    return Buffer.concat(parts);
}

function runTest() {
    const userMessage = "What is 2+2?";
    const responseText = "The answer is 4.";
    const thoughtText = "This is a simple math question.";

    console.log('--- Creating synthetic buffer ---');
    const buffer = createSyntheticBuffer(userMessage, responseText, thoughtText);

    // console.log('Buffer Hex:', buffer.toString('hex'));

    console.log('--- Debug: Extracting all responses ---');
    const allResponses = extractAllResponses(buffer, userMessage);
    allResponses.forEach((r, i) => {
        console.log(`[${i}] Pos: ${r.pos}, Text: "${r.text}"`);
    });

    console.log('--- Running processBuffer ---');
    const result = processBuffer(buffer, userMessage);

    console.log('Result:', JSON.stringify(result, null, 2));

    let passed = true;
    if (!result.response || !result.response.includes(responseText)) {
        console.error('FAIL: Response not found or incorrect');
        passed = false;
    } else {
        console.log('PASS: Response found');
    }

    // Match part of the thought
    if (!result.thought || !result.thought.includes('The user asked a question about math')) {
        console.error('FAIL: Thought not found or incorrect');
        passed = false;
    } else {
        console.log('PASS: Thought found');
    }

    return passed;
}

if (runTest()) {
    console.log('Tests Passed!');
    process.exit(0);
} else {
    console.error('Tests Failed!');
    process.exit(1);
}
