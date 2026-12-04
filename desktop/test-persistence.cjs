'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const readline = require('node:readline');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

test('复盘、素材、核验与偏好在桌面服务重启后仍可读取', { timeout: 30000 }, async () => {
  const runtime = process.env.LABPULSE_TEST_RUNTIME || path.join(__dirname, 'runtime');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'LabPulse 桌面验收 '));
  let child;
  let url;
  async function launch() {
    child = spawn(process.execPath, ['server.js'], { cwd: runtime, windowsHide: true,
      env: { ...process.env, LABPULSE_DATA_DIR: dir }, stdio: ['ignore','pipe','inherit'] });
    const lines = readline.createInterface({ input: child.stdout });
    const [line] = await Promise.race([once(lines, 'line'), once(child, 'exit').then(([code]) => {
      throw new Error('启动失败 ' + code);
    })]);
    assert.match(line, /^LABPULSE_READY=http:\/\/127\.0\.0\.1:\d+$/);
    url = line.slice('LABPULSE_READY='.length);
  }
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const done = once(child, 'exit');
    child.kill();
    await done;
  }
  async function post(endpoint, data) {
    const res = await fetch(url + endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data) });
    assert.ok(res.ok, endpoint + ' ' + res.status);
    return res.json();
  }
  try {
    await launch();
    const demos = await (await fetch(url + '/api/reviews')).json();
    assert.equal(demos.count ?? demos.reviews.length, 2);
    const sample = await (await fetch(url + '/api/reviews/labpulse-demo')).json();
    assert.equal(sample.media.video_available, true);
    const doc = { ...sample.findings, session_id: 'personal-1', video: {} };
    const { id } = await post('/api/reviews/import', doc);
    assert.equal(id, 'personal-1');
    assert.notEqual((await post('/api/reviews/import', doc)).id, id);
    const bytes = await fs.readFile(path.join(runtime, 'media', 'labpulse-demo.mp4'));
    const upload = await fetch(url + '/api/incoming/video?name=demo.mp4', { method: 'POST',
      headers: { 'x-labpulse-upload': '1' }, body: bytes });
    assert.equal(upload.status, 201);
    await post('/api/reviews/' + id + '/attachments/video', { ...await upload.json(), name: '实验录像.mp4' });
    await post('/api/reviews/' + id + '/verifications', { finding_id: 'F1', verdict: 'clear' });
    await post('/api/preferences', {key: 'labpulse.activeReview', value: id});
    assert.equal((await fetch(url + '/api/reviews/labpulse-demo', {method: 'DELETE'})).status, 200);
    await stop();
    await launch();
    assert.equal((await (await fetch(url + '/api/preferences')).json())['labpulse.activeReview'], id);
    assert.equal((await (await fetch(url + '/api/reviews/' + id + '/verifications')).json()).items.F1.verdict, 'clear');
    const saved = await (await fetch(url + '/api/reviews/' + id)).json();
    assert.equal(saved.findings.session_id, id);
    assert.equal(saved.findings.video.display_name, '实验录像.mp4');
    assert.deepEqual(Buffer.from(await (await fetch(url + saved.media.video_url)).arrayBuffer()), bytes);
    assert.equal((await fetch(url + '/api/reviews/labpulse-demo')).status, 404);
    const home = await (await fetch(url)).text();
    assert.match(home, /desktop-preferences\.js/);
    assert.equal((await fetch(url + '/desktop-preferences.js')).status, 200);
    assert.equal((await fetch(url + '/api/preferences', {
      headers: { Origin: 'https://example.org' },
    })).status, 403);
  } finally {
    await stop();
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('LabPulse 桌面验收 '));
    await fs.rm(dir, {recursive: true, force: true});
  }
});
