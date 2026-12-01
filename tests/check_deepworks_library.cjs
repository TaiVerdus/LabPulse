const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.LABPULSE_PLAYWRIGHT_MODULE || 'playwright');

const base = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'labpulse-library-check-'));
const reviews = path.join(base, 'reviews');
const port = Number(process.env.LABPULSE_TEST_PORT || 18766);
const origin = `http://127.0.0.1:${port}`;
const ids = ['2026-11-24_swipe-check', '2026-11-24_swipe-check-other'];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

for (const [index, id] of ids.entries()) {
  const dir = path.join(reviews, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'findings.json'), JSON.stringify({
    schema_version: '1.0', session_id: id, created_at: `2026-11-24T01:0${index}:00Z`,
    protocol: { title: `左滑功能核查 ${index + 1}`, steps: [{ id: 'S1', title: '观察样品' }] },
    video: { file: null, duration_s: 10 },
    eeg: { status: 'missing', reason: '独立界面测试' },
    findings: [{ id: 'F1', t_start_s: 1, t_end_s: 3, protocol_step: 'S1',
      title: '独立测试片段', evidence: '界面交互测试', status: 'insufficient' }],
    limitations: ['仅用于交互测试，不属于正式复盘'],
  }));
  fs.writeFileSync(path.join(dir, 'report.md'), '# 左滑功能核查\n\n仅用于独立测试。\n');
}

async function main() {
  const results = [];
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'deepworks', 'LabPulse', 'server.js')], {
    cwd: path.join(__dirname, '..'), windowsHide: true,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', LABPULSE_REVIEWS_DIR: reviews },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (chunk) => { serverLog += chunk; });
  server.stderr.on('data', (chunk) => { serverLog += chunk; });
  let browser;
  try {
    let available = false;
    for (let i = 0; i < 30; i++) {
      try { available = (await fetch(`${origin}/api/health`)).ok; } catch {}
      if (available) break;
      await delay(100);
    }
    assert(available, serverLog || 'test server unavailable');
    browser = await chromium.launch({
      ...(process.env.LABPULSE_BROWSER ? { executablePath: process.env.LABPULSE_BROWSER } : {}),
      headless: true,
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${origin}/#library`);
    await page.locator('.review-row').first().waitFor();
    assert.equal(await page.locator('.review-row').count(), 2);
    results.push('复盘记录正常加载');

    const row = page.locator('.review-row').first();
    const surface = row.locator('.swipe-row__surface');
    await surface.focus();
    await page.keyboard.press('ArrowLeft');
    await delay(300);
    assert(await row.evaluate((el) => el.classList.contains('is-open')));
    assert.equal(await row.locator('.swipe-row__action').count(), 2);
    await page.keyboard.press('Escape');
    await delay(300);
    results.push('键盘展开和收起分享、删除按钮正常');

    async function dragLeft(target) {
      const box = await target.locator('.swipe-row__surface').boundingBox();
      await page.mouse.move(box.x + box.width - 30, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 240, box.y + box.height / 2, { steps: 15 });
      await page.mouse.up();
      await delay(350);
    }
    await dragLeft(row);
    assert(await row.evaluate((el) => el.classList.contains('is-open')));
    await page.screenshot({ path: path.join(base, 'left-swipe.png') });
    results.push('鼠标向左拖动展开正常');
    await row.locator('.swipe-row__action--share').click();
    await page.locator('#shareBundleBtn:not([disabled])').waitFor();
    const downloadJson = page.waitForEvent('download');
    await page.locator('#shareFindingsBtn').click();
    assert((await downloadJson).suggestedFilename().endsWith('.json'));
    const downloadZip = page.waitForEvent('download');
    await page.locator('#shareBundleBtn').click();
    assert((await downloadZip).suggestedFilename().endsWith('.zip'));
    await page.locator('#reviewShare button[type=submit]').click();
    results.push('分享窗口、结果下载、ZIP 下载正常');

    await dragLeft(row);
    page.once('dialog', (dialog) => dialog.dismiss());
    await row.locator('[data-swipe-commit]').click();
    await delay(500);
    assert.equal(await page.locator('.review-row').count(), 2);
    results.push('取消删除保留记录');
    await dragLeft(row);
    page.once('dialog', (dialog) => dialog.accept());
    const deletedId = await row.getAttribute('data-id');
    await row.locator('[data-swipe-commit]').click();
    await page.waitForFunction(() => document.querySelectorAll('.review-row').length === 1);
    assert.equal(fs.existsSync(path.join(reviews, deletedId)), false);
    results.push('确认删除移除指定测试记录');

    await page.locator('[data-dock-target="library"]').click();
    const remaining = page.locator('.review-row').first();
    await remaining.waitFor({ state: 'visible' });
    const box = await remaining.locator('.swipe-row__surface').boundingBox();
    const cdp = await context.newCDPSession(page);
    const x = box.x + box.width - 30;
    const y = box.y + box.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 12; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - i * 18, y }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await delay(350);
    assert(await remaining.evaluate((el) => el.classList.contains('is-open')));
    results.push('触屏左滑展开正常');
    await page.keyboard.press('Escape');
    await delay(300);

    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(base, 'results.json'), JSON.stringify({ results, errors }, null, 2));
    console.log(JSON.stringify({ results, errors, artifacts: base }, null, 2));
  } finally {
    await browser?.close();
    server.kill();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
