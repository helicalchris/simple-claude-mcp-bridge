# Simple Claude MCP Bridge

A lightweight HTTP-to-stdio bridge for MCP (Model Context Protocol) servers. This tool enables containerized Claude Code instances to access stdio-based MCP servers running on the host machine.

## Why This Exists

MCP servers commonly use stdio (standard input/output) for communication, but Claude Code running in containers needs HTTP endpoints. This bridge solves that problem by:

- Accepting HTTP requests (both simple POST and SSE+POST modes)
- Forwarding them to a stdio MCP server
- Properly mapping JSON-RPC request/response IDs
- Making any stdio MCP server accessible via HTTP

## Installation

```bash
npm install
```

## Usage

### Basic Command Line

```bash
node mcp-http-bridge.js <port> <command> [args...]
```

### Examples

**Chrome DevTools MCP:**
```bash
node mcp-http-bridge.js 9999 npx chrome-devtools-mcp@latest
```

**Custom Node.js MCP Server:**
```bash
node mcp-http-bridge.js 8080 node my-mcp-server.js
```

**Python MCP Server:**
```bash
node mcp-http-bridge.js 3000 python -m my_mcp_server
```

**Using npm start (defaults to Chrome DevTools on port 9999):**
```bash
npm start
```

## Docker Container Usage

This is particularly useful when running Claude Code in a Docker container and wanting to access MCP servers on your host machine.

### 1. Start the bridge on your host

```bash
node mcp-http-bridge.js 9999 npx chrome-devtools-mcp@latest
```

The bridge listens on `0.0.0.0:9999`, making it accessible from containers.

### 2. Configure Claude Code in your container

In your container's `.mcp.json`:

```json
{
  "mcpServers": {
    "chrome-devtools": {
      "type": "http",
      "url": "http://host.docker.internal:9999/"
    }
  }
}
```

Note: `host.docker.internal` is a special DNS name that resolves to the host machine from within Docker containers (works on Docker Desktop for Mac/Windows).

### 3. Test the connection

```bash
# From inside your container
claude mcp get chrome-devtools
```

## How It Works

1. **HTTP Server**: Exposes HTTP endpoints for MCP communication
   - `POST /` - Simple JSON-RPC endpoint
   - `GET /sse` - Server-Sent Events endpoint (for SSE mode)
   - `POST /message` - Message endpoint (for SSE mode)

2. **Stdio Bridge**: Spawns and manages the stdio MCP server process
   - Sends JSON-RPC messages via stdin
   - Receives responses via stdout
   - Maintains request/response ID mapping

3. **ID Mapping**: Properly maps JSON-RPC IDs between client and server
   - Bridge uses internal IDs for stdio communication
   - Replaces internal IDs with client IDs in responses
   - Ensures JSON-RPC compliance

## Supported Modes

### Simple HTTP POST Mode
Client sends JSON-RPC requests directly to `POST /`

### SSE + POST Mode
Client connects to `GET /sse` for the event stream, then sends messages to `POST /message`

Both modes are supported automatically.

## Logging

The bridge logs all activity to help with debugging:
- HTTP requests (method, URL, source IP)
- Messages sent to stdio MCP server
- Responses received from stdio MCP server
- ID mappings and routing information

## Requirements

- Node.js (v14 or higher)
- npm
- The MCP server you want to bridge (e.g., `npx` for npm-based servers)

## Troubleshooting

**Bridge won't start:**
- Check that the port isn't already in use
- Verify the MCP command is valid and executable

**Claude Code can't connect:**
- Ensure the bridge is running and listening on `0.0.0.0`
- Check that `host.docker.internal` resolves in your container
- Verify firewall settings allow the connection

**Requests hang:**
- Check bridge logs for errors
- Verify the stdio MCP server is responding
- Ensure JSON-RPC message format is correct

## License

MIT

## Contributing

Issues and pull requests welcome!
