#!/usr/bin/env node

const express = require('express');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

// Parse command line arguments
const args = process.argv.slice(2);
if (args.length < 2) {
  console.error('Usage: mcp-http-bridge.js <port> <command> [args...]');
  console.error('Example: mcp-http-bridge.js 9999 npx chrome-devtools-mcp@latest');
  console.error('Example: mcp-http-bridge.js 8080 node my-mcp-server.js');
  process.exit(1);
}

const PORT = parseInt(args[0], 10);
const MCP_COMMAND = args[1];
const MCP_ARGS = args.slice(2);

if (isNaN(PORT) || PORT < 1 || PORT > 65535) {
  console.error('Error: Port must be a number between 1 and 65535');
  process.exit(1);
}

const app = express();

// Log all requests
app.use((req, res, next) => {
  console.log(`${req.method} ${req.url} from ${req.ip}`);
  next();
});

app.use(express.json());

class StdioMCPClient extends EventEmitter {
  constructor(command, args) {
    super();
    this.command = command;
    this.args = args;
    this.process = null;
    this.messageBuffer = '';
    this.pendingRequests = new Map();
    this.messageId = 0;
  }

  start() {
    // Start the stdio MCP server
    console.log(`Starting MCP server: ${this.command} ${this.args.join(' ')}`);
    this.process = spawn(this.command, this.args, {
      stdio: ['pipe', 'pipe', 'inherit']
    });

    this.process.stdout.on('data', (data) => {
      this.messageBuffer += data.toString();
      this.processMessages();
    });

    this.process.on('exit', (code) => {
      console.error(`MCP process exited with code ${code}`);
      process.exit(code || 1);
    });
  }

  processMessages() {
    const lines = this.messageBuffer.split('\n');
    this.messageBuffer = lines.pop() || '';

    for (const line of lines) {
      if (line.trim()) {
        try {
          const message = JSON.parse(line);
          this.handleMessage(message);
        } catch (err) {
          console.error('Failed to parse message:', line, err);
        }
      }
    }
  }

  handleMessage(message) {
    console.log('Received from stdio MCP:', JSON.stringify(message));
    if (message.id && this.pendingRequests.has(message.id)) {
      const { resolve } = this.pendingRequests.get(message.id);
      this.pendingRequests.delete(message.id);
      resolve(message);
    } else {
      // Notification or other message
      console.log('Received notification or unmatched message:', message);
      this.emit('notification', message);
    }
  }

  async sendRequest(method, params = {}) {
    const id = ++this.messageId;
    const request = {
      jsonrpc: '2.0',
      id,
      method,
      params
    };

    console.log('Sending to stdio MCP:', JSON.stringify(request));

    return new Promise((resolve, reject) => {
      this.pendingRequests.set(id, { resolve, reject });
      const written = this.process.stdin.write(JSON.stringify(request) + '\n');
      console.log('Written to stdin:', written);

      // Timeout after 30 seconds
      setTimeout(() => {
        if (this.pendingRequests.has(id)) {
          this.pendingRequests.delete(id);
          console.error('Request timeout for:', method);
          reject(new Error('Request timeout'));
        }
      }, 30000);
    });
  }
}

const mcpClient = new StdioMCPClient(MCP_COMMAND, MCP_ARGS);
mcpClient.start();

// SSE endpoint for MCP protocol
app.get('/sse', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  // Get the host from the request to ensure it works from containers
  const host = req.headers.host || `localhost:${PORT}`;
  const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';

  // Send endpoint URL
  res.write(`event: endpoint\ndata: ${JSON.stringify({ url: `${protocol}://${host}/message` })}\n\n`);

  console.log(`SSE connection established, endpoint: ${protocol}://${host}/message`);

  // Keep connection alive
  const keepAlive = setInterval(() => {
    res.write(': ping\n\n');
  }, 30000);

  req.on('close', () => {
    console.log('SSE connection closed');
    clearInterval(keepAlive);
  });
});

// Message endpoint for MCP protocol
app.post('/message', async (req, res) => {
  try {
    const { jsonrpc, id: clientId, method, params } = req.body;

    console.log('Received request:', { jsonrpc, id: clientId, method, params });

    if (!method) {
      return res.status(400).json({
        jsonrpc: '2.0',
        id: clientId || null,
        error: { code: -32600, message: 'Invalid Request: method is required' }
      });
    }

    console.log('About to call sendRequest...');
    const response = await mcpClient.sendRequest(method, params);
    console.log('Got response from sendRequest:', response);

    // Replace the internal ID with the client's ID
    if (response.id !== undefined) {
      response.id = clientId;
    }

    console.log('Sending response back to client');
    res.json(response);
    console.log('Response sent');
  } catch (error) {
    console.error('Error handling request:', error, error.stack);
    res.status(500).json({
      jsonrpc: '2.0',
      id: req.body.id || null,
      error: { code: -32603, message: error.message }
    });
  }
});

// Legacy POST endpoint (backward compatible)
app.post('/*', async (req, res) => {
  try {
    console.log('Legacy route handler - received:', req.body);
    const { method, params, id: clientId } = req.body;

    if (!method) {
      console.log('No method provided');
      return res.status(400).json({
        error: { code: -32600, message: 'Invalid Request: method is required' }
      });
    }

    console.log('Calling sendRequest from legacy route...');
    const response = await mcpClient.sendRequest(method, params);
    console.log('Got response in legacy route:', response);

    // Replace the internal ID with the client's ID
    if (response.id !== undefined) {
      response.id = clientId;
    }

    res.json(response);
    console.log('Response sent from legacy route with client ID:', clientId);
  } catch (error) {
    console.error('Error in legacy route:', error, error.stack);
    res.status(500).json({
      error: { code: -32603, message: error.message }
    });
  }
});

// Root endpoint - redirect to SSE
app.get('/', (req, res) => {
  res.redirect('/sse');
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`MCP HTTP bridge listening on 0.0.0.0:${PORT}`);
});
