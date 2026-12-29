# Testing the desktop app by hand with the Tauri MCP server

A development build of the desktop app carries the Tauri MCP bridge (registered behind `debug_assertions` and switched on by
`src-tauri/tauri.publicdev.conf.json`), so an agent or the command line can look at the app and operate it. Release builds
do not contain it: never add its permissions to `src-tauri/capabilities`.

You need the Rust toolchain and Node 22 or newer.

## Start the app

```bash
yarn --cwd apps/ui tauri:dev
```

This prepares the setup helper, starts Expo on `http://localhost:8081` and opens the app.

## Let an agent use it

Most MCP clients start the server themselves:

```json
{
  "mcpServers": {
    "tauri": {
      "command": "npx",
      "args": ["-y", "@hypothesi/tauri-mcp-server"]
    }
  }
}
```

`yarn --cwd apps/ui tauri:mcp:server` starts the same server by hand.

## Use it from the command line

```bash
yarn --cwd apps/ui tauri:mcp:session:start
yarn --cwd apps/ui tauri:mcp:cli -- --help
```
