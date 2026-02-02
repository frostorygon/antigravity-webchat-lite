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

module.exports = {
    encodeVarint,
    encodeString,
    encodeNestedMessage,
    buildPayload,
    buildSubscriptionPayload
};
