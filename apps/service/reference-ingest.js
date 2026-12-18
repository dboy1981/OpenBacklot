// SSRF-safe reference video/URL ingestion with strict byte budget and optional local yt-dlp subprocess.
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ProjectError } from '../../packages/project/index.js';

const execFileAsync = promisify(execFile);

export const MAX_REFERENCE_BYTES = 500 * 1024 * 1024;
const IDLE_TIMEOUT_MS = 120_000;
const TOTAL_TIMEOUT_MS = 10 * 60_000;
const MAX_REDIRECTS = 5;

const BLOCKED_V4 = new BlockList();
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3'
]) {
  const [ip, bits] = cidr.split('/');
  BLOCKED_V4.addSubnet(ip, Number(bits), 'ipv4');
}

const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet('2000::', 3, 'ipv6');

const PLATFORM_HOST_RE = /(^|\.)(douyin\.com|iesdouyin\.com|bilibili\.com|b23\.tv|youtube\.com|youtu\.be|xiaohongshu\.com|xhslink\.com|tiktok\.com|vimeo\.com)$/i;

export function isBlockedIp(rawIp) {
  const ip = String(rawIp || '').trim().replace(/^\[|\]$/g, '');
  if (!ip) return true;
  const v4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4Mapped) return BLOCKED_V4.check(v4Mapped[1], 'ipv4');
  const family = isIP(ip);
  if (family === 4) return BLOCKED_V4.check(ip, 'ipv4');
  if (family === 6) return !GLOBAL_V6.check(ip, 'ipv6');
  return true;
}

export function isPlatformVideoUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return PLATFORM_HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

/** Validate URL protocol and ensure DNS/IP never points to loopback, link-local, or private subnets. */
export async function assertPublicUrl(rawUrl, { resolveDns = lookup } = {}) {
  let u;
  try { u = new URL(String(rawUrl || '').trim()); }
  catch { throw new ProjectError('INVALID', '参考片链接格式无效'); }
  if (!['http:', 'https:'].includes(u.protocol)) {
    throw new ProjectError('INVALID', '仅支持 http 或 https 参考片链接');
  }
  if (u.username || u.password) {
    throw new ProjectError('INVALID', '参考片链接不能包含内嵌凭据');
  }
  const host = u.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new ProjectError('FORBIDDEN', '拒绝访问本机或内网地址：' + host);
  }
  if (isIP(host)) {
    if (isBlockedIp(host)) throw new ProjectError('FORBIDDEN', '拒绝访问私有或保留网段地址：' + host);
    return { url: u, addresses: [host] };
  }
  const records = await resolveDns(host, { all: true });
  if (!Array.isArray(records) || !records.length) {
    throw new ProjectError('INVALID', '无法解析参考片域名：' + host);
  }
  for (const rec of records) {
    if (isBlockedIp(rec.address)) {
      throw new ProjectError('FORBIDDEN', `域名 ${host} 解析到受保护内网地址，已拦截`);
    }
  }
  return { url: u, addresses: records.map(r => r.address) };
}

/** Download a direct HTTP/HTTPS reference video into cacheDir with byte & timeout caps. */
export async function downloadSafeReference(rawUrl, cacheDir, {
  maxBytes = MAX_REFERENCE_BYTES,
  idleMs = IDLE_TIMEOUT_MS,
  totalMs = TOTAL_TIMEOUT_MS,
  resolveDns = lookup
} = {}) {
  fs.mkdirSync(cacheDir, { recursive: true });
  let currentUrl = String(rawUrl).trim();

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const { url } = await assertPublicUrl(currentUrl, { resolveDns });
    const client = url.protocol === 'https:' ? https : http;
    const outcome = await new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(totalTimer);
        clearTimeout(idleTimer);
        if (err) reject(err);
        else resolve(val);
      };

      const req = client.get(url, { headers: { 'user-agent': 'OpenBacklot-ReferenceIngest/1.0' } }, res => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          return done(null, { redirect: next });
        }
        if (status < 200 || status >= 300) {
          res.resume();
          return done(new ProjectError('FAILED', `参考片下载失败（HTTP ${status}）`));
        }
        const declared = Number(res.headers['content-length'] || 0);
        if (declared > maxBytes) {
          res.destroy();
          return done(new ProjectError('INVALID', `参考片超过大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`));
        }
        const tmpFile = path.join(cacheDir, `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.bin`);
        const out = fs.createWriteStream(tmpFile);
        const hash = createHash('sha256');
        let received = 0;

        const failStream = err => {
          res.destroy();
          out.destroy();
          try { fs.rmSync(tmpFile, { force: true }); } catch {}
          done(err);
        };

        res.on('data', chunk => {
          clearTimeout(idleTimer);
          idleTimer = setTimeout(() => failStream(new ProjectError('TIMEOUT', '参考片下载空闲超时')), idleMs);
          received += chunk.length;
          if (received > maxBytes) {
            return failStream(new ProjectError('INVALID', `参考片传输超过大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`));
          }
          hash.update(chunk);
          out.write(chunk);
        });
        res.on('error', err => failStream(new ProjectError('FAILED', '下载流中断：' + err.message)));
        res.on('end', () => {
          out.end(() => {
            const digest = hash.digest('hex');
            const ext = path.extname(url.pathname).toLowerCase();
            const safeExt = ['.mp4', '.mov', '.webm', '.m4v', '.mkv'].includes(ext) ? ext : '.mp4';
            const finalPath = path.join(cacheDir, `${digest.slice(0, 16)}${safeExt}`);
            try { fs.renameSync(tmpFile, finalPath); } catch { fs.copyFileSync(tmpFile, finalPath); fs.rmSync(tmpFile, { force: true }); }
            done(null, { filePath: finalPath, sha256: digest, bytes: received, url: url.toString() });
          });
        });
      });

      const totalTimer = setTimeout(() => {
        req.destroy();
        done(new ProjectError('TIMEOUT', '参考片下载总超时'));
      }, totalMs);
      let idleTimer = setTimeout(() => {
        req.destroy();
        done(new ProjectError('TIMEOUT', '参考片连接超时'));
      }, idleMs);
      req.on('error', err => done(new ProjectError('FAILED', '参考片请求失败：' + err.message)));
    });

    if (outcome.redirect) {
      currentUrl = outcome.redirect;
      continue;
    }
    return outcome;
  }
  throw new ProjectError('INVALID', '参考片链接重定向次数过多');
}

/** Optional subprocess resolver using locally installed yt-dlp (only when explicitly requested). */
export async function resolvePlatformReference(rawUrl, cacheDir, { ytDlpPath = 'yt-dlp', timeoutMs = 120_000, maxBytes = MAX_REFERENCE_BYTES } = {}) {
  await assertPublicUrl(rawUrl);
  fs.mkdirSync(cacheDir, { recursive: true });
  const outTpl = path.join(cacheDir, '%(id)s.%(ext)s');
  const args = [
    '--no-playlist',
    '--max-filesize', `${Math.max(1, Math.floor(maxBytes / (1024 * 1024)))}M`,
    '--merge-output-format', 'mp4',
    '-o', outTpl,
    '--print', 'after_move:filepath',
    rawUrl
  ];
  const { stdout } = await execFileAsync(ytDlpPath, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
  const filePath = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
  if (!filePath || !fs.existsSync(filePath)) {
    throw new ProjectError('FAILED', '外部解析工具未输出有效的参考片文件');
  }
  const buf = fs.readFileSync(filePath);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  return { filePath, sha256, bytes: buf.length, url: rawUrl, via: 'yt-dlp' };
}
