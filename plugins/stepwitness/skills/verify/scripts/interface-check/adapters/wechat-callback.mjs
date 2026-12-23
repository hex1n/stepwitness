#!/usr/bin/env node
// Sends one message or event to the callback of an official account or a mini program, signed as the platform signs it.
// Usage as an adapter command: ["node", "<path>/wechat-callback.mjs", "callback.json"]. The file holds
//   { "url", "tokenFile", "account", "appId"?, "aesKeyFile"? }; with aesKeyFile, which needs appId, the messages are encrypted (safe mode).
// Operations: "verify" (the platform's check of the address), a message type such as "text", or "event.<Event>" such as
// "event.subscribe". The input holds the fields of the message; FromUserName is required. "$signature": "wrong" sends a
// signature that the callback must refuse. Send the same MsgId twice to see whether a repeat is handled once.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RAW_MAX = 20000, PLATFORM_WAITS = 5000; // the platform sends a message again when no answer came in 5 s
const sha1 = (...parts) => crypto.createHash('sha1').update(parts.sort().join('')).digest('hex');
const pad = (b) => { const n = 32 - (b.length % 32); return Buffer.concat([b, Buffer.alloc(n, n)]); };

export function encrypt(aesKey, appId, text) {
  const key = Buffer.from(`${aesKey}=`, 'base64'), body = Buffer.from(text), size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  const c = crypto.createCipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false);
  return Buffer.concat([c.update(pad(Buffer.concat([crypto.randomBytes(16), size, body, Buffer.from(appId)]))), c.final()]).toString('base64');
}
export function decrypt(aesKey, data) {
  const key = Buffer.from(`${aesKey}=`, 'base64'), d = crypto.createDecipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false);
  const all = Buffer.concat([d.update(data, 'base64'), d.final()]), fill = all.at(-1), body = all.subarray(16, all.length - fill), size = body.length > 4 ? body.readUInt32BE(0) : Infinity;
  if (!(fill >= 1 && fill <= 32) || size > body.length - 4) throw new Error('the text was not encrypted with this key, or not in the layout of the platform');
  return { text: body.subarray(4, 4 + size).toString(), appId: body.subarray(4 + size).toString() };
}

const toXml = (o) => Object.entries(o).flatMap(([k, v]) => [v].flat().map((x) => [k, x])).map(([k, v]) => `<${k}>${v && typeof v === 'object' ? toXml(v) : typeof v === 'number' ? v : `<![CDATA[${String(v).replaceAll(']]>', ']]]]><![CDATA[>')}]]>`}</${k}>`).join('');
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
/** The fields of an XML answer; a field that holds fields becomes an object, and a repeated one a list. It throws when the XML is not whole. */
export function fromXml(text) {
  const root = { fields: {}, text: '' }, open = [root];
  let roots = 0;
  const put = (o, k, v) => { if (!Object.hasOwn(o.fields, k)) o.fields[k] = v; else if (Array.isArray(o.fields[k])) o.fields[k].push(v); else o.fields[k] = [o.fields[k], v]; o.nested = true; if (o === root && ++roots > 1) throw new Error('there is more than one root'); };
  const plain = (t) => t.replace(/&(?:(lt|gt|amp|quot|apos)|#(\d{1,7})|#x([\da-fA-F]{1,6}));|&/g, (all, n, dec, hex) => { const code = dec ? Number(dec) : parseInt(hex, 16); if (n) return ENTITIES[n]; if (all === '&' || code > 0x10ffff) throw new Error('"&" starts no entity'); return String.fromCodePoint(code); });
  const until = (mark, from) => { const i = text.indexOf(mark, from); if (i < 0) throw new Error(`"${mark}" is missing after character ${from}`); return i; };
  for (let i = 0; i < text.length;) {
    const top = open.at(-1);
    if (text.startsWith('<![CDATA[', i)) { const end = until(']]>', i); top.text += text.slice(i + 9, end); i = end + 3; continue; }
    if (text.startsWith('<!--', i)) { i = until('-->', i) + 3; continue; }
    if (text[i] !== '<') { const next = text.indexOf('<', i), end = next < 0 ? text.length : next; top.text += plain(text.slice(i, end)); i = end; continue; }
    const end = until('>', i), tag = text.slice(i + 1, end), name = /^\/?([\w:.-]+)/.exec(tag)?.[1];
    i = end + 1;
    if (tag.startsWith('?')) continue;
    if (!name) throw new Error(`"<${tag.slice(0, 40)}>" is no tag`);
    if (tag.startsWith('/')) {
      if (open.length === 1 || top.name !== name) throw new Error(`</${name}> closes ${top.name ? `<${top.name}>` : 'nothing'}`);
      open.pop(); put(open.at(-1), name, top.nested ? top.fields : top.text);
    } else if (tag.endsWith('/')) put(top, name, '');
    else open.push({ name, fields: {}, text: '' });
  }
  if (open.length > 1) throw new Error(`<${open.at(-1).name}> is not closed`);
  if (root.text.trim()) throw new Error('there is text outside the XML');
  return root.fields;
}

const REPLY_FIELDS = ['ToUserName', 'FromUserName', 'CreateTime', 'MsgType'];
/** The kinds of answer that the platform documents, with what each must hold. */
const REPLIES = { text: ['Content'], image: ['Image.MediaId'], voice: ['Voice.MediaId'], video: ['Video.MediaId'], music: ['Music.ThumbMediaId'], news: ['ArticleCount', 'Articles.item'], transfer_customer_service: [] };
/** The message that the callback answered with, null for an answer without one, or { code, message } for one that the platform refuses. */
function replyOf(text, { token, appId, aesKey }) {
  if (['', 'success'].includes(text.trim())) return { reply: null };
  if (!/<xml[\s>]/.test(text)) return { code: 'not-a-reply', message: 'the answer is no message, not empty and not "success"' };
  const read = (t) => { const x = fromXml(t).xml; if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('there is not one <xml> with fields'); return x; };
  let reply;
  try { reply = read(text); } catch (e) { return { code: 'broken-xml', message: `the answer is no whole XML: ${e.message}` }; }
  if (!!reply.Encrypt !== !!aesKey) return aesKey ? { code: 'answer-not-encrypted', message: 'the answer is plain, and safe mode needs an encrypted one' } : { code: 'answer-encrypted', message: 'the answer is encrypted, and the callback is set up for plain messages' };
  if (aesKey) {
    if (reply.MsgSignature !== sha1(token, String(reply.TimeStamp), String(reply.Nonce), reply.Encrypt)) return { code: 'answer-signature', message: 'the signature of the encrypted answer is wrong' };
    let inner;
    try { inner = decrypt(aesKey, reply.Encrypt); } catch (e) { return { code: 'answer-encryption', message: `the answer does not decrypt: ${e.message}` }; }
    if (inner.appId !== appId) return { code: 'answer-appid', message: 'the answer is encrypted for another AppID' };
    try { reply = read(inner.text); } catch (e) { return { code: 'broken-xml', message: `the decrypted answer is no whole XML: ${e.message}` }; }
  }
  const at = (f) => f.split('.').reduce((v, k) => v?.[k], reply), twice = REPLY_FIELDS.filter((f) => reply[f] && typeof reply[f] !== 'string');
  if (twice.length) return { code: 'broken-reply', message: `the answer needs one plain value for ${twice.join(', ')}` };
  if (reply.MsgType && !Object.hasOwn(REPLIES, reply.MsgType)) return { code: 'unknown-reply', message: `the platform documents no answer of the type "${reply.MsgType}"` };
  const missing = [...REPLY_FIELDS, ...(REPLIES[reply.MsgType] ?? [])].filter((f) => !at(f));
  return missing.length ? { code: 'incomplete-reply', message: `the answer lacks ${missing.join(', ')}` } : { reply };
}

export async function send({ url, token, account, appId = '', aesKey }, { operation, input = {} }) {
  const { $signature, ...fields } = input, timestamp = String(Math.floor(Date.now() / 1000)), nonce = crypto.randomBytes(8).toString('hex');
  const at = new URL(url), sign = (...more) => ($signature === 'wrong' ? '0'.repeat(40) : sha1(token, timestamp, nonce, ...more));
  const query = (o) => { for (const [k, v] of Object.entries(o)) at.searchParams.set(k, v); };
  query({ signature: sign(), timestamp, nonce });
  if (aesKey && !appId) return { outcome: 'unavailable', sent: false, reason: 'safe mode needs appId in the configuration' };
  let body;
  if (operation === 'verify') query({ echostr: nonce });
  else {
    if (!fields.FromUserName) return { outcome: 'unavailable', sent: false, reason: 'the input has no FromUserName' };
    const [type, event] = operation.split(/\.(.*)/s);
    const xml = `<xml>${toXml({ ToUserName: account, CreateTime: Number(timestamp), MsgType: type, ...(event ? { Event: event } : { MsgId: `${Date.now()}${crypto.randomInt(100000, 999999)}` }), ...fields })}</xml>`;
    if (aesKey) { const e = encrypt(aesKey, appId, xml); query({ encrypt_type: 'aes', msg_signature: sign(e), openid: fields.FromUserName }); body = `<xml>${toXml({ ToUserName: account, Encrypt: e })}</xml>`; } else { query({ openid: fields.FromUserName }); body = xml; }
  }
  const started = Date.now();
  let res, text;
  try {
    res = await fetch(at, { method: body ? 'POST' : 'GET', body, headers: body ? { 'content-type': 'text/xml' } : {}, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
    text = await res.text();
  } catch (e) {
    const code = e.cause?.code ?? e.name;
    return { outcome: 'unavailable', reason: `no answer: ${code}`, ...(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code) && { sent: false }) };
  }
  const ms = Date.now() - started, raw = { status: res.status, ms, body: text.length > RAW_MAX ? text.slice(0, RAW_MAX) : text, ...(text.length > RAW_MAX && { truncated: true }) };
  if (res.status >= 500 || (res.status >= 300 && res.status < 400)) return { outcome: 'unavailable', reason: `HTTP ${res.status}`, raw };
  if (!res.ok) return { outcome: 'error', code: `HTTP ${res.status}`, raw };
  if (operation === 'verify') return text === nonce ? { outcome: 'ok', data: { echoed: true }, raw } : { outcome: 'error', code: 'not-echoed', message: 'the callback did not return echostr', raw };
  const { reply: message, ...refused } = replyOf(text, { token, appId, aesKey });
  if (refused.code) return { outcome: 'error', ...refused, raw };
  return { outcome: 'ok', data: { reply: message ? message.MsgType : text.trim() || 'empty', inTime: ms < PLATFORM_WAITS, ...(message && { message }) }, raw };
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const file = path.resolve(process.argv[2]), c = JSON.parse(fs.readFileSync(file, 'utf8')), secret = (f) => f && fs.readFileSync(path.resolve(path.dirname(file), f), 'utf8').trim();
  let stdin = '';
  for await (const chunk of process.stdin) stdin += chunk;
  process.stdout.write(JSON.stringify(await send({ ...c, token: secret(c.tokenFile), aesKey: secret(c.aesKeyFile) }, JSON.parse(stdin))));
}
