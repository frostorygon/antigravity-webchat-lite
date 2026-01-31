# Antigravity Webchat Lite

A webchat interface that tunnels into an existing Antigravity IDE session, enabling chat with Claude via a web browser.

## Overview

This project reverse-engineers the Antigravity IDE's gRPC protocol to provide a standalone web chat interface. It connects to a running Antigravity IDE session and proxies messages through the existing authenticated connection.

## Features

- 🔐 **Session Tunneling**: Reuses existing Antigravity IDE authentication
- 💬 **Web-based Chat**: Clean, responsive chat interface
- 🧠 **Thought Extraction**: Attempts to extract and display AI thinking process
- 📜 **History Persistence**: Saves conversation to JSON file
- 🔍 **Auto Port Detection**: Finds the active gRPC port automatically

## Technical Research Findings

### gRPC Protocol Analysis

The Antigravity IDE communicates via HTTP/2 gRPC to a local server:
- **Service**: `exa.language_server_pb.LanguageServerService`
- **Method**: `SubscribeToChatStream` (streaming)
- **Port Range**: 50000-63999 (dynamically assigned)

### Protobuf Field 15 Extraction

AI responses are encoded in Field 15 (`0x7a` wire type, often prefixed with `z.`):

```
Position 719727: z.**10** ✨
Position 719800: z.The user is asking a simple math question...
```

### The Re-Broadcast Paradox

The gRPC stream re-broadcasts the **entire conversation history** with each response. This causes:
- Multiple occurrences of the same text at different positions
- Position-based extraction to become unreliable
- Difficulty correlating thoughts with their corresponding responses

**Solution**: Extract the LAST occurrence of each response (closest to end of buffer), as new AI responses are appended at the end.

### Known Limitations

1. **1-Message Thought Lag**: Thought extraction may show the previous question's thought due to buffer structure
2. **No Delta Streaming**: Currently disabled to avoid garbage extraction from re-broadcast
3. **Session Dependency**: Requires an active Antigravity IDE session

## Setup

### Prerequisites

- Node.js 18+
- Active Antigravity IDE session with valid authentication

### Installation

```bash
npm install
```

### Configuration

1. Copy `.env.example` to `.env`
2. Get your credentials from Antigravity IDE's DevTools (Network tab):
   - `CONVERSATION_ID`: Find in gRPC request headers
   - `CSRF_TOKEN`: Find in `x-codeium-csrf-token` header

```env
CONVERSATION_ID=your-conversation-uuid-here
CSRF_TOKEN=your-csrf-token-here
PORT=3001
```

### Running

```bash
node server.js
```

Then open http://localhost:3001

## Project Structure

```
antigravity-webchat-lite/
├── server.js           # Express server + gRPC client + extraction logic
├── public/
│   ├── index.html      # Chat UI
│   ├── css/
│   │   └── styles.css  # Neon blue theme
│   └── js/
│       └── app.js      # Frontend logic
├── .env.example        # Configuration template
├── .gitignore
└── package.json
```

## How It Works

1. **Authentication**: Reads stored credentials from Antigravity's SQLite database
2. **Port Discovery**: Scans for active gRPC ports using netstat
3. **Message Sending**: Encodes messages using protobuf and sends via HTTP/2
4. **Response Extraction**: Parses the binary stream to extract Field 15 content
5. **Thought Detection**: Searches for thinking patterns in the response buffer

## License

MIT
