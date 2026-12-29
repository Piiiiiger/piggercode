import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const srcTauri = new URL('../src-tauri/', import.meta.url);

async function readJson(relativePath) {
  return JSON.parse(await readFile(new URL(relativePath, srcTauri), 'utf8'));
}

// The bridge lets another program on the computer drive the app's windows, so it belongs to
// development builds only.
test('released desktop builds contain no MCP bridge and give their pages no way to reach one', async () => {
  const libSource = await readFile(new URL('src/lib.rs', srcTauri), 'utf8');
  const uses = libSource.match(/tauri_plugin_mcp_bridge::init\(\)/g) ?? [];
  const usesInDebugBuilds = libSource.match(/#\[cfg\(debug_assertions\)\]\s*\{\s*builder = builder\.plugin\(tauri_plugin_mcp_bridge::init\(\)\);/g) ?? [];
  assert.equal(uses.length, 1);
  assert.equal(usesInDebugBuilds.length, 1);

  for (const configName of ['tauri.conf.json', 'tauri.preview.conf.json']) {
    const config = await readJson(configName);
    assert.notEqual(config.app?.withGlobalTauri, true, `${configName} exposes the global Tauri API`);
    for (const capability of config.app?.security?.capabilities ?? []) {
      const { permissions } = await readJson(`capabilities/${capability}.json`);
      const names = permissions.map((permission) => (typeof permission === 'string' ? permission : permission.identifier));
      assert.deepEqual(names.filter((name) => name.startsWith('mcp-bridge:')), [], `${configName}: ${capability}`);
    }
  }
});
