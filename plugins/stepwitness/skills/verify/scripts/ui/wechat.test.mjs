import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSession } from './host.mjs';
import { examine, fixtureServer } from './doctor.mjs';
import { withoutBrowser } from '../testing/browser.mjs';
import wechatPage, { bridgeAnswer } from './drivers/wechat-page.mjs';

const made = [], tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-')); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

test('the app around a page is a stand-in on record, and a payment is cancelled unless the project states an answer', () => {
  assert.equal(wechatPage.describe({}).simulated.length, 1);
  assert.deepEqual(bridgeAnswer('getBrandWCPayRequest'), { err_msg: 'get_brand_wcpay_request:cancel' });
  assert.deepEqual(bridgeAnswer('getBrandWCPayRequest', { getBrandWCPayRequest: 'get_brand_wcpay_request:ok' }), { err_msg: 'get_brand_wcpay_request:ok' });
  assert.match(bridgeAnswer('scanQRCode').err_msg, /fail/);
});

test('what a driver replaces is in the header of the capture beside what the project states', async () => {
  const out = tmp(), driver = { describe: () => ({ name: 'd', needs: [], uncovered: [], simulated: ['app'] }), open: async () => ({ close: async () => {}, secrets: async () => [], where: () => '' }) };
  const s = await openSession({ client: { name: 'c', driver: 'd', target: 't', shared: false, simulated: ['login'], origins: ['https://app.test'] }, driver, out });
  await s.close();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'capture.jsonl'), 'utf8').split('\n')[0]).simulated, ['login', 'app']);
});

test('the page driver stops a write by every way a page can send it', async (t) => {
  const r = await examine(wechatPage);
  if (!r.checks[0].ok && /needs/.test(r.checks[0].detail)) return withoutBrowser(t, r.checks[0].detail);
  assert.deepEqual(r.checks.filter((c) => !c.ok), []);
});

test('a page sees the browser of WeChat and the app, and a payment gets the answer that the project states', async (t) => {
  const page = `<p id="out">waiting</p><script>document.addEventListener('WeixinJSBridgeReady', () => WeixinJSBridge.invoke('getBrandWCPayRequest', {}, (r) => { out.textContent = (/MicroMessenger/.test(navigator.userAgent) ? 'in WeChat' : 'outside') + ', payment ' + r.err_msg; }));</script>`;
  const server = await fixtureServer(() => ({ '/pay': { type: 'text/html', body: page } }));
  const see = async (bridge) => {
    const s = await openSession({ client: { name: 'c', driver: 'wechat-page', target: 't', shared: false, simulated: [], options: { url: `${server.base}/pay`, proxy: 'direct', ...(bridge && { bridge }) } }, driver: wechatPage, out: path.join(tmp(), 'ui') });
    try { await s.settle(); return { text: (await s.run([{ do: 'snapshot' }])).results[0].snapshot, notes: (await s.opening()).notes.join() }; } finally { await s.close(); }
  };
  try {
    const plain = await see();
    assert.match(plain.text, /in WeChat, payment get_brand_wcpay_request:cancel/);
    assert.match(plain.notes, /the page called getBrandWCPayRequest/);
    assert.match((await see({ getBrandWCPayRequest: 'get_brand_wcpay_request:ok' })).text, /payment get_brand_wcpay_request:ok/);
  } catch (e) { if (/needs/.test(e.message)) return withoutBrowser(t, e.message); throw e; } finally { await server.close(); }
});
