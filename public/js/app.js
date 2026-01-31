// State
let messages = [];
let isLoading = false;

// DOM Elements
const loginScreen = document.getElementById('loginScreen');
const chatInterface = document.getElementById('chatInterface');
const chatContainer = document.getElementById('chatContainer');
const messageInput = document.getElementById('messageInput');
const sendButton = document.getElementById('sendButton');
const welcomeMessage = document.getElementById('welcomeMessage');
const userName = document.getElementById('userName');
const userAvatar = document.getElementById('userAvatar');
const loginButton = document.getElementById('loginButton');
const loginStatus = document.getElementById('loginStatus');
const logoutButton = document.getElementById('logoutButton');

// Initialize
async function init() {
    await checkAuth();
    setupEventListeners();
}

// Check authentication status
async function checkAuth() {
    try {
        const response = await fetch('/api/user');
        if (response.ok) {
            const user = await response.json();
            showChatInterface(user);
        } else {
            showLoginScreen('Please login in Antigravity IDE, then click the button below.');
        }
    } catch (error) {
        showLoginScreen('Could not connect to server.');
    }
}

// Show login screen
function showLoginScreen(message = '') {
    loginScreen.style.display = 'flex';
    chatInterface.style.display = 'none';
    if (message) {
        loginStatus.textContent = message;
        loginStatus.className = 'login-status info';
    }
}

// Show chat interface
function showChatInterface(user) {
    loginScreen.style.display = 'none';
    chatInterface.style.display = 'flex';
    userName.textContent = user.name;
    userAvatar.textContent = user.name.charAt(0).toUpperCase();
    messageInput.focus();
    loadHistory();
}

// Load conversation history
async function loadHistory() {
    try {
        const response = await fetch('/api/history');
        if (response.ok) {
            const data = await response.json();
            if (data.messages && data.messages.length > 0) {
                data.messages.forEach(msg => {
                    const text = msg.text || msg.content || '';
                    if (msg.role === 'assistant') {
                        // Create AI message with thought accordion if available
                        const messageDiv = document.createElement('div');
                        messageDiv.className = 'message assistant history-item';

                        const avatarDiv = document.createElement('div');
                        avatarDiv.className = 'message-avatar';
                        avatarDiv.textContent = '✦';

                        const contentDiv = document.createElement('div');
                        contentDiv.className = 'message-content';

                        // Use formatResponseWithThoughts to include accordion
                        const thoughts = msg.thought ? [msg.thought] : [];
                        contentDiv.innerHTML = formatResponseWithThoughts(text, thoughts);

                        messageDiv.appendChild(avatarDiv);
                        messageDiv.appendChild(contentDiv);
                        chatContainer.appendChild(messageDiv);
                    } else {
                        // User message - simple render
                        const msgEl = addMessage('user', text);
                        msgEl.classList.add('history-item');
                    }
                });
                scrollToBottom();
            }
        }
    } catch (error) {
        console.log('[History] Could not load:', error.message);
    }
}

// Event listeners
function setupEventListeners() {
    loginButton.addEventListener('click', async () => {
        loginStatus.textContent = 'Checking Antigravity credentials...';
        loginStatus.className = 'login-status info';

        try {
            const response = await fetch('/api/refresh', { method: 'POST' });
            const result = await response.json();

            if (result.success) {
                loginStatus.textContent = 'Logged in! Loading chat...';
                loginStatus.className = 'login-status success';
                setTimeout(() => checkAuth(), 500);
            } else {
                loginStatus.textContent = 'Please login in Antigravity IDE first.';
                loginStatus.className = 'login-status error';
            }
        } catch (error) {
            loginStatus.textContent = 'Error connecting to server.';
            loginStatus.className = 'login-status error';
        }
    });

    logoutButton?.addEventListener('click', () => {
        messages = [];
        showLoginScreen('Logged out. Click the button to reconnect.');
    });

    sendButton.addEventListener('click', sendMessage);
    messageInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendMessage();
        }
    });
    messageInput.addEventListener('input', autoResizeTextarea);
}

// Auto-resize textarea
function autoResizeTextarea() {
    messageInput.style.height = 'auto';
    messageInput.style.height = Math.min(messageInput.scrollHeight, 200) + 'px';
}

// Send message
async function sendMessage() {
    const content = messageInput.value.trim();
    if (!content || isLoading) return;

    welcomeMessage?.remove();
    addMessage('user', content);
    messageInput.value = '';
    autoResizeTextarea();

    messages.push({ role: 'user', content });

    isLoading = true;
    sendButton.disabled = true;

    const assistantMessage = addMessage('assistant', '');
    const contentDiv = assistantMessage.querySelector('.message-content');
    contentDiv.innerHTML = '<div class="status-indicator thinking">💭 Thinking...</div>';

    try {
        const response = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ messages }),
        });

        let thoughts = [];
        let aiMessage = '';
        const reader = response.body.getReader();
        const decoder = new TextDecoder();

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            const chunk = decoder.decode(value, { stream: true });
            for (const line of chunk.split('\n')) {
                if (line.startsWith('data: ')) {
                    const data = line.slice(6);
                    if (data === '[DONE]') continue;
                    try {
                        const parsed = JSON.parse(data);
                        if (parsed.type === 'status' && parsed.status) {
                            if (parsed.status === 'generating') {
                                contentDiv.innerHTML = '<div class="status-indicator generating">✨ Generating...</div>';
                            } else if (parsed.status === 'thinking') {
                                contentDiv.innerHTML = '<div class="status-indicator thinking">💭 Thinking...</div>';
                            }
                        } else if (parsed.type === 'delta' && parsed.text) {
                            if (!aiMessage) {
                                contentDiv.innerHTML = '<div class="status-indicator generating">✨ Generating...</div>';
                            }
                            aiMessage += parsed.text;
                            contentDiv.innerHTML = formatResponseWithThoughts(aiMessage, thoughts);
                            scrollToBottom();
                        } else if (parsed.type === 'response' && parsed.text) {
                            aiMessage = parsed.text;
                            contentDiv.innerHTML = formatResponseWithThoughts(aiMessage, thoughts);
                            scrollToBottom();
                        } else if (parsed.type === 'thinking' && parsed.text) {
                            thoughts.push(parsed.text);
                            contentDiv.innerHTML = formatResponseWithThoughts(aiMessage, thoughts);
                            scrollToBottom();
                        } else if (parsed.text && typeof parsed.text === 'string') {
                            const text = parsed.text;
                            const isThought = text.length > 80 ||
                                /(?:component|styles|routing|workflow|implementation|configuration)/i.test(text);
                            if (isThought) {
                                thoughts.push(text);
                            } else {
                                aiMessage = text;
                            }
                            contentDiv.innerHTML = formatResponseWithThoughts(aiMessage, thoughts);
                            scrollToBottom();
                        }
                        if (parsed.error) {
                            contentDiv.innerHTML = `<div class="error-message">${parsed.error}</div>`;
                        }
                    } catch (e) { }
                }
            }
        }

        const fullResponse = aiMessage.trim();
        if (fullResponse) {
            messages.push({ role: 'assistant', content: fullResponse });
        }
    } catch (error) {
        contentDiv.innerHTML = `<div class="error-message">Failed to send: ${error.message}</div>`;
    } finally {
        isLoading = false;
        sendButton.disabled = false;
        messageInput.focus();
    }
}

// Add message to chat
function addMessage(role, content) {
    const messageDiv = document.createElement('div');
    messageDiv.className = `message ${role}`;

    const avatarDiv = document.createElement('div');
    avatarDiv.className = 'message-avatar';
    avatarDiv.textContent = role === 'user' ? (userAvatar?.textContent || 'U') : '✦';

    const contentDiv = document.createElement('div');
    contentDiv.className = 'message-content';
    contentDiv.innerHTML = formatMessage(content);

    messageDiv.appendChild(avatarDiv);
    messageDiv.appendChild(contentDiv);
    chatContainer.appendChild(messageDiv);
    scrollToBottom();
    return messageDiv;
}

// Format message with markdown
function formatMessage(text) {
    if (!text) return '';
    return text
        .replace(/```(\w*)\n([\s\S]*?)```/g, '<pre><code>$2</code></pre>')
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.+?)\*/g, '<em>$1</em>')
        .replace(/\n/g, '<br>');
}

function scrollToBottom() {
    chatContainer.scrollTop = chatContainer.scrollHeight;
}

// Format response with thoughts accordion
function formatResponseWithThoughts(aiMessage, thoughts) {
    let html = '';

    if (aiMessage) {
        html += `<div class="ai-response">${formatMessage(aiMessage)}</div>`;
    }

    if (thoughts.length > 0) {
        html += `
    <details class="thoughts-accordion">
      <summary>💭 Thought <span class="thought-count">(${thoughts.length})</span></summary>
      <div class="thoughts-content">
        ${thoughts.map(t => `<div class="thought-item">${formatMessage(t)}</div>`).join('')}
      </div>
    </details>`;
    }

    return html || '<div class="typing-indicator"><span></span><span></span><span></span></div>';
}

init();
