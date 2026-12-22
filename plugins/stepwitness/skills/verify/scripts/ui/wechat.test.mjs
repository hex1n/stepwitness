import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { loadClient, loadDriver, openSession } from './host.mjs';
import { examine } from './doctor.mjs';
import miniprogram, { gatedCopy, tagsOf } from './drivers/miniprogram.mjs';
import wechatPage, { bridgeAnswer } from './drivers/wechat-page.mjs';

const GATE = fs.readFileSync(new URL('./drivers/miniprogram/gate.js', import.meta.url), 'utf8');
/** Runs the gate over a stand-in for the platform. `sent` holds what the platform received. */
function program(wx = {}, storage = {}) {
  const sent = [], real = (name) => (o) => { sent.push([name, o.url ?? o.name]); o.success?.({ statusCode: 200, data: { ok: true }, result: 1 }); return { abort() { sent.push(['abort']); } }; };
  const it = { request: real('request'), uploadFile: real('uploadFile'), connectSocket: real('connectSocket'), createUDPSocket: () => sent.push(['udp']), requestPayment: real('requestPayment'), showModal: real('showModal'), setStorageSync: (k, v) => sent.push(['storage', k, v]), ...wx };
  it.cloud ??= Object.freeze({ init() {}, callFunction: real('callFunction'), database: () => sent.push(['database']) });
  vm.runInNewContext(`const CONFIG = ${JSON.stringify({ storage })};\n${GATE}`, { wx: it, ArrayBuffer });
  return { wx: it, sent, box: it.__gate, asked: () => [...it.__gate.out].filter((m) => m.ask), decide: (id, d) => it.__gate.held[id](d) };
}
const made = [], keep = (d) => { made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const put = (dir, files) => { for (const [f, v] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v)); } return dir; };
const project = (files = {}, app = {}) => put(keep(fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'))), { 'project.config.json': { appid: 'x', miniprogramRoot: 'dist/' }, 'dist/app.json': { pages: ['a'], ...app }, 'dist/app.js': 'const kept = wx.request;', ...files });

test('the gate holds a request until the host decides, and a reference that the code takes is the gate', () => {
  const p = program(), kept = p.wx.request, got = [];
  kept({ url: 'https://app.test/save', method: 'post', data: { a: 1 }, success: (r) => got.push(r.data), fail: (e) => got.push(e.errMsg) });
  assert.deepEqual(p.sent, []);
  assert.equal(JSON.stringify(p.asked()[0].ask), JSON.stringify({ method: 'POST', url: 'https://app.test/save', headers: {}, body: '{"a":1}' }));
  p.decide(p.asked()[0].id, { send: true });
  assert.deepEqual(p.sent, [['request', 'https://app.test/save']]);
  kept({ url: 'https://app.test/del', fail: (e) => got.push(e.errMsg) });
  p.decide(p.asked()[1].id, { send: false, reason: 'not listed' });
  assert.equal(p.sent.length, 1);
  assert.equal(got[1], 'request:fail not listed');
});

test('the parameters of a GET are part of its address, and a call on a held task reaches the real one', () => {
  const p = program();
  p.wx.request({ url: 'https://app.test/list?x=1', data: { q: 'a b' } }).abort();
  assert.equal(p.asked()[0].ask.url, 'https://app.test/list?x=1&q=a%20b');
  assert.deepEqual(p.sent, []);
  p.decide(p.asked()[0].id, { send: true });
  assert.deepEqual(p.sent.map((s) => s[0]), ['request', 'abort']);
});

test('the gate stops the cloud, a payment and a raw socket; a cloud member that it does not know throws', async () => {
  const p = program();
  const cloud = p.wx.cloud.callFunction({ name: 'save' }), pay = p.wx.requestPayment({});
  assert.deepEqual(p.asked().map((m) => m.ask.url), ['https://weixin.invalid/cloud/save', 'https://weixin.invalid/requestPayment']);
  for (const m of p.asked()) p.decide(m.id, { send: false, reason: 'no' });
  await assert.rejects(cloud, (e) => e.errMsg === 'callFunction:fail no');
  await assert.rejects(pay, (e) => e.errMsg === 'requestPayment:fail no');
  assert.throws(() => p.wx.cloud.database(), /stopped by the gate/);
  assert.throws(() => p.wx.createUDPSocket(), /stopped by the gate/);
  assert.deepEqual(p.sent, []);
});

test('a dialog of the platform gets the answer of the session, and the storage is there before the program starts', async () => {
  const p = program({}, { token: 't' }), ask = () => p.wx.showModal({ title: 'Delete?' });
  assert.deepEqual(p.sent, [['storage', 'token', 't']]);
  assert.equal((await ask()).confirm, false);
  p.box.answer = 'accept';
  assert.equal((await ask()).confirm, true);
});

test('the host learns a login code before the program can send it', () => {
  const p = program({ login: (o) => o.success({ code: 'code-1' }) });
  p.wx.login({ success: (r) => p.wx.request({ url: 'https://app.test/login', data: { code: r.code } }) });
  assert.deepEqual([...p.box.out].map((m) => m.secret ?? m.ask.url), ['code-1', 'https://app.test/login?code=code-1']);
});

test('a gate that cannot take its place says so instead of being ready', () => {
  const wx = { setStorageSync() {} }; Object.defineProperty(wx, 'request', { get: () => () => {}, configurable: false });
  assert.throws(() => vm.runInNewContext(`const CONFIG = {"storage":{}};\n${GATE}`, { wx, ArrayBuffer }));
  assert.equal(wx.__gate.ready, false);
});

test('the copy starts with the gate and holds no web-view; the project stays as it was', () => {
  const dir = project({ 'dist/p/a.wxml': '<view><web-view src="{{u}}" bindload="x"></web-view><web-view src="b"/></view>', 'node_modules/x/i.js': '' }), { copy, views } = gatedCopy({ project: dir }, { token: 't' }); keep(copy);
  const read = (d, f) => fs.readFileSync(path.join(d, f), 'utf8');
  assert.match(read(copy, 'dist/app.js'), /^require\('\.\/__gate\.js'\);const kept/);
  assert.match(read(copy, 'dist/__gate.js'), /^const CONFIG = \{"storage":\{"token":"t"\}\};/);
  assert.equal(views, 2);
  assert.doesNotMatch(read(copy, 'dist/p/a.wxml'), /<web-view/);
  assert.equal(fs.existsSync(path.join(copy, 'node_modules')), false);
  assert.equal(read(dir, 'dist/app.js'), 'const kept = wx.request;');
  assert.match(read(dir, 'dist/p/a.wxml'), /<web-view/);
  const esm = gatedCopy({ project: project({ 'dist/app.js': "import a from './a';\nApp({})" }) }, {}).copy; keep(esm);
  assert.match(read(esm, 'dist/app.js'), /^import '\.\/__gate\.js';import a/);
});

test('another AppID takes the check of the allowed domains out of the copy, also where the private file overrides it', () => {
  const dir = project({ 'project.private.config.json': { projectname: 'own', setting: { urlCheck: true, es6: true } } }), of = (options) => { const { copy } = gatedCopy({ project: dir, ...options }, {}); keep(copy); return ['project.config.json', 'project.private.config.json'].map((f) => JSON.parse(fs.readFileSync(path.join(copy, f), 'utf8'))); };
  assert.deepEqual(of({ appid: 'y' }).map((c) => [c.appid, c.setting.urlCheck]), [['y', false], ['y', false]]);
  assert.deepEqual(of({ appid: 'y' })[1].setting.es6, true);
  assert.equal(of({ appid: 'x' })[1].setting.urlCheck, true);
  assert.equal(of({})[0].setting, undefined);
});

test('a project without app.json, and one without its configuration, are refused with the way out', () => {
  assert.throws(() => gatedCopy({ project: put(keep(fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'))), { 'project.config.json': {} }) }, {}), /build the program first/);
  assert.throws(() => gatedCopy({ project: keep(fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'))) }, {}), /no project\.config\.json/);
});

test('the driver names what it cannot stop from the program itself', () => {
  const ids = (app) => miniprogram.describe({ project: project({}, app) }).uncovered.map((u) => u.id);
  assert.deepEqual(ids({}), ['components']);
  assert.deepEqual(ids({ subPackages: [{ root: 'b', independent: true, plugins: { chat: {} } }] }), ['components', 'plugins', 'independent']);
});

test('tagsOf reads loops, components and slots as they appear, and keeps the source of each tag', () => {
  const t = tagsOf('<#shadow-root><view class="a">Hi &lt;b&gt;</view><wx:for><view><button>x</button></view></wx:for><card/card title="t"><#shadow-root><text>in</text></#shadow-root></card/card><input value=""/></#shadow-root>');
  assert.deepEqual(t.map((x) => [x.depth, x.tag, x.text]), [[0, 'view', 'Hi <b>'], [0, 'view', ''], [1, 'button', 'x'], [0, 'card/card', ''], [1, 'text', 'in'], [0, 'input', '']]);
  assert.equal(t[2].source, '<button>x</button>');
  assert.equal(tagsOf('<button><view>Add <text>now</text></view></button>')[0].whole, 'Add now');
});

test('the app around a page is a stand-in on record, and a payment is cancelled unless the project states an answer', () => {
  assert.equal(wechatPage.describe({}).simulated.length, 1);
  assert.deepEqual(bridgeAnswer('getBrandWCPayRequest'), { err_msg: 'get_brand_wcpay_request:cancel' });
  assert.deepEqual(bridgeAnswer('getBrandWCPayRequest', { getBrandWCPayRequest: 'get_brand_wcpay_request:ok' }), { err_msg: 'get_brand_wcpay_request:ok' });
  assert.match(bridgeAnswer('scanQRCode').err_msg, /fail/);
});

test('what a driver replaces is in the header of the capture beside what the project states', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-')), driver = { describe: () => ({ name: 'd', needs: [], uncovered: [], simulated: ['app'] }), open: async () => ({ close: async () => {}, secrets: async () => [], where: () => '' }) };
  const s = await openSession({ client: { name: 'c', driver: 'd', target: 't', shared: false, simulated: ['login'], origins: ['https://app.test'] }, driver, out });
  await s.close();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'capture.jsonl'), 'utf8').split('\n')[0]).simulated, ['login', 'app']);
});

test('the page driver stops a write by every way a page can send it', async (t) => {
  const r = await examine(wechatPage);
  if (!r.checks[0].ok && /needs/.test(r.checks[0].detail)) return t.skip(r.checks[0].detail);
  assert.deepEqual(r.checks.filter((c) => !c.ok), []);
});

// It opens a window of the developer tools, so it runs only where the caller asks: the variable names a clients.json and one of its clients.
test('the mini program driver stops a write by every way a program can send it', { skip: !process.env.UI_MINIPROGRAM_CLIENT && 'UI_MINIPROGRAM_CLIENT=<clients.json>#<client> is not set' }, async () => {
  const c = loadClient(...process.env.UI_MINIPROGRAM_CLIENT.split('#')), r = await examine(await loadDriver(c), { options: { ...c.options, dir: c.dir } });
  assert.deepEqual(r.checks.filter((x) => !x.ok), []);
});
