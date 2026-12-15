import { fileURLToPath } from 'node:url';

export const name = 'openbacklot';
export const inject = ['mcpManager'];

export function apply(ctx) {
  // The manager owns the child process and removes its tools on plugin unload.
  ctx.mcpManager.register('openbacklot', {
    transport: 'stdio',
    command: process.execPath,
    args: ['--no-warnings', fileURLToPath(new URL('./bridge.js', import.meta.url))],
    env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
    toolCallTimeoutMs: 300_000
  });
}
