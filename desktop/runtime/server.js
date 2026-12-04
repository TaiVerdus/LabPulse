'use strict';

/**
 * LabPulse 实验复盘 · 本地服务器
 * 零依赖：只用 Node 内置模块。
 *
 * 提供：
 *  - /                   前端界面（app/）
 *  - /api/status         服务与复盘结果状态
 *  - /api/reviews        扫描 reviews/ 下的复盘结果
 *  - /api/reviews/:id    某次复盘的 findings.json（附带媒体可用性）
 *  - /api/reviews/:id/video   视频流（支持 Range，便于跳转）
 *  - /api/reviews/:id/eeg     脑电文件流（支持 Range）
 *  - /api/reviews/:id/report  下载核查报告 report.md
 *  - /api/template       下载可填写的规程模板
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');

const ROOT = __dirname;
const APP_DIR = path.join(ROOT, 'app');
const DATA_DIR = path.resolve(process.env.LABPULSE_DATA_DIR ||
  path.join(require('node:os').homedir(), 'AppData', 'Local', 'LabPulse', 'Data'));
const INCOMING_DIR = path.join(DATA_DIR, 'incoming');
const MEDIA_DIR = path.join(ROOT, 'media');
const REVIEWS_DIR = path.join(DATA_DIR, 'reviews');
const PREFERENCES_FILE = path.join(DATA_DIR, 'preferences.json');
const TEMPLATE_FILE = path.join(ROOT, 'templates', 'protocol-template.md');
const HOST = '127.0.0.1';
const PORT = 0;
const VERSION = '1.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.edf': 'application/octet-stream',
  '.bdf': 'application/octet-stream',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
};

function mimeOf(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function safeChild(base, rel) {
  const resolvedBase = path.resolve(base);
  const target = path.resolve(resolvedBase, '.' + path.sep + rel);
  if (target !== resolvedBase && !target.startsWith(resolvedBase + path.sep)) return null;
  return target;
}

function isValidSessionId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(id)
    && !/[.]$/.test(id) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id);
}

/** findings 中记录的媒体路径：绝对路径，或相对 labpulse/ 的路径。 */
function resolveMediaPath(p) {
  if (!p || typeof p !== 'string') return null;
  const candidate = /^media[\\/]/i.test(p) ? path.resolve(ROOT, p) : path.resolve(DATA_DIR, p);
  // Only resolve imported local attachments and bundled demonstration media.
  const roots = [MEDIA_DIR, INCOMING_DIR, REVIEWS_DIR];
  if (!roots.some(root => inside(root, candidate))) return null;
  try {
    const file = fs.realpathSync(candidate);
    return roots.some(root => inside(root, file)) && fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function browserVideoPath(file) {
  if (!file || path.relative(INCOMING_DIR, path.dirname(file))) return file;
  const ext = path.extname(file);
  if (!reviewUploadTypes.video.extensions.includes(ext.toLowerCase())) return file;
  const preview = path.join(INCOMING_DIR, 'browser-previews', path.basename(file, ext) + '.mp4');
  return resolveMediaPath(preview) || file;
}

function readSession(sessionId) {
  if (!isValidSessionId(sessionId)) return null;
  const dir = path.join(REVIEWS_DIR, sessionId);
  const findingsPath = path.join(dir, 'findings.json');
  if (!fs.existsSync(findingsPath)) return null;

  let findings;
  try {
    findings = JSON.parse(fs.readFileSync(findingsPath, 'utf8'));
  } catch (err) {
    return { id: sessionId, dir, error: `findings.json 解析失败：${err.message}`, findings: null };
  }

  const videoPath = browserVideoPath(resolveMediaPath(findings?.video?.file));
  const eegPath = resolveMediaPath(findings?.eeg?.file);
  const reportFile = path.join(dir, 'report.md');
  let reportPath = null;
  try {
    const report = fs.statSync(reportFile);
    if (report.isFile() && report.size > 0) reportPath = reportFile;
  } catch {
    // The report can be added after findings.json.
  }

  return {
    id: sessionId,
    dir,
    findings,
    videoPath,
    eegPath,
    reportPath,
  };
}

const VERDICTS = new Set(['error', 'clear', 'insufficient']);

async function handleVerifications(req, res, sessionId) {
  const dir = path.join(REVIEWS_DIR, sessionId);
  const file = path.join(dir, '_verifications.json');
  const readStore = () => {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return {
        session_id: sessionId,
        updated_at: data.updated_at || null,
        items: data.items && typeof data.items === 'object' && !Array.isArray(data.items) ? data.items : {},
      };
    } catch {
      return { session_id: sessionId, updated_at: null, items: {} };
    }
  };
  if (req.method === 'GET') return sendJson(res, 200, { ok: true, ...readStore() });
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '仅支持 GET/POST' });

  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
  }
  const findingId = String(payload?.finding_id || '').trim();
  const verdict = String(payload?.verdict || '').trim();
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(findingId)) {
    return sendJson(res, 400, { ok: false, error: '疑点编号不合法' });
  }
  if (!VERDICTS.has(verdict)) {
    return sendJson(res, 400, { ok: false, error: '核验结论不合法' });
  }
  let findings;
  try {
    findings = JSON.parse(fs.readFileSync(path.join(dir, 'findings.json'), 'utf8'));
  } catch {
    return sendJson(res, 422, { ok: false, error: '复盘 findings 无法读取' });
  }
  if (!(findings.findings || []).some((f) => String(f?.id) === findingId)) {
    return sendJson(res, 422, { ok: false, error: '该疑点不存在于本次复盘' });
  }

  const store = readStore();
  const at = new Date().toISOString();
  store.items[findingId] = { verdict, at, note: String(payload?.note || '').slice(0, 500) };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ session_id: sessionId, updated_at: at, items: store.items }, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return sendJson(res, 200, { ok: true, session_id: sessionId, updated_at: at, item: store.items[findingId] });
}

function summarize(session) {
  if (!session?.findings) {
    return {
      id: session.id,
      error: session.error || 'findings.json 不可读',
      protocol_title: '（无法读取）',
      created_at: null,
      total: 0,
      insufficient: 0,
      video_available: false,
      video_duration_s: null,
      eeg_status: 'unknown',
      report_available: false,
    };
  }
  const f = session.findings;
  const findings = Array.isArray(f.findings) ? f.findings : [];
  return {
    id: session.id,
    created_at: f.created_at || null,
    protocol_title: f?.protocol?.title || null,
    total: findings.length,
    insufficient: findings.filter((x) => x && x.evidence_status === 'insufficient').length,
    video_available: Boolean(session.videoPath),
    video_file: f?.video?.file || null,
    video_source_file: f?.video?.source_file || null,
    eeg_file: f?.eeg?.file || null,
    video_duration_s: Number.isFinite(+f?.video?.duration_s) ? +f.video.duration_s : null,
    eeg_status: f?.eeg?.status || 'missing',
    report_available: Boolean(session.reportPath),
  };
}

function listReviews() {
  let entries = [];
  try {
    entries = fs.readdirSync(REVIEWS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const rows = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!isValidSessionId(entry.name)) continue;
    const session = readSession(entry.name);
    if (!session) continue;
    rows.push(summarize(session));
  }
  rows.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return rows;
}

/** 删除 reviews/<id> 整个目录。只允许直接子目录，避免任何路径穿越。 */
function deleteReview(res, sessionId) {
  if (!isValidSessionId(sessionId)) {
    return sendJson(res, 400, { ok: false, error: '复盘编号不合法' });
  }
  const target = path.resolve(path.join(REVIEWS_DIR, sessionId));
  if (path.dirname(target) !== path.resolve(REVIEWS_DIR)) {
    return sendJson(res, 400, { ok: false, error: '只能删除 reviews 目录下的复盘' });
  }
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    return sendJson(res, 404, { ok: false, error: '复盘不存在' });
  }
  if (!stat.isDirectory()) {
    return sendJson(res, 400, { ok: false, error: '目标不是复盘目录' });
  }
  try {
    fs.rmSync(target, { recursive: true, force: false, maxRetries: 2, retryDelay: 120 });
    return sendJson(res, 200, { ok: true, id: sessionId });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: '删除失败：' + err.message });
  }
}

function streamFile(req, res, file, { type, downloadName } = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    sendJson(res, 404, { ok: false, error: '文件不存在' });
    return;
  }
  if (!stat.isFile()) {
    sendJson(res, 404, { ok: false, error: '不是文件' });
    return;
  }

  const total = stat.size;
  const headers = {
    'Content-Type': type || mimeOf(file),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  if (downloadName) {
    headers['Content-Disposition'] =
      `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
  }

  const range = req.headers.range;
  if (!range) {
    headers['Content-Length'] = total;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
    return;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
  if (!match) {
    res.writeHead(416, { 'Content-Range': `bytes */${total}` });
    return res.end();
  }
  let start = match[1] === '' ? null : parseInt(match[1], 10);
  let end = match[2] === '' ? null : parseInt(match[2], 10);
  if (start === null && end === null) {
    res.writeHead(416, { 'Content-Range': `bytes */${total}` });
    return res.end();
  }
  if (start === null) {
    start = Math.max(0, total - end);
    end = total - 1;
  } else if (end === null || end >= total) {
    end = total - 1;
  }
  if (start > end || start >= total) {
    res.writeHead(416, { 'Content-Range': `bytes */${total}` });
    return res.end();
  }

  headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
  headers['Content-Length'] = end - start + 1;
  res.writeHead(206, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file, { start, end }).pipe(res);
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = safeChild(APP_DIR, rel);
  if (!file) return sendText(res, 403, 'Forbidden');
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return sendText(res, 404, 'Not Found');
  }
  streamFile(req, res, file);
}

const reviewUploadTypes = {
  video: { extensions: ['.mp4', '.mov', '.webm', '.m4v', '.mkv'], limit: 4 * 1024 ** 3 },
  eeg: { extensions: ['.txt', '.csv', '.tsv', '.edf', '.bdf'], limit: 2 * 1024 ** 3 },
};

// 上传目录只保留 uuid 文件名；按扩展名分类，返回每类最近修改的一份，
// 供页面在本地记录丢失时把路径重新带进提示词。
async function listIncoming(res) {
  let names = [];
  try {
    names = await fs.promises.readdir(INCOMING_DIR);
  } catch {
    names = [];
  }
  const entries = [];
  for (const name of names) {
    const ext = path.extname(name).toLowerCase();
    const file = path.join(INCOMING_DIR, name);
    try {
      const st = await fs.promises.stat(file);
      if (st.isFile() && st.size > 0) entries.push({ file, name, ext, mtime: st.mtimeMs, size: st.size });
    } catch {
      /* 跳过不可读文件 */
    }
  }
  entries.sort((a, b) => b.mtime - a.mtime);
  const out = {};
  for (const [kind, { extensions }] of Object.entries(reviewUploadTypes)) {
    const hit = entries.find((e) => extensions.includes(e.ext)) || null;
    out[kind] = hit ? { path: hit.file, name: hit.name, size: hit.size, modified: hit.mtime } : null;
  }
  return sendJson(res, 200, out);
}

async function uploadReviewFile(req, res, kind, requestUrl) {
  if (req.headers['x-labpulse-upload'] !== '1' ||
      (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
    return sendJson(res, 403, { error: '请从 LabPulse 本地页面上传' });
  }
  const name = requestUrl.searchParams.get('name') || '';
  const ext = path.extname(name).toLowerCase();
  const { extensions, limit } = reviewUploadTypes[kind];
  if (!extensions.includes(ext)) return sendJson(res, 400, { error: '不支持此文件格式' });
  const size = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(size) || size < 1 || size > limit) {
    return sendJson(res, 400, { error: '文件为空或超出上传大小限制' });
  }
  const file = path.join(INCOMING_DIR, randomUUID() + ext);
  const partial = file + '.part';
  let bytes = 0;
  try {
    await fs.promises.mkdir(INCOMING_DIR, { recursive: true });
    await pipeline(req, new Transform({
      transform(chunk, encoding, callback) {
        bytes += chunk.length;
        callback(bytes > size ? new Error('文件超出声明大小') : null, chunk);
      },
    }), fs.createWriteStream(partial, { flags: 'wx' }));
    if (bytes !== size) throw new Error('文件未完整上传');
    await fs.promises.rename(partial, file);
    sendJson(res, 201, { file });
  } catch {
    await fs.promises.rm(partial, { force: true }).catch(() => {});
    if (!res.destroyed) sendJson(res, 500, { error: '上传未完成，请重试' });
  }
}

function writeJson(file, value) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', {flag: 'wx'});
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function seedReviews() {
  fs.mkdirSync(REVIEWS_DIR, { recursive: true });
  fs.mkdirSync(INCOMING_DIR, { recursive: true });
  const marker = path.join(DATA_DIR, '.examples-v1');
  if (fs.existsSync(marker)) return;
  for (const id of ['labpulse-demo', 'labpulse-errp-demo']) {
    const target = path.join(REVIEWS_DIR, id);
    if (fs.existsSync(target)) continue;
    const stage = fs.mkdtempSync(path.join(REVIEWS_DIR, '.seed-'));
    fs.cpSync(path.join(ROOT, 'reviews', id), stage, { recursive: true });
    fs.renameSync(stage, target);
  }
  fs.writeFileSync(marker, '1');
}

async function jsonBody(req, maxLength) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw Object.assign(new Error('需要 JSON 文件'), { status: 415 });
  }
  try {
    return JSON.parse((await readBody(req, maxLength)).replace(/^\uFEFF/, ''));
  } catch {
    throw Object.assign(new Error('文件过大或 JSON 格式有误'), { status: 400 });
  }
}

async function preferences(req, res) {
  const payload = req.method === 'POST' ? await jsonBody(req, 4 * 1024 * 1024) : null;
  const prefs = fs.existsSync(PREFERENCES_FILE)
    ? JSON.parse(fs.readFileSync(PREFERENCES_FILE, 'utf8')) : {};
  if (req.method === 'GET') return sendJson(res, 200, prefs);
  if (req.method !== 'POST') return sendJson(res, 405, {error: '仅支持 GET/POST'});
  if (!/^labpulse\.[\w.-]{1,200}$/.test(payload?.key) ||
      (typeof payload.value !== 'string' && payload.value !== null)) {
    return sendJson(res, 400, {error: '无效设置'});
  }
  if (payload.value === null) delete prefs[payload.key];
  else prefs[payload.key] = payload.value;
  writeJson(PREFERENCES_FILE, prefs);
  return sendJson(res, 200, {ok: true});
}

async function importFindings(req, res) {
  const data = await jsonBody(req, 16 * 1024 * 1024);
  if (!Array.isArray(data?.findings) || !data.findings.every(item => item && typeof item === 'object' && !Array.isArray(item))) {
    return sendJson(res, 400, {error: '文件需要包含有效的 findings 数组'});
  }
  let id = isValidSessionId(data.session_id) ? data.session_id : 'import-' + randomUUID();
  if (fs.existsSync(path.join(REVIEWS_DIR, id))) id = id.slice(0, 40) + '-' + randomUUID();
  const stage = fs.mkdtempSync(path.join(REVIEWS_DIR, '.import-'));
  try {
    data.session_id = id;
    writeJson(path.join(stage, 'findings.json'), data);
    fs.renameSync(stage, path.join(REVIEWS_DIR, id));
  } finally {
    fs.rmSync(stage, {recursive: true, force: true});
  }
  return sendJson(res, 201, {ok: true, id});
}

async function attachFile(req, res, id, kind) {
  const payload = await jsonBody(req, 65536);
  const file = resolveMediaPath(payload?.file);
  if (!file || path.dirname(file) !== INCOMING_DIR ||
      !reviewUploadTypes[kind].extensions.includes(path.extname(file).toLowerCase())) {
    return sendJson(res, 400, {error: '请先导入对应的本地素材'});
  }
  const session = readSession(id);
  if (!session?.findings) return sendJson(res, 404, {error: '找不到复盘'});
  session.findings[kind] = {
    ...session.findings[kind],
    file: path.relative(DATA_DIR, file).split(path.sep).join('/'),
    display_name: path.basename(String(payload.name || file)).slice(0, 255),
  };
  writeJson(path.join(session.dir, 'findings.json'), session.findings);
  return sendJson(res, 200, {ok: true, id});
}

let classificationRunning = false;

async function classify(req, res) {
  if (classificationRunning) return sendJson(res, 409, {error: '已有分类任务正在运行'});
  classificationRunning = true;
  try {
    const payload = await jsonBody(req, 32 * 1024 * 1024);
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.env.LABPULSE_PYTHON || 'python', [path.join(ROOT, 'classify.py')], {
        cwd: ROOT, windowsHide: true,
        env: {...process.env, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1'},
      });
      const timeout = setTimeout(() => child.kill(), 60000);
      let output = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.resume();
      child.stdin.on('error', () => {});
      child.on('error', () => reject(new Error('无法启动本机 Python。')));
      child.on('close', code => {
        clearTimeout(timeout);
        if (code !== 0) return reject(new Error('分类进程失败或超时，请检查本机 Python 及算法依赖。'));
        try { resolve(JSON.parse(output)); }
        catch { reject(new Error('分类器返回的结果无法读取。')); }
      });
      child.stdin.end(JSON.stringify(payload));
    });
    return sendJson(res, result.error ? 422 : 200, result);
  } catch (error) {
    return sendJson(res, error.status || 503, {error: error.message});
  } finally {
    classificationRunning = false;
  }
}

async function handleRequest(req, res) {
  const host = HOST + ':' + server.address().port;
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      req.headers['sec-fetch-site'] === 'cross-site') {
    return sendJson(res, 403, {error: '仅接受本机 LabPulse 请求'});
  }
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' blob: data:; font-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const url = new URL(req.url, `http://${req.headers.host || HOST}`);
  const pathname = url.pathname;
  if (pathname === '/api/preferences') return preferences(req, res);
  if (req.method === 'POST') {
    if (pathname === '/api/eeg/classify') return classify(req, res);
    if (pathname === '/api/reviews/import') return importFindings(req, res);
    const attachment = /^\/api\/reviews\/([A-Za-z0-9._-]+)\/attachments\/(video|eeg)$/.exec(pathname);
    if (attachment) return attachFile(req, res, attachment[1], attachment[2]);
  }
  const upload = /^\/api\/incoming\/(video|eeg)$/.exec(pathname);
  if (req.method === 'POST' && upload) {
    return uploadReviewFile(req, res, upload[1], url);
  }

  if (req.method === 'DELETE') {
    const match = /^\/api\/reviews\/([^/]+)$/.exec(pathname);
    if (!match) return sendJson(res, 404, { ok: false, error: '接口不存在' });
    return deleteReview(res, decodeURIComponent(match[1]));
  }

  const verificationsMatch = /^\/api\/reviews\/([^/]+)\/verifications$/.exec(pathname);
  if (verificationsMatch) {
    const id = decodeURIComponent(verificationsMatch[1]);
    if (!isValidSessionId(id)) return sendJson(res, 400, { ok: false, error: '复盘编号不合法' });
    if (!fs.existsSync(path.join(REVIEWS_DIR, id, 'findings.json'))) {
      return sendJson(res, 404, { ok: false, error: '复盘结果不存在' });
    }
    return handleVerifications(req, res, id);
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { ok: false, error: '仅支持 GET/HEAD' });
  }

  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, version: VERSION, workspace_dir: DATA_DIR, reviews_dir: REVIEWS_DIR });
  }

  if (pathname === '/api/status') {
    const reviews = listReviews();
    return sendJson(res, 200, {
      ok: true,
      version: VERSION,
      reviews_dir: REVIEWS_DIR,
      has_reviews: reviews.length > 0,
      count: reviews.length,
      template_available: fs.existsSync(TEMPLATE_FILE),
    });
  }

  if (pathname === '/api/reviews') {
    return sendJson(res, 200, { ok: true, reviews: listReviews(), reviews_dir: REVIEWS_DIR });
  }

  if (pathname === '/api/incoming') {
    return listIncoming(res);
  }

  const incoming = /^\/api\/incoming\/files\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[a-z0-9]+)$/.exec(pathname);
  if (incoming) {
    const filename = incoming[1];
    const ext = path.extname(filename);
    if (!Object.values(reviewUploadTypes).some(({ extensions }) => extensions.includes(ext))) {
      return sendJson(res, 404, { error: '上传素材不存在' });
    }
    const uploaded = path.join(INCOMING_DIR, filename);
    return streamFile(req, res, fs.existsSync(uploaded) ? browserVideoPath(uploaded) : uploaded);
  }

  if (pathname === '/api/template') {
    if (!fs.existsSync(TEMPLATE_FILE)) {
      return sendJson(res, 404, { ok: false, error: '模板文件不存在' });
    }
    return streamFile(req, res, TEMPLATE_FILE, { downloadName: '实验操作规程模板.md' });
  }

  const mediaMatch = /^\/api\/reviews\/([^/]+)\/(video|eeg|report|report\.md)$/.exec(pathname);
  if (mediaMatch) {
    const [, rawId, kind] = mediaMatch;
    const session = readSession(decodeURIComponent(rawId));
    if (!session || !session.findings) {
      return sendJson(res, 404, { ok: false, error: '复盘结果不存在' });
    }
    if (kind === 'video') {
      if (!session.videoPath) {
        return sendJson(res, 404, {
          ok: false,
          error: '录像文件不可用（findings.json 中 video.file 指向的文件不存在）',
        });
      }
      return streamFile(req, res, session.videoPath);
    }
    if (kind === 'eeg') {
      if (!session.eegPath) {
        return sendJson(res, 404, { ok: false, error: '未提供可读取的脑电文件' });
      }
      return streamFile(req, res, session.eegPath);
    }
    if (!session.reportPath) {
      return sendJson(res, 404, { ok: false, error: '核查报告不存在' });
    }
    if (kind === 'report') {
      return streamFile(req, res, session.reportPath, { downloadName: `${session.id}-核查报告.md` });
    }
    return streamFile(req, res, session.reportPath, { type: 'text/markdown; charset=utf-8' });
  }

  const sessionMatch = /^\/api\/reviews\/([^/]+)$/.exec(pathname);
  if (sessionMatch) {
    const session = readSession(decodeURIComponent(sessionMatch[1]));
    if (!session) return sendJson(res, 404, { ok: false, error: '复盘结果不存在' });
    if (!session.findings) return sendJson(res, 422, { ok: false, error: session.error });
    return sendJson(res, 200, {
      ok: true,
      summary: summarize(session),
      findings: session.findings,
      media: {
        video_available: Boolean(session.videoPath),
        eeg_available: Boolean(session.eegPath),
        report_available: Boolean(session.reportPath),
        video_url: session.videoPath ? `/api/reviews/${encodeURIComponent(session.id)}/video` : null,
        eeg_url: session.eegPath ? `/api/reviews/${encodeURIComponent(session.id)}/eeg` : null,
        report_url: session.reportPath ? `/api/reviews/${encodeURIComponent(session.id)}/report` : null,
      },
    });
  }

  if (pathname.startsWith('/api/')) {
    return sendJson(res, 404, { ok: false, error: '接口不存在' });
  }

  return serveStatic(req, res, pathname);
}

seedReviews();
const server = http.createServer((req, res) => {
  handleRequest(req, res).catch(error => {
    if (!res.headersSent && !res.destroyed) sendJson(res, error.status || 500, {error: error.status ? error.message : '读写失败，请检查本机数据目录'});
    else res.destroy();
  });
});
server.listen(PORT, HOST, () => {
  console.log(`LABPULSE_READY=http://${HOST}:${server.address().port}`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用。换一个端口：$env:PORT=8766; node labpulse\\server.js`);
  } else {
    console.error('启动失败：', err.message);
  }
  process.exitCode = 1;
});
