import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const runtimeRoot = () => path.join(os.homedir(), '.openbacklot');
export const managed = (tool, root = runtimeRoot()) => path.join(root, tool + '-managed-v1');
export const managedPython = dir => path.join(dir, 'python', 'bin', 'python3.13');
export function avatarPython(root = runtimeRoot()) {
  const installed = managedPython(managed('avatar', root));
  return fs.existsSync(installed) ? installed : path.join(root, 'avatar-v1', 'env', 'bin', 'python');
}
export const whisperPaths = (dir = managed('whisper')) => ({
  bin: process.platform==='win32' ? path.join(dir,'Release','whisper-cli.exe') : path.join(dir, 'whisper-cli'), model: path.join(dir, 'ggml-small.bin')
});
