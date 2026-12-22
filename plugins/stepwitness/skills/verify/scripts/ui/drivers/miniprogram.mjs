// The driver for WeChat mini programs: the official automation of the developer tools, on a copy of the project whose
// first line is a gate. The copy matters: replacing the request functions from outside misses what runs at launch and
// every reference that the code took before.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { findPackage } from '../packages.mjs';

const NEEDS = ['the npm package miniprogram-automator, in the project or installed globally', 'the WeChat developer tools, signed in, with the service port on (Settings, Security)', 'the source or the build output of the mini program, with an AppID that the signed-in user may use; a test account does'];
const COPY = 'ui-miniprogram-', OWNER = 'session.pid', START_MINUTES = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
const limit = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what} took longer than ${ms / 1000} s`)), ms); })]).finally(() => clearTimeout(t)); };

/** The command line of the developer tools: the path the project gives, or where the installers put it. */
function findCli(options) {
  if (options.cli) return path.resolve(options.dir ?? '.', options.cli);
  const below = (d, file) => { try { return fs.readdirSync(d).sort().reverse().map((n) => path.join(d, n, file)).filter((f) => fs.existsSync(f)); } catch { return []; } };
  const e = process.env, found = process.platform === 'win32'
    ? [...below(path.join(e.LOCALAPPDATA ?? '', 'Programs', 'WeChatDevTools'), 'cli.bat'), ...[e['ProgramFiles(x86)'], e.ProgramFiles].filter(Boolean).flatMap((d) => below(path.join(d, 'Tencent'), 'cli.bat'))]
    : ['/Applications/wechatwebdevtools.app/Contents/MacOS/cli'].filter((f) => fs.existsSync(f));
  if (!found.length) throw new Error(`the miniprogram driver needs ${NEEDS[1]}; give the path of its command line as options.cli`);
  return found[0];
}
function runCli(cli, args, ms = 60_000) {
  const win = process.platform === 'win32'; // a .bat file starts only through the shell
  return new Promise((resolve) => {
    let out = '';
    const p = (win ? spawn([cli, ...args].map((s) => `"${s}"`).join(' '), { shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }) : spawn(cli, args, { stdio: ['ignore', 'pipe', 'pipe'] })), t = setTimeout(() => p.kill(), ms);
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; });
    p.on('error', (e) => { out += e.message; }); p.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0 && !/\[error\]/.test(out), out }); });
  });
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/** Remove a copy. The developer tools hold its files for a while after they close it, so what the session put in goes first. */
async function removeCopy(copy, tries = 20) {
  const at = fs.existsSync(copy) && fs.readdirSync(copy, { recursive: true }).find((f) => path.basename(f) === '__gate.js');
  if (at) try { fs.writeFileSync(path.join(copy, at), ''); } catch { /* removed below, or by the next session */ }
  for (let i = 0; i < tries; i++) try { fs.rmSync(copy, { recursive: true, force: true }); return true; } catch { await sleep(500); }
  return false;
}
/** Copies of sessions that ended without removing theirs. */
async function removeOld() {
  for (const d of fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(COPY)).map((n) => path.join(os.tmpdir(), n))) {
    let pid; try { pid = Number(fs.readFileSync(path.join(d, OWNER), 'utf8')); } catch { continue; }
    if (!alive(pid)) await removeCopy(d, 1);
  }
}
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

/** Where the program lies in the project, and its app.json. */
function programOf(options) {
  const project = path.resolve(options.dir ?? '.', options.project ?? '.'), file = path.join(project, 'project.config.json');
  if (!fs.existsSync(file)) throw new Error(`options.project: ${project} holds no project.config.json`);
  const config = readJson(file), root = path.join(project, config.miniprogramRoot ?? '');
  if (!fs.existsSync(path.join(root, 'app.json'))) throw new Error(`${root} holds no app.json; for a framework, build the program first and give its output as options.project`);
  return { project, config, root, app: readJson(path.join(root, 'app.json')) };
}
const packagesOf = (app) => app.subpackages ?? app.subPackages ?? [];

/** Copy the project, put the gate before the first line of the app, and take the web-view components out. */
export function gatedCopy(options, storage) {
  const { project, config, root } = programOf(options), copy = fs.mkdtempSync(path.join(os.tmpdir(), COPY));
  fs.writeFileSync(path.join(copy, OWNER), String(process.pid));
  fs.cpSync(project, copy, { recursive: true, filter: (f) => !['.git', 'node_modules', '.stepwitness'].includes(path.basename(f)) });
  const at = path.join(copy, path.relative(project, root)), entry = ['app.js', 'app.ts'].map((f) => path.join(at, f)).find((f) => fs.existsSync(f));
  if (!entry) throw new Error(`${root} holds no app.js and no app.ts`);
  const code = fs.readFileSync(entry, 'utf8');
  fs.writeFileSync(path.join(at, '__gate.js'), `const CONFIG = ${JSON.stringify({ storage })};\n${fs.readFileSync(new URL('./miniprogram/gate.js', import.meta.url), 'utf8')}`);
  // Imports run before every other statement, so a file that imports gets the gate as its first import.
  fs.writeFileSync(entry, `${/^\s*import[\s{'"*]/m.test(code) ? "import './__gate.js';" : "require('./__gate.js');"}${code}`);
  let views = 0;
  for (const f of fs.readdirSync(at, { recursive: true })) if (/\.wxml$/.test(f)) {
    const file = path.join(at, f), old = fs.readFileSync(file, 'utf8'), now = old.replace(/<web-view\b[^>]*?(\/>|>\s*<\/web-view>)/g, () => { views++; return '<view>web-view: not loaded in the session; verify its page with the web driver</view>'; });
    if (now !== old) fs.writeFileSync(file, now);
  }
  // Another AppID has another list of allowed domains, which would refuse every request of this program. The private file overrides the shared one.
  const other = options.appid && options.appid !== config.appid, own = path.join(copy, 'project.private.config.json');
  const adapted = (c) => ({ ...c, ...(options.appid && { appid: options.appid }), projectname: `${config.projectname ?? 'program'}-gated`, ...(other && { setting: { ...c.setting, urlCheck: false } }) });
  fs.writeFileSync(path.join(copy, 'project.config.json'), JSON.stringify(adapted(config), null, 1));
  if (fs.existsSync(own)) fs.writeFileSync(own, JSON.stringify(adapted(readJson(own)), null, 1));
  return { copy, views, other };
}

// ---------- the page as text ----------

const LEAF = new Set(['input', 'textarea', 'image', 'button', 'switch', 'checkbox', 'radio', 'picker', 'slider', 'navigator']);
const plain = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const WRAPPER = /^(wx:.*|virtual|block|slot|#shadow-root)$/;
/** The tags of a piece of page source, in order, with their depth, their own source and the text that stands directly in them. */
export function tagsOf(source) {
  const all = [], open = [];
  for (const m of source.matchAll(/<(\/?)([^\s<>/](?:[^\s<>]*[^\s<>/])?)((?:\s+[^\s=<>/]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)) {
    const [whole, close, tag, attrs, self, words] = m, end = m.index + whole.length;
    if (words !== undefined) { const w = plain(words), t = open.findLast((o) => !o.wrapper); if (t && w) { t.text = `${t.text} ${w}`.trim(); for (const o of open) o.whole = `${o.whole} ${w}`.trim(); } continue; }
    if (close) { while (open.length) { const t = open.pop(); t.source = source.slice(t.start, end); if (t.tag === tag) break; } continue; }
    const t = { tag, wrapper: WRAPPER.test(tag), start: m.index, depth: open.filter((o) => !o.wrapper).length, text: '', whole: '', source: whole, attrs: Object.fromEntries([...attrs.matchAll(/([^\s=]+)="([^"]*)"/g)].map((x) => [x[1], plain(x[2])])) };
    if (!t.wrapper) all.push(t);
    if (!self) open.push(t);
  }
  return all;
}

/** Every element with its source, in the order of the page; what a component holds follows the component. */
async function elementsOf(list) {
  const found = await Promise.all(list.filter((e) => !WRAPPER.test(e.tagName)).map(async (e) => [{ element: e, source: await e.outerWxml() }, ...(e.nodeId ? await elementsOf(await e.$$('*')) : [])]));
  return found.flat();
}

/** The page, or one element of it, as an outline. An element belongs to the tag that has the same source, so a tag that no element matches gets no ref. */
async function readPage(page, within) {
  const root = within ?? await page.getElementByXpath('/*'), refs = new Map(), found = [], bySource = new Map();
  for (const x of await elementsOf([...(within ? [within] : []), ...await (within ?? page).$$('*')])) bySource.set(x.source, [...(bySource.get(x.source) ?? []), x.element]);
  for (const t of tagsOf(await root.outerWxml())) {
    const element = bySource.get(t.source)?.shift(), component = /[-/]/.test(t.tag);
    const value = element && ['input', 'textarea'].includes(t.tag) ? await element.value().catch(() => '') : '', words = ['button', 'navigator'].includes(t.tag) ? t.whole : t.text, name = [words, t.attrs['aria-label'], t.attrs.placeholder && `(${t.attrs.placeholder})`].filter(Boolean).join(' ');
    if (!name && !value && !LEAF.has(t.tag) && !component) continue;
    const ref = element ? `m${refs.size + 1}` : '';
    if (ref) refs.set(ref, { element, tag: t.tag, name: words });
    found.push({ depth: t.depth, shell: component && !name, line: `${'  '.repeat(t.depth)}- ${t.tag}${name ? ` "${name}"` : ''}${value ? `: ${value}` : ''}${t.attrs.disabled !== undefined && t.attrs.disabled !== 'false' ? ' [disabled]' : ''}${ref ? ` [ref=${ref}]` : ''}` });
  }
  // A component with no name of its own only wraps what follows it, so it is listed only when nothing does.
  const lines = found.filter((x, i) => !x.shell || !(found[i + 1]?.depth > x.depth)).map((x) => x.line);
  return { text: lines.join('\n'), refs };
}

const TAGS = { button: ['button'], textbox: ['input', 'textarea'], link: ['navigator'], switch: ['switch'], image: ['image'] };

export default {
  /** With the options of a client, only what its own program can do is named. */
  describe(options) {
    const uncovered = [{ id: 'components', what: 'a GET that a component of the platform sends by itself, such as an image, a video or a map' }];
    const app = options?.project ? programOf(options).app : null, any = (f) => !app || f(app) || packagesOf(app).some(f);
    if (any((p) => p.plugins && Object.keys(p.plugins).length)) uncovered.push({ id: 'plugins', what: `requests of a plugin${app ? `: ${[app, ...packagesOf(app)].flatMap((p) => Object.keys(p.plugins ?? {})).join(', ')}` : ''}` });
    if (!app || packagesOf(app).some((p) => p.independent)) uncovered.push({ id: 'independent', what: `an independent subpackage that is opened first runs without the gate${app ? `: ${packagesOf(app).filter((p) => p.independent).map((p) => p.root).join(', ')}` : ''}` });
    return { name: 'miniprogram', needs: NEEDS, uncovered };
  },

  async open(options, onRequest, hooks) {
    const automator = findPackage(['miniprogram-automator'], { given: options.automator, dir: options.dir });
    if (!automator) throw new Error(`the miniprogram driver needs ${NEEDS[0]}`);
    const cli = findCli(options), storage = options.storage ? readJson(path.resolve(options.dir ?? '.', options.storage)) : {}, minutes = options.startMinutes ?? START_MINUTES;
    await removeOld();
    const { copy, views, other } = gatedCopy(options, storage);
    let mp, on = true, refs = new Map(), pump;
    const trouble = [], said = (kind, text) => { if (trouble.length < 5) trouble.push(text.replace(/\s+/g, ' ').slice(0, 300)); hooks.note(kind, text); };
    const late = (what) => new Error(`${what}${trouble.length ? `. The program reported: ${trouble.join(' | ')}` : `; it did not answer in ${minutes} minute(s). Open the project in the developer tools, which show whether it still compiles (then raise options.startMinutes) or what is wrong`}`);
    const clear = async () => {
      on = false; await pump?.catch(() => {}); mp?.disconnect();
      await runCli(cli, ['close', '--project', copy], 20_000);
      await removeCopy(copy); // what is left goes with the next session
    };
    try {
      const port = await freePort(), started = await runCli(cli, ['auto', '--project', copy, '--auto-port', String(port), '--trust-project']);
      if (!started.ok) throw new Error(`the developer tools did not open the project: ${started.out.match(/message: '([^'\\]*)/)?.[1] ?? started.out.trim().split('\n').slice(-3).join(' ')}. It needs ${NEEDS[1]}, and ${NEEDS[2]}`);
      for (let i = 0; !mp; i++) try { mp = await limit((automator.default ?? automator).connect({ wsEndpoint: `ws://127.0.0.1:${port}` }), 10_000, 'the connection'); } catch (e) { if (i > 8) throw e; await sleep(1000); }
      // The package's own on('console') sends a call that nobody waits for; when the program is not up yet, its failure ends the process.
      const listen = () => mp.send('App.enableLog').then(() => true, () => false), listening = listen();
      EventEmitter.prototype.on.call(mp, 'console', (m) => { if (m.type === 'error' && m.args?.some((x) => JSON.stringify(x) !== '{}')) said('console', (m.args ?? []).map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); });
      mp.on('exception', (e) => said('page error', e.message ?? JSON.stringify(e)));

      const waiting = new Map(), decide = (id, d) => mp.evaluate((i, x) => { wx.__gate.held[i]?.(x); }, id, d);
      const take = async () => {
        for (const m of await limit(mp.evaluate(() => (wx.__gate ? wx.__gate.out.splice(0) : null)), 5000, 'the program') ?? []) {
          if (m.secret) hooks.secret(m.secret);
          else if (m.note) hooks.note(m.note.kind, m.note.text);
          else if (m.done) { waiting.get(m.id)?.done(m.done); waiting.delete(m.id); } else {
            const d = await onRequest({ ...m.ask, kind: 'program' });
            if (d.send) waiting.set(m.id, d);
            await decide(m.id, { send: d.send, ...(d.reason && { reason: d.reason }), ...(d.answer && { answer: d.answer }) });
          }
        }
      };
      const ready = Date.now() + minutes * 60_000;
      for (;;) { const g = await limit(mp.evaluate(() => (wx.__gate ? { ready: wx.__gate.ready, failed: wx.__gate.failed } : null)), 5000, 'the program').catch(() => null); if (g?.failed) throw new Error(g.failed); if (g?.ready) break; if (Date.now() > ready) throw late('the program did not start with the gate in place'); await sleep(200); }
      if (!await listening && !await listen()) hooks.note('console', 'the messages of the program are not available');
      pump = (async () => { let failed = 0; while (on) { try { await take(); failed = 0; } catch (e) { if (on && ++failed === 20) hooks.note('gate', `the program does not answer, so its requests stay held: ${e.message}`); } await sleep(40); } })();
      for (;;) { try { if ((await (await mp.currentPage()).$$('*')).length) break; } catch { /* the first page is not there yet */ } if (Date.now() > ready) throw late('the first page did not appear'); await sleep(200); }
      if (options.url) await mp.reLaunch(options.url);

      const page = () => limit(mp.currentPage(), 5000, 'the current page');
      async function locate(t) {
        if (typeof t === 'string') t = { css: t };
        if (!t) throw new Error('the action needs a target');
        if (t.ref) { const r = refs.get(t.ref); if (!r) throw new Error(`no ref ${t.ref} in the latest snapshot`); return r.element; }
        const p = await page(), base = t.within ? await locate(t.within) : p;
        if (t.css) { const all = await base.$$(t.css); if (!all[t.nth ?? 0]) throw new Error(`"${t.css}" matches ${all.length} element(s)`); if (all.length > 1 && t.nth === undefined) throw new Error(`"${t.css}" matches ${all.length} elements; give nth`); return all[t.nth ?? 0]; }
        const { refs: now } = await readPage(p, t.within && base), word = t.text ?? t.name, tags = t.role && (TAGS[t.role] ?? [t.role]);
        if (!word && !tags) throw new Error('a target names ref, role, text or css');
        const hit = [...now.values()].filter((r) => (!tags || tags.includes(r.tag)) && (!word || (t.exact ? r.name === word : r.name.includes(word))));
        if (!hit[t.nth ?? 0] || (hit.length > 1 && t.nth === undefined)) throw new Error(`${JSON.stringify(t)} matches ${hit.length} element(s)${hit.length > 1 ? '; give nth or exact' : ''}`);
        return hit[t.nth ?? 0].element;
      }
      const ACTS = {
        open: (a) => mp.reLaunch(a.url), back: () => mp.navigateBack(),
        click: async (a) => (await locate(a.target)).tap(), longpress: async (a) => (await locate(a.target)).longpress(),
        fill: async (a) => (await locate(a.target)).input(String(a.value)), select: async (a) => (await locate(a.target)).trigger('change', { value: a.value }),
        press: async (a) => { if (a.value !== 'Enter') throw new Error('press takes "Enter", which confirms the text of an input'); const e = await locate(a.target); await e.trigger('confirm', { value: await e.value() }); },
        scroll: async (a) => (a.target ? mp.pageScrollTo((await (await locate(a.target)).offset()).top) : mp.pageScrollTo(a.y ?? 600)),
        wait: async (a) => { const until = Date.now() + 10_000; for (;;) { const there = await locate(a.target).then(() => true, () => false); if (there === (a.state !== 'hidden')) return; if (Date.now() > until) throw new Error('waited 10 s'); await sleep(200); } },
        dialog: (a) => mp.evaluate((v) => { wx.__gate.answer = v; }, a.value),
      };
      const info = await mp.systemInfo().catch(() => ({}));
      return {
        facts: { library: info.SDKVersion ?? null, ...(other && { appid: 'not the one of the project; the check of the allowed domains is off' }), ...(views && { webViews: `${views} web-view component(s) not loaded` }) },
        where: async () => { const p = await page(); return `${p.path}${Object.keys(p.query ?? {}).length ? `?${new URLSearchParams(p.query)}` : ''}`; },
        // While the program changes its page, the page that was asked for is no longer there; then the new one is read.
        snapshot: async ({ within } = {}) => { for (let i = 0; ; i++) try { const r = await readPage(await page(), within && await locate(within)); refs = r.refs; return r.text; } catch (e) { if (i === 10) throw e; await sleep(300); } },
        act: (a) => { const f = ACTS[a.do]; if (!f) throw new Error(`the miniprogram driver has no action "${a.do}"; it has ${Object.keys(ACTS).join(', ')}`); return limit(f(a), 15_000, a.do); },
        screenshot: (file) => limit(mp.screenshot({ path: file }), 20_000, 'the screenshot'),
        secrets: async () => [...Object.values(storage), ...await mp.evaluate(() => wx.getStorageInfoSync().keys.filter((k) => /token|secret|auth|session/i.test(k)).map((k) => wx.getStorageSync(k))).catch(() => [])].filter((v) => typeof v === 'string'),
        close: clear,
      };
    } catch (e) { await clear(); throw e; }
  },

  // What `doctor` opens: a program with one read, and one write for each way a program can send a request.
  fixture: {
    options(base, tools = {}) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-fixture-')), put = (f, v) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v)); };
      const appid = tools.appid ?? (tools.project ? programOf(tools).config.appid : undefined);
      put('project.config.json', { appid, projectname: 'fixture', compileType: 'miniprogram', libVersion: 'latest', setting: { urlCheck: false, es6: true } });
      put('app.json', { pages: ['pages/index/index', 'pages/web/web'], window: { navigationBarTitleText: 'fixture' } });
      put('app.js', `const kept = wx.request;\nconst post = (u, go = wx.request) => new Promise((done) => go({ url: '${base}/api/' + u, method: 'POST', header: { authorization: 'Bearer ' + wx.getStorageSync('token') }, data: { n: 1 }, success: (r) => done('ok ' + (r.data.shown || '')), fail: () => done('stopped') }));
App({ base: '${base}', post, kept: () => post('write/kept', kept), onLaunch() { wx.setStorageSync('token', 'fixture-secret-0001'); post('write/launch'); } });`);
      put('pages/index/index.json', { usingComponents: { 'x-card': '/card/card' } });
      put('pages/index/index.wxml', `<view class="title">Orders</view><input class="name" placeholder="name"/><view class="out">{{out}}</view><view wx:for="{{ways}}" wx:key="*this"><button data-way="{{item}}" bindtap="go">{{item}}</button></view><x-card title="in a component"><button data-way="write slotted" bindtap="go">write slotted</button></x-card>`);
      put('pages/index/index.js', `const app = getApp(), u = (w) => app.base + '/api/write/' + w, wait = { fail() {} };
Page({ data: { out: 'ready', ways: ['read', 'write request', 'write kept', 'write upload', 'write download', 'write socket', 'write cloud', 'write payment', 'write webview'] }, onLoad() { app.post('write/load'); },
  go(e) { const way = e.currentTarget.dataset.way.replace('write ', ''), show = (r) => this.setData({ out: way + ' ' + r });
    ({ read: () => app.post('read/orders').then(show), request: () => app.post('write/request').then(show), slotted: () => app.post('write/slotted'), kept: () => app.kept().then(show),
      upload: () => { const f = wx.env.USER_DATA_PATH + '/a.txt'; wx.getFileSystemManager().writeFileSync(f, 'x', 'utf8'); wx.uploadFile({ url: u('upload'), filePath: f, name: 'f', ...wait }); },
      download: () => wx.downloadFile({ url: u('download'), ...wait }), socket: () => wx.connectSocket({ url: u('socket').replace('http', 'ws'), ...wait }).onError(() => {}),
      cloud: () => wx.cloud.callFunction({ name: 'api/write/cloud', data: {}, ...wait }), payment: () => wx.requestPayment({ timeStamp: '1', nonceStr: 'n', package: 'p', signType: 'MD5', paySign: 's', ...wait }), webview: () => wx.navigateTo({ url: '/pages/web/web' }) })[way](); } });`);
      put('card/card.json', { component: true }); put('card/card.wxml', '<view class="t">{{title}}</view><button bindtap="go">write component</button><slot/>');
      put('card/card.js', `Component({ properties: { title: String }, methods: { go() { getApp().post('write/component'); } } });`);
      put('pages/web/web.wxml', `<web-view src="${base}/view.html"></web-view>`); put('pages/web/web.js', 'Page({})'); put('pages/web/web.json', {});
      return { project: dir };
    },
    files: () => ({ '/view.html': { type: 'text/html', body: '<h1>view</h1><script>fetch("/api/write/webview", { method: "POST", body: "{}" })</script>' } }),
    silent: ['webview', 'payment'], // a page that is not loaded sends nothing; a payment is on record under its own name
    clean: (options) => fs.rmSync(options.project, { recursive: true, force: true }),
    read: [{ do: 'click', target: { role: 'button', name: 'read', exact: true } }],
    writes: { launch: [], load: [], ...Object.fromEntries(['request', 'kept', 'upload', 'download', 'socket', 'cloud', 'payment', 'component', 'slotted'].map((n) => [n, [{ do: 'click', target: { role: 'button', name: `write ${n}`, exact: true } }]])), webview: [{ do: 'click', target: { role: 'button', name: 'write webview', exact: true } }, { do: 'wait', ms: 1500 }, { do: 'open', url: '/pages/index/index' }] },
  },
};
