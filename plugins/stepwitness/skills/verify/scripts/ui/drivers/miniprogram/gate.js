// Runs inside the copy of the mini program, before its first line. It holds each request until the host has decided;
// with no host, nothing leaves. CONFIG is written above this line by the driver.
const box = { out: [], held: {}, n: 0, answer: 'dismiss', ready: false, failed: null };
wx.__gate = box;
const PLATFORM = 'https://weixin.invalid/';
const say = (kind, text) => box.out.push({ note: { kind, text } });
const text = (v) => (v === undefined || v === null ? null : typeof v === 'string' ? v : v instanceof ArrayBuffer ? `${v.byteLength} bytes` : JSON.stringify(v));

/** Ask the host about one request; `go(report)` sends it, `stop(decision)` answers the caller without sending. */
function ask(request, go, stop) {
  const id = ++box.n;
  box.held[id] = (d) => { delete box.held[id]; if (d.send) go((done) => box.out.push({ id, done })); else stop(d); };
  box.out.push({ id, ask: request });
}
const replace = (on, name, value) => { Object.defineProperty(on, name, { value, configurable: true, writable: true }); if (on[name] !== value) { box.failed = `the gate could not replace ${name}`; throw new Error(box.failed); } };

/** Stands for a task whose request has yet to be decided: calls on it reach the real task once there is one. */
function taskOf(methods) {
  const waiting = [], task = { real: null, handlers: {} }, face = {};
  for (const m of methods) face[m] = (...a) => { if (/^on[A-Z]/.test(m)) (task.handlers[m] ??= []).push(a[0]); if (task.real) return task.real[m]?.(...a); waiting.push([m, a]); };
  task.start = (real) => { task.real = real; for (const [m, a] of waiting) real?.[m]?.(...a); };
  task.face = face;
  return task;
}
/** Answers in the way of the platform: by callbacks, or by a promise when the caller gives none. */
function answered(name, o, run) {
  const end = (ok, r) => { (ok ? o.success : o.fail)?.(r); o.complete?.(r); };
  if (o.success || o.fail || o.complete) return run(end);
  return new Promise((yes, no) => run((ok, r) => (ok ? yes(r) : no(r))));
}

const query = (o) => { if ((o.method || 'GET').toUpperCase() !== 'GET' || !o.data || typeof o.data !== 'object') return o.url; return o.url + (o.url.includes('?') ? '&' : '?') + Object.keys(o.data).map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(text(o.data[k]) ?? '')}`).join('&'); };
const NETWORK = {
  request: (o) => ({ method: (o.method || 'GET').toUpperCase(), url: query(o), headers: o.header || {}, body: (o.method || 'GET').toUpperCase() === 'GET' ? null : text(o.data) }),
  uploadFile: (o) => ({ method: 'POST', url: o.url, headers: o.header || {}, body: JSON.stringify({ ...o.formData, '(file)': o.name }) }),
  downloadFile: (o) => ({ method: 'GET', url: o.url, headers: o.header || {}, body: null }),
};
for (const name of Object.keys(NETWORK)) {
  const real = wx[name];
  if (!real) continue;
  replace(wx, name, (o) => {
    const task = taskOf(['abort', 'onProgressUpdate', 'offProgressUpdate', 'onHeadersReceived', 'offHeadersReceived', 'onChunkReceived', 'offChunkReceived']);
    const fail = (why) => { const e = { errMsg: `${name}:fail ${why}` }; o.fail?.(e); o.complete?.(e); };
    ask(NETWORK[name](o), (report) => task.start(real.call(wx, { ...o,
      success: (r) => { report({ status: r.statusCode, body: name === 'downloadFile' ? '' : text(r.data) ?? '' }); o.success?.(r); },
      fail: (e) => { report({ error: e.errMsg }); o.fail?.(e); } })),
    (d) => { if (d.answer && d.answer !== 'offline') { const r = { statusCode: d.answer.status, data: d.answer.body ?? {}, header: {}, errMsg: `${name}:ok` }; o.success?.(r); o.complete?.(r); } else fail(d.reason ?? 'the network is off'); });
    return task.face;
  });
}

const connect = wx.connectSocket;
if (connect) replace(wx, 'connectSocket', (o) => {
  const task = taskOf(['send', 'close', 'onOpen', 'onClose', 'onError', 'onMessage']);
  ask({ method: 'WS', url: o.url.replace(/^ws/, 'http'), headers: o.header || {}, body: null }, (report) => { task.start(connect.call(wx, o)); report({ status: 101 }); },
    (d) => { const e = { errMsg: `connectSocket:fail ${d.reason ?? 'the network is off'}` }; o.fail?.(e); o.complete?.(e); for (const f of task.handlers.onError ?? []) f(e); for (const f of task.handlers.onClose ?? []) f({ code: 1006, reason: e.errMsg }); });
  return task.face;
});
for (const name of ['createTCPSocket', 'createUDPSocket']) if (wx[name]) replace(wx, name, () => { say('gate', `${name} is not available in the session`); throw new Error(`${name}: stopped by the gate`); });

// What asks the platform to act for the user, and the cloud of the platform, are requests like any other.
const held = (on, name, path, body) => { const real = on[name]; return typeof real !== 'function' ? real : (o = {}) => answered(name, o, (end) => ask({ method: 'POST', url: PLATFORM + path(o), headers: {}, body: text(body(o)) },
  (report) => real.call(on, { ...o, success: (r) => { report({ status: 200, body: text(r) }); end(true, r); }, fail: (e) => { report({ error: e.errMsg }); end(false, e); }, complete: undefined }),
  (d) => end(false, { errMsg: `${name}:fail ${d.reason ?? 'the network is off'}` }))); };
for (const name of ['requestPayment', 'requestVirtualPayment', 'requestOrderPayment', 'requestPluginPayment', 'requestMerchantTransfer', 'requestSubscribeMessage', 'navigateToMiniProgram', 'openEmbeddedMiniProgram', 'addCard']) if (wx[name]) replace(wx, name, held(wx, name, () => name, (o) => o));
const cloud = wx.cloud;
if (cloud) {
  // The members of the cloud cannot be replaced one by one, so the whole object is; a member that is not known here is stopped.
  const known = { init: (...a) => cloud.init(...a), callFunction: held(cloud, 'callFunction', (o) => `cloud/${o.name}`, (o) => o.data ?? {}), callContainer: held(cloud, 'callContainer', (o) => `container${o.path ?? ''}`, (o) => o.data ?? {}) };
  for (const name of ['uploadFile', 'deleteFile', 'downloadFile', 'getTempFileURL']) known[name] = held(cloud, name, () => `cloud-file/${name}`, (o) => ({ cloudPath: o.cloudPath, fileID: o.fileID, fileList: o.fileList }));
  replace(wx, 'cloud', new Proxy({}, { get: (_, name) => (Object.hasOwn(known, name) ? known[name] : typeof cloud[name] !== 'function' ? undefined
    : function () { say('gate', `cloud.${String(name)} is not available in the session`); throw new Error(`cloud.${String(name)}: stopped by the gate`); }) }));
}

// The code of a login stands for the user for some minutes. The host learns it before the program can send it.
const login = wx.login;
if (login) replace(wx, 'login', (o = {}) => answered('login', o, (end) => login.call(wx, { ...o, success: (r) => { box.out.push({ secret: r.code }); end(true, r); }, fail: (e) => end(false, e), complete: undefined })));

// Dialogs of the platform lie outside the page, so the session answers them.
replace(wx, 'showModal', (o = {}) => answered('showModal', o, (end) => { const yes = box.answer === 'accept'; say('dialog', `modal "${[o.title, o.content].filter(Boolean).join(': ')}", answer ${box.answer}`); end(true, { errMsg: 'showModal:ok', confirm: yes, cancel: !yes }); }));
replace(wx, 'showActionSheet', (o = {}) => answered('showActionSheet', o, (end) => { const i = (o.itemList ?? []).indexOf(box.answer); say('dialog', `choices ${JSON.stringify(o.itemList)}, answer ${box.answer}`); if (i < 0) end(false, { errMsg: 'showActionSheet:fail cancel' }); else end(true, { errMsg: 'showActionSheet:ok', tapIndex: i }); }));
const toast = wx.showToast;
if (toast) replace(wx, 'showToast', (o = {}) => { say('toast', String(o.title)); return toast.call(wx, o); });

for (const [k, v] of Object.entries(CONFIG.storage)) wx.setStorageSync(k, v);
box.ready = true;
