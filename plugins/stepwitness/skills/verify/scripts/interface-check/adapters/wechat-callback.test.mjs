import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { decrypt, encrypt, fromXml, send } from './wechat-callback.mjs';

const TOKEN = 'token-1', KEY = crypto.randomBytes(32).toString('base64').slice(0, 43), sha1 = (...p) => crypto.createHash('sha1').update(p.sort().join('')).digest('hex');
/** A callback as the platform's documents describe it; `answer` gets the message and returns the text to answer. */
async function callback(t, answer, { safe } = {}) {
  const seen = [], server = http.createServer(async (q, s) => {
    const u = new URL(q.url, 'http://x').searchParams; let body = '';
    for await (const c of q) body += c;
    if (u.get('signature') !== sha1(TOKEN, u.get('timestamp'), u.get('nonce'))) { s.writeHead(403); return s.end(); }
    if (q.method === 'GET') return s.end(u.get('echostr'));
    let m = fromXml(body).xml;
    if (safe) { assert.equal(u.get('msg_signature'), sha1(TOKEN, u.get('timestamp'), u.get('nonce'), m.Encrypt)); m = fromXml(decrypt(KEY, m.Encrypt).text).xml; }
    seen.push(m); s.end(answer(m, u));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  return { seen, config: { url: `http://127.0.0.1:${server.address().port}/wx?tenant=1`, token: TOKEN, account: 'gh_1', appId: 'app-1', ...(safe && { aesKey: KEY }) } };
}

test('the address check, a message and an event arrive signed; a wrong signature is refused', async (t) => {
  const { config, seen } = await callback(t, (m) => (m.MsgType === 'text' ? `<xml><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[got <${m.Content.length}>]]></Content></xml>` : 'success'));
  assert.deepEqual((await send(config, { operation: 'verify' })).data, { echoed: true });
  const r = await send(config, { operation: 'text', input: { FromUserName: 'u1', Content: 'a ]]> b', MsgId: '7' } });
  assert.equal(r.data.message.Content, 'got <7>');
  assert.deepEqual([seen[0].MsgId, seen[0].Content], ['7', 'a ]]> b']);
  assert.deepEqual((await send(config, { operation: 'event.subscribe', input: { FromUserName: 'u1', EventKey: 'qrscene_1' } })).data, { reply: 'success', inTime: true });
  assert.deepEqual([seen[1].Event, seen[1].EventKey, seen[1].MsgId], ['subscribe', 'qrscene_1', undefined]);
  assert.equal((await send(config, { operation: 'text', input: { FromUserName: 'u1', $signature: 'wrong' } })).code, 'HTTP 403');
  assert.equal(seen.length, 2);
});

test('safe mode encrypts the message and reads the encrypted answer', async (t) => {
  const { config, seen } = await callback(t, () => { const e = encrypt(KEY, 'app-1', '<xml><MsgType>text</MsgType><Content>ok</Content></xml>'); return `<xml><Encrypt>${e}</Encrypt><MsgSignature>${sha1(TOKEN, '1', 'n', e)}</MsgSignature><TimeStamp>1</TimeStamp><Nonce>n</Nonce></xml>`; }, { safe: true });
  const r = await send(config, { operation: 'text', input: { FromUserName: 'u1', Content: 'secret' } });
  assert.equal(seen[0].Content, 'secret');
  assert.equal(r.data.message.Content, 'ok');
});

test('an answer that the platform would not accept is an error, and a refused connection was not sent', async (t) => {
  const { config } = await callback(t, () => '{"ok":true}');
  assert.equal((await send(config, { operation: 'text', input: { FromUserName: 'u1' } })).code, 'not-a-reply');
  const closed = http.createServer(); await new Promise((r) => closed.listen(0, '127.0.0.1', r)); const { port } = closed.address(); await new Promise((r) => closed.close(r));
  assert.deepEqual(await send({ ...config, url: `http://127.0.0.1:${port}/x` }, { operation: 'text', input: { FromUserName: 'u1' } }).then((r) => [r.outcome, r.sent]), ['unavailable', false]);
});

test('as a command it reads the secrets from files and prints none', async (t) => {
  const { config } = await callback(t, () => ''), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-'));
  fs.writeFileSync(path.join(dir, 'token.txt'), `${TOKEN}\n`); fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ url: config.url, account: 'gh_1', tokenFile: 'token.txt' }));
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'wechat-callback.mjs'), path.join(dir, 'c.json')]); let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stdin.end(JSON.stringify({ operation: 'text', input: { FromUserName: 'u1' } }));
  await new Promise((r) => p.on('close', r));
  assert.equal(JSON.parse(out).data.reply, 'empty');
  assert.ok(!out.includes(TOKEN) && !out.includes('signature'));
});
