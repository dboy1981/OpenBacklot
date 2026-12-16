import fs from 'node:fs';
import path from 'node:path';
import { ProjectError } from '../../packages/project/index.js';

// Describe a read-only follow-up for the original provider. No credentials,
// generation prompts or provider calls cross the OpenBacklot service boundary.
function isMivo(order) {
  return order?.route?.method === 'agent-mcp' &&
    ['mivo-local', 'mivo-tool'].includes(order.route.server);
}

export function generationWait(project, order) {
  if (!isMivo(order) || !order.jobId || !['submitted', 'unknown'].includes(order.state)) return {};
  return { waitCall: {
    server: order.route.server, tool: 'wait_result',
    args: { workspaceDir: project.root, jobId: order.jobId, maxWaitSeconds: 360, autoDownload: true },
    attach: { projectId: project.manifest.projectId, generationId: order.id, inspect: true }
  } };
}

// Only consume the small, terminal result. Never persist the raw provider envelope.
export function fromWaitResult(project, order, input) {
  const { waitResult: result, ...rest } = input;
  if (!isMivo(order) || !order.jobId || result?.jobId !== order.jobId ||
      !['submitted', 'unknown', 'succeeded'].includes(order.state))
    throw new ProjectError('CONFLICT', '等待回执与作品内的原订单不符，请核对 generationId 和 jobId。');
  if (result.status !== 'completed' || result.timedOut || result.downloadError || !result.downloaded?.savedPath)
    throw new ProjectError('INVALID', '尚未取得已完成的本机文件。核对原订单或重试下载，不要重新生成。');
  if (['path','url','base64','buffer','localRepair','repairFromMediaId','webMotion','static25d','sliceGrid',
    'detach','jobId','submission','reportedModel','tokenReceipt'].some(k => rest[k] !== undefined))
    throw new ProjectError('INVALID', 'waitResult 不可与其他文件、修复或订单回执混用。');
  const file = result.downloaded.savedPath;
  const inbox = path.join(fs.realpathSync(project.root), '00-收件箱');
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.dirname(path.resolve(file)) !== inbox)
    throw new ProjectError('FORBIDDEN', '自动交片只接收原作品收件箱内的文件。');
  let real;
  try { real = fs.realpathSync(file); }
  catch { throw new ProjectError('NOT_FOUND', '未找到下载的文件，请按原任务号重新下载。'); }
  if (real !== path.resolve(file) || !fs.statSync(real).isFile())
    throw new ProjectError('FORBIDDEN', '自动交片不接收链接或目录。');
  const receipt = result.tokenReceipt;
  if (receipt != null && (receipt.source !== 'media' || receipt.receiptId !== order.jobId ||
      !Number.isSafeInteger(receipt.totalTokens) || receipt.totalTokens < 0))
    throw new ProjectError('INVALID', '用量回执须来自同一媒体任务。');
  return { ...rest, path: real, inspect: rest.inspect ?? true,
    ...(receipt != null && { tokenReceipt: { source: 'media', receiptId: order.jobId, totalTokens: receipt.totalTokens } }) };
}
