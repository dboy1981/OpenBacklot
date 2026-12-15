import fs from 'node:fs';
import path from 'node:path';
import { openWorkspace } from '../../apps/service/workspace.js';
import { runBridge } from '../../apps/service/launcher.js';

const host = 'deepseek-harness';

function localCredential(workspace) {
  const directory = path.join(workspace.home, 'hosts');
  const file = path.join(directory, host + '.token');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (fs.existsSync(file)) {
    const token = fs.readFileSync(file, 'utf8').trim();
    if (workspace.verifyHost(token) !== host) {
      throw Error('OpenBacklot access was revoked or is invalid. Reconnect DeepSeek Harness from the plugin instructions.');
    }
    return token;
  }

  // Reserve the file before issuing a token. Never overwrite another instance's credential.
  const fd = fs.openSync(file, 'wx', 0o600);
  let token;
  try {
    token = workspace.addHost(host);
    fs.writeFileSync(fd, token + '\n');
    fs.fsyncSync(fd);
    return token;
  } catch (error) {
    if (token) workspace.revokeHost(host);
    fs.rmSync(file, { force: true });
    throw error;
  } finally {
    fs.closeSync(fd);
  }
}

const workspace = openWorkspace();
await runBridge({ home: workspace.home, token: localCredential(workspace) });
