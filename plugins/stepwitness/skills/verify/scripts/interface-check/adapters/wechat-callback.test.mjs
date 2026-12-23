import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { decrypt, encrypt, fromXml, send } from './wechat-callback.mjs';

const TOKEN = 'token-1', KEY = crypto.randomBytes(32).toString('base64').slice(0, 43), sha1 = (...p) => crypto.createHash('sha1').update(p.sort().join('')).digest('hex');
const made = [], tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-')); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
/** An answer with the fields that the platform's documents require. */
const answerOf = (content, more = '') => `<xml><ToUserName>u1</ToUserName><FromUserName>gh_1</FromUserName><CreateTime>1</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[${content}]]></Content>${more}</xml>`;
const typed = (type, fields) => `<xml><ToUserName>u1</ToUserName><FromUserName>gh_1</FromUserName><CreateTime>1</CreateTime><MsgType>${type}</MsgType>${fields}</xml>`;
const envelope = (e, sign = sha1(TOKEN, '1', 'n', e)) => `<xml><Encrypt>${e}</Encrypt><MsgSignature>${sign}</MsgSignature><TimeStamp>1</TimeStamp><Nonce>n</Nonce></xml>`;
// Made with openssl from the layout in the platform's documents (16 bytes, the length in 4 bytes, the message, the AppID, filled to 32 bytes), not with this adapter.
const SAMPLE = { key: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG', appId: 'app-1', signature: 'fbbfa80dc3e5e8873263a349b2c4a31c2fa3fb4d',
  text: '<xml><ToUserName>u1</ToUserName><FromUserName>gh_1</FromUserName><CreateTime>1</CreateTime><MsgType>text</MsgType><Content>ok</Content></xml>',
  data: '8Q6sFaw1Cb9qj7RuhNb60jXP3w/u1KAcxfBXop83+JHrTj7MGmACl4J2w6+9O9p913zVL1vUTc3CPv6BaBUznGhbHCx0LKcjCBSlZzo+6BPh6oNyEZ+CCjzzc0tH83YJ5d6BUmFxrbxdDcHE8qruj/sT3CbUBmSXXMFiPZel9QrpKiiEeoK5qxJ1sulOVhny92OKLrTWARwMfmgtdDR43btz2mU+J97VWRRvcLfrBuiubJu/z5vR8ZH8hgQbGAgN' };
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
  const { config, seen } = await callback(t, (m) => (m.MsgType === 'text' ? answerOf(`got <${m.Content.length}>`) : 'success'));
  assert.deepEqual((await send(config, { operation: 'verify' })).data, { echoed: true });
  const r = await send(config, { operation: 'text', input: { FromUserName: 'u1', Content: 'a ]]> b', MsgId: '7' } });
  assert.equal(r.data.message.Content, 'got <7>');
  assert.deepEqual([seen[0].ToUserName, seen[0].FromUserName, seen[0].MsgType, seen[0].MsgId, seen[0].Content], ['gh_1', 'u1', 'text', '7', 'a ]]> b']);
  assert.deepEqual((await send(config, { operation: 'event.subscribe', input: { FromUserName: 'u1', EventKey: 'qrscene_1' } })).data, { reply: 'success', inTime: true });
  assert.deepEqual([seen[1].Event, seen[1].EventKey, seen[1].MsgId], ['subscribe', 'qrscene_1', undefined]);
  assert.equal((await send(config, { operation: 'text', input: { FromUserName: 'u1', $signature: 'wrong' } })).code, 'HTTP 403');
  assert.equal(seen.length, 2);
});

test('safe mode encrypts the message and reads the encrypted answer', async (t) => {
  const { config, seen } = await callback(t, () => envelope(encrypt(KEY, 'app-1', answerOf('ok'))), { safe: true });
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

test('the encryption is the one of the platform: a fixed sample is read, and what is sent has its layout', () => {
  assert.deepEqual(decrypt(SAMPLE.key, SAMPLE.data), { text: SAMPLE.text, appId: SAMPLE.appId });
  const key = Buffer.from(`${SAMPLE.key}=`, 'base64');
  for (const text of [SAMPLE.text, 'x', 'y'.repeat(300)]) { // the lengths need 26, 6 and 27 bytes of filling
    const d = crypto.createDecipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false), all = Buffer.concat([d.update(encrypt(SAMPLE.key, 'app-1', text), 'base64'), d.final()]), used = 16 + 4 + text.length + 5, fill = 32 - (used % 32);
    assert.equal(all.length, used + fill);
    assert.equal(all.subarray(16, 20).toString('hex'), text.length.toString(16).padStart(8, '0'));
    assert.equal(all.subarray(20, used).toString(), `${text}app-1`);
    assert.ok(all.subarray(used).every((b) => b === fill));
  }
});

test('an answer that the platform refuses is an error with its reason', async (t) => {
  let answer; const code = async (config, a) => { answer = a; const r = await send(config, { operation: 'text', input: { FromUserName: 'u1', Content: 'c' } }); return r.code ?? r.outcome; };
  const plain = (await callback(t, () => answer)).config, safe = { ...(await callback(t, () => answer)).config, aesKey: SAMPLE.key };
  for (const [a, want] of [[answerOf('a'), 'ok'], ['', 'ok'], ['success', 'ok'], [`<?xml version="1.0"?>\n${answerOf('a')}\n`, 'ok'], [envelope(SAMPLE.data), 'answer-encrypted'], [answerOf('a').slice(0, -6), 'broken-xml'], [answerOf('a').replace('</MsgType>', ''), 'broken-xml'], [answerOf('a').replace('<CreateTime>1</CreateTime>', ''), 'incomplete-reply'], [answerOf('a').replace('>u1<', '><'), 'incomplete-reply'],
    [answerOf(''), 'incomplete-reply'], [typed('image', '<Image><MediaId>m</MediaId></Image>'), 'ok'], [typed('image', '<Content>c</Content>'), 'incomplete-reply'], [typed('news', '<ArticleCount>1</ArticleCount><Articles><item><Title>t</Title></item></Articles>'), 'ok'], [typed('transfer_customer_service', ''), 'ok'],
    [typed('xyz', ''), 'unknown-reply'], [answerOf('a', '<MsgType>image</MsgType>'), 'broken-reply'], [`${answerOf('a')}<debug/>`, 'broken-xml'], [answerOf('a').replace('<xml>', '<xml >'), 'ok']]) assert.equal(await code(plain, a), want, a);
  for (const [a, want] of [[envelope(SAMPLE.data, SAMPLE.signature), 'ok'], ['success', 'ok'], [answerOf('a'), 'answer-not-encrypted'], [envelope(SAMPLE.data, '0'.repeat(40)), 'answer-signature'], [envelope(encrypt(SAMPLE.key, 'app-2', SAMPLE.text)), 'answer-appid'], [envelope(encrypt(KEY, 'app-1', SAMPLE.text)), 'answer-encryption'], [envelope('AAAA'), 'answer-encryption'], [envelope(encrypt(SAMPLE.key, 'app-1', '<xml><MsgType>text</MsgType></xml>')), 'incomplete-reply']]) assert.equal(await code(safe, a), want, a);
  assert.deepEqual(await send({ ...safe, appId: undefined }, { operation: 'text', input: { FromUserName: 'u1' } }).then((r) => [r.outcome, r.sent]), ['unavailable', false]);
});

test('XML: nested fields, lists, entities and data blocks are read; a long broken answer is refused at once', () => {
  assert.deepEqual(fromXml('<xml><A>1 &lt; 2 &amp;amp;</A><B><![CDATA[<i>&lt;]]></B><C/><L><item><T>x</T></item><item><T>y</T></item></L></xml>'), { xml: { A: '1 < 2 &amp;', B: '<i>&lt;', C: '', L: { item: [{ T: 'x' }, { T: 'y' }] } } });
  assert.deepEqual(fromXml('<xml><A>&#65;&#x42;&#20013;</A></xml>').xml, { A: 'AB\u4e2d' });
  for (const bad of ['A & B', '&nbsp;', '&#x110000;']) assert.throws(() => fromXml(`<xml><A>${bad}</A></xml>`), /starts no entity/);
  const started = Date.now();
  assert.equal(fromXml(`<xml>${'<a>1</a>'.repeat(20000)}</xml>`).xml.a.length, 20000);
  assert.throws(() => fromXml(`<xml>${'<a><![CDATA[x]]></a>'.repeat(2000)}`), /<xml> is not closed/);
  assert.ok(Date.now() - started < 1000);
});

test('a list in the input is sent as the repeated tag of the platform', async (t) => {
  const { config, seen } = await callback(t, () => 'success');
  await send(config, { operation: 'event.pic_sysphoto', input: { FromUserName: 'u1', SendPicsInfo: { Count: 2, PicList: { item: [{ PicMd5Sum: 'a' }, { PicMd5Sum: 'b' }] } } } });
  assert.deepEqual(seen[0].SendPicsInfo, { Count: '2', PicList: { item: [{ PicMd5Sum: 'a' }, { PicMd5Sum: 'b' }] } });
});

test('as a command it reads the secrets from files and prints none', async (t) => {
  const { config } = await callback(t, () => ''), dir = tmp();
  fs.writeFileSync(path.join(dir, 'token.txt'), `${TOKEN}\n`); fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ url: config.url, account: 'gh_1', tokenFile: 'token.txt' }));
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'wechat-callback.mjs'), path.join(dir, 'c.json')]); let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stdin.end(JSON.stringify({ operation: 'text', input: { FromUserName: 'u1' } }));
  await new Promise((r) => p.on('close', r));
  assert.equal(JSON.parse(out).data.reply, 'empty');
  assert.ok(!out.includes(TOKEN) && !out.includes('signature'));
});
