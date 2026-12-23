// The driver for web pages: Playwright with a Chromium browser. It knows browsers and nothing about a project.
import fs from 'node:fs';
import path from 'node:path';
import { findPackage } from '../packages.mjs';

const NEEDS = ['the npm package playwright or playwright-core, in the project or installed globally', 'Chrome, Edge or the Chromium of Playwright'];

function findPlaywright(options) {
  const found = findPackage(['playwright', 'playwright-core', '@playwright/test'], { given: options.playwright, dir: options.dir });
  if (!found) throw new Error(`the web driver needs ${NEEDS[0]}`);
  return found;
}

async function launch(chromium, options, args) {
  const base = { headless: options.headless !== false, args, ...(options.proxy && !['auto', 'system', 'direct'].includes(options.proxy) && { proxy: { server: options.proxy } }) };
  const choices = options.executablePath ? [{ executablePath: options.executablePath }] : options.channel ? [{ channel: options.channel }] : [{ channel: 'chrome' }, { channel: 'msedge' }, {}];
  let last;
  for (const c of choices) try { return await chromium.launch({ ...base, ...c }); } catch (e) { last = e; }
  throw new Error(`the web driver needs ${NEEDS[1]}: ${last.message.split('\n')[0]}`);
}

/** The cookies of a file that holds one Cookie header line, for the address the project names. */
const cookiesOf = (text, url) => text.trim().replace(/^cookie:\s*/i, '').split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf('='); return { name: c.slice(0, i), value: c.slice(i + 1), url }; });

function locate(root, t) {
  if (typeof t === 'string') return root.locator(t);
  if (!t) throw new Error('the action needs a target');
  const base = t.within ? locate(root, t.within) : root;
  const l = t.ref ? base.locator(`aria-ref=${t.ref}`) : t.role ? base.getByRole(t.role, { ...(t.name !== undefined && { name: t.name }), ...(t.exact && { exact: true }) })
    : t.label ? base.getByLabel(t.label, { exact: !!t.exact }) : t.placeholder ? base.getByPlaceholder(t.placeholder, { exact: !!t.exact })
      : t.text ? base.getByText(t.text, { exact: !!t.exact }) : t.testId ? base.getByTestId(t.testId) : t.css ? base.locator(t.css) : null;
  if (!l) throw new Error('a target names ref, role, label, placeholder, text, testId or css');
  return t.nth !== undefined ? l.nth(t.nth) : l;
}

// Requests of these never pass the browser's interception, so the page does not get them. A page that checks for them falls back.
const REMOVED = ['SharedWorker', 'WebTransport', 'fetchLater'];

/** A password goes to the host first, so that no record holds it. */
const typed = async (l, a, s) => { if (await l.evaluate((e) => e.type === 'password')) s.secret(String(a.value), { whole: true }); return String(a.value); };

const ACTS = {
  open: (p, a, s) => s.goto(a.url), back: (p) => p.goBack(), forward: (p) => p.goForward(), reload: (p) => p.reload(),
  click: (p, a) => locate(p, a.target).click({ button: a.button, clickCount: a.count }), hover: (p, a) => locate(p, a.target).hover(),
  fill: async (p, a, s) => { const l = locate(p, a.target); return l.fill(await typed(l, a, s)); }, type: async (p, a, s) => { const l = locate(p, a.target); return l.pressSequentially(await typed(l, a, s)); },
  press: (p, a) => (a.target ? locate(p, a.target).press(a.value) : p.keyboard.press(a.value)),
  select: (p, a) => locate(p, a.target).selectOption(a.value), check: (p, a) => locate(p, a.target).check(), uncheck: (p, a) => locate(p, a.target).uncheck(),
  upload: async (p, a) => { const l = locate(p, a.target); if (await l.evaluate((e) => e.matches('input[type=file]'))) return l.setInputFiles(a.value); const [c] = await Promise.all([p.waitForEvent('filechooser'), l.click()]); return c.setFiles(a.value); },
  scroll: (p, a) => (a.target ? locate(p, a.target).scrollIntoViewIfNeeded() : p.mouse.wheel(a.x ?? 0, a.y ?? 600)),
  wait: (p, a) => locate(p, a.target).waitFor({ state: a.state ?? 'visible' }),
  dialog: (p, a, s) => { s.answer = a.value; },
  closePage: (p, a, s) => { if (p === s.main) throw new Error('only the first page is open'); return p.close(); },
};

export default {
  describe: () => ({ name: 'web', needs: NEEDS, uncovered: [
    { id: 'redirect', what: 'the browser follows server redirects before the session can stop them' },
    { id: 'workerSocket', what: 'a WebSocket opened by a worker is outside interception and recording' },
  ] }),

  async open(options, onRequest, hooks) {
    const { chromium } = findPlaywright(options);
    const pending = new Map(), state = { answer: 'dismiss', secret: hooks.secret };
    let browser, context, page;
    const cookies = options.cookies ? cookiesOf(fs.readFileSync(path.resolve(options.dir ?? '.', options.cookies.file), 'utf8'), options.cookies.url) : [];
    for (const c of cookies) hooks.secret(c.value); // before the first request of the page can carry one
    const first = (r) => { while (r.redirectedFrom()) r = r.redirectedFrom(); return r; };

    async function start(direct) {
      browser = await launch(chromium, options, [...(options.args ?? []), ...(direct ? ['--no-proxy-server'] : [])]);
      context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, ...options.context, serviceWorkers: 'block' });
      context.setDefaultTimeout(options.timeoutMs ?? 10_000);
      context.setDefaultNavigationTimeout(options.navigationTimeoutMs ?? 30_000);
      if (cookies.length) await context.addCookies(cookies);
      if (options.initScript) await context.addInitScript({ path: path.resolve(options.dir ?? '.', options.initScript) });
      if (options.inject) { await context.exposeFunction(options.inject.name, options.inject.call); await context.addInitScript({ content: options.inject.script }); } // for a driver that builds on this one
      await context.addInitScript((names) => { for (const n of names) delete globalThis[n]; }, REMOVED);
      await context.route(() => true, async (route) => {
        const r = route.request();
        const d = await onRequest({ method: r.method(), url: r.url(), headers: r.headers(), body: r.postData(), kind: r.resourceType() });
        if (d.send) { pending.set(r, d); return route.continue(); }
        if (r.resourceType() === 'document') state.stopped = true;
        if (d.answer && d.answer !== 'offline') return route.fulfill({ status: d.answer.status, contentType: 'application/json', headers: { 'access-control-allow-origin': r.headers().origin ?? '*', 'access-control-allow-credentials': 'true' }, body: typeof d.answer.body === 'string' ? d.answer.body : JSON.stringify(d.answer.body ?? {}) });
        return route.abort(d.answer === 'offline' ? 'internetdisconnected' : 'blockedbyclient');
      });
      // The page reports a URL, while close callbacks belong to one route instance.
      // Overlapping handshakes cannot be paired by their order of completion.
      const sockets = new Map();
      await context.routeWebSocket(() => true, async (ws) => {
        const d = await onRequest({ method: 'WS', url: ws.url().replace(/^ws/, 'http'), headers: {}, body: null, kind: 'websocket' });
        if (!d.send) return ws.close({ code: 1008, reason: 'stopped by the gate' });
        const url = ws.url(), group = sockets.get(url) ?? new Map();
        group.set(ws, d.done);
        sockets.set(url, group);
        const remove = (error) => {
          const done = group.get(ws);
          if (!group.delete(ws)) return;
          if (!group.size) sockets.delete(url);
          done?.({ error });
        };
        const server = ws.connectToServer();
        server.onClose((code, reason) => {
          remove('the connection did not open'); // after an opening, this changes nothing
          ws.close({ code, reason }).catch(() => {});
        });
        ws.onClose((code, reason) => {
          remove('the client closed before the opening was confirmed');
          server.close({ code, reason }).catch(() => {});
        });
        if (group.size > 1) {
          // Ignore late open signals until all overlapping routes have closed.
          for (const [route, done] of group) {
            group.set(route, null);
            done?.({ error: 'overlapping connections to the same address' });
          }
        }
      });
      // Only the page learns that a socket is open, so it tells.
      await context.exposeFunction('__sessionSocketOpen', (url) => {
        const group = sockets.get(url);
        if (group?.size !== 1) return;
        const [done] = group.values();
        if (!done) return;
        group.clear();
        sockets.delete(url);
        done({ status: 101 });
      });
      await context.addInitScript(() => { const tell = globalThis.__sessionSocketOpen; globalThis.WebSocket = new Proxy(WebSocket, { construct(of, args, as) { const s = Reflect.construct(of, args, as); s.addEventListener('open', () => tell(s.url)); return s; } }); });
      context.on('request', (r) => { if (r.redirectedFrom()) hooks.followed({ method: r.method(), url: r.url(), headers: r.headers(), body: r.postData() }); });
      const finish = async (r, failed) => {
        if (r.redirectedTo()) return;
        const root = first(r), d = pending.get(root);
        if (!d) return;
        pending.delete(root);
        if (failed) return d.done({ error: r.failure()?.errorText ?? 'failed' });
        const res = await r.response().catch(() => null), type = res?.headers()['content-type'] ?? '';
        const body = res && /json|text\/plain|xml/i.test(type) ? await res.text().catch(() => '') : '';
        d.done(res ? { status: res.status(), body } : { error: 'no answer' });
      };
      context.on('requestfinished', (r) => finish(r, false));
      context.on('requestfailed', (r) => finish(r, true));
      context.on('page', watch);
      page = state.main = await context.newPage();
    }
    /** A new page whose document was stopped stays empty; the actions go back to the page that opened it. */
    async function leaveEmpty() {
      if (page === state.main || !state.stopped || !/^(about:blank|chrome-error:.*)?$/.test(page.url())) return;
      state.stopped = false;
      hooks.note('page', 'the document of the new page was stopped, so the page was closed');
      await page.close();
    }
    function watch(p) {
      if (page && p !== page) { hooks.note('page', `a new page opened; the actions go to it until it closes`); const back = page; page = p; p.on('close', () => { if (page === p) page = back; }); }
      p.on('console', (m) => { if (m.type() === 'error') hooks.note('console', m.text()); });
      p.on('pageerror', (e) => hooks.note('page error', e.message));
      p.on('dialog', async (d) => { hooks.note('dialog', `${d.type()} "${d.message()}", answer ${state.answer}`); await (state.answer === 'accept' ? d.accept() : d.dismiss()).catch(() => {}); });
      p.on('worker', (w) => hooks.note('worker', `the page started ${w.url()}; a WebSocket that it opens is neither stopped nor on record`));
      p.on('download', (d) => hooks.note('download', d.suggestedFilename()));
    }
    /** The page as text, without what stands in a password field. */
    async function outline(root, depth) {
      const text = await root.ariaSnapshot({ mode: 'ai', ...(depth && { depth }) });
      const held = (await Promise.all(page.frames().map((f) => f.locator('input[type=password]').evaluateAll((all) => all.map((e) => e.value)).catch(() => [])))).flat().filter(Boolean);
      for (const v of held) hooks.secret(v, { whole: true });
      if (!held.length) return text;
      // Another field can show the same text, so the element behind the line decides; one that cannot be asked counts as a password.
      const shown = held.flatMap((v) => [`: ${v}`, `: ${JSON.stringify(v)}`]), out = [];
      let ref;
      for (const l of text.split('\n')) {
        ref = /\[ref=(\w+)\]/.exec(l)?.[1] ?? ref;
        const s = shown.find((x) => l.endsWith(x)), hide = s && await page.locator(`aria-ref=${ref}`).evaluate((e) => e.type === 'password', null, { timeout: 1000 }).catch(() => true);
        out.push(hide ? `${l.slice(0, -s.length)}: ***` : l);
      }
      return out.join('\n');
    }
    state.goto = async (url) => { const res = await page.goto(new URL(url, options.url).href, { waitUntil: 'domcontentloaded' }); return res?.status(); };

    const mode = options.proxy ?? 'auto', facts = { network: mode === 'auto' ? 'the proxy settings of the system' : mode };
    const attempt = async () => { try { const s = await state.goto(options.url); return [502, 503, 504].includes(s) ? `HTTP ${s}` : null; } catch (e) { return e.message.split('\n')[0]; } };
    try {
      await start(mode === 'direct');
      let problem = await attempt();
      if (problem && mode === 'auto') {
        await browser.close(); for (const d of pending.values()) d.done({ error: 'the browser was opened again' }); pending.clear(); page = undefined;
        await start(true);
        const again = await attempt();
        if (!again) { facts.network = 'direct'; hooks.note('network', `the page did not open through the system's proxy settings (${problem}); it opened with a direct connection`); }
        problem = again && `${problem}; with a direct connection: ${again}`;
      }
      if (problem) throw new Error(`${options.url} did not open: ${problem}`);
    } catch (e) { await browser?.close().catch(() => {}); throw e; }
    facts.browser = `${browser.browserType().name()} ${browser.version()}`;

    return {
      facts,
      where: () => page.url(),
      snapshot: async ({ within, depth } = {}) => { await leaveEmpty(); return outline(within ? locate(page, within) : page, depth); },
      act: async (a) => { await leaveEmpty(); const f = ACTS[a.do]; if (!f) throw new Error(`the web driver has no action "${a.do}"; it has ${Object.keys(ACTS).join(', ')}`); return f(page, a, state); },
      screenshot: (file) => page.screenshot({ path: file }),
      secrets: async () => { const s = await context.storageState(); return [...s.cookies.map((c) => c.value), ...s.origins.flatMap((o) => o.localStorage.filter((x) => /token|secret|auth|session/i.test(x.name)).map((x) => x.value))]; },
      close: () => browser.close(),
    };
  },

  // What `doctor` opens: a page with one read, and one write for each way a page can send a request.
  fixture: {
    options: (base) => ({ url: `${base}/fixture`, proxy: 'direct' }),
    files: () => ({
      '/fixture': { type: 'text/html; charset=utf-8', body: `<!doctype html><title>fixture</title><h1>Orders</h1><p id="out">ready</p><iframe src="/frame.html" title="frame"></iframe><iframe name="sink" title="sink"></iframe>
<button onclick="go('/api/read/orders','read')">read</button>
<script>
const out = document.getElementById('out'), post = (u) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + localStorage.token }, body: '{"n":1}' });
localStorage.token = 'fixture-secret-0001';
const go = (u, n) => post(u).then((r) => r.json()).then((j) => { out.textContent = n + ' ok ' + (j.shown || ''); }, () => { out.textContent = n + ' stopped'; });
const ways = {
  fetch: () => go('/api/write/fetch', 'fetch'), xhr: () => { const x = new XMLHttpRequest(); x.open('POST', '/api/write/xhr'); x.send('{}'); }, beacon: () => navigator.sendBeacon('/api/write/beacon', '{}'),
  keepalive: () => fetch('/api/write/keepalive', { method: 'POST', body: '{}', keepalive: true }).catch(() => {}), image: () => { new Image().src = '/api/write/image?n=1'; },
  form: () => { const f = document.createElement('form'); f.method = 'post'; f.action = '/api/write/form'; f.target = 'sink'; document.body.append(f); f.submit(); },
  frame: () => frames[0].postMessage('go', '*'), worker: () => new Worker('/worker.js'), shared: () => new SharedWorker('/worker.js?shared'),
  later: () => fetchLater('/api/write/later', { method: 'POST', body: '{}', activateAfter: 0 }), ping: () => { const a = document.createElement('a'); a.href = '#x'; a.ping = '/api/write/ping'; a.textContent = 'p'; document.body.append(a); a.click(); },
  socket: () => { const s = new WebSocket(location.origin.replace('http', 'ws') + '/api/write/socket'); s.onopen = () => s.send('x'); },
  events: () => new EventSource('/api/write/events'), popup: () => window.open('/popup.html'),
};
for (const n of Object.keys(ways)) { const b = document.createElement('button'); b.textContent = 'write ' + n; b.onclick = ways[n]; document.body.append(b); }
</script>` },
      '/frame.html': { type: 'text/html', body: '<script>onmessage = () => fetch("/api/write/frame", { method: "POST", body: "{}" }).catch(() => {})</script>' },
      '/popup.html': { type: 'text/html', body: '<h1>popup</h1><script>fetch("/api/write/popup", { method: "POST", body: "{}" }).catch(() => {})</script>' },
      '/worker.js': { type: 'text/javascript', body: 'const f = () => fetch("/api/write/" + (location.search ? "shared" : "worker"), { method: "POST", body: "{}" }).catch(() => {}); f();' },
    }),
    reads: ['GET /frame.html', 'GET /popup.html'],
    silent: ['shared', 'later'], // removed from the page, so there is no request to record
    read: [{ do: 'click', target: { role: 'button', name: 'read', exact: true } }],
    writes: Object.fromEntries(['fetch', 'xhr', 'beacon', 'keepalive', 'image', 'form', 'frame', 'worker', 'shared', 'later', 'ping', 'socket', 'events', 'popup'].map((n) => [n, [{ do: 'click', target: { role: 'button', name: `write ${n}`, exact: true } }]])),
  },
};
