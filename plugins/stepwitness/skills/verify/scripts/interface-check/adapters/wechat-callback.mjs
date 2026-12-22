#!/usr/bin/env node
// Sends one message or event to the callback of an official account or a mini program, signed as the platform signs it.
// Usage as an adapter command: ["node", "<path>/wechat-callback.mjs", "callback.json"]. The file holds
//   { "url", "tokenFile", "account", "appId"?, "aesKeyFile"? }; with aesKeyFile the messages are encrypted (safe mode).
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
  const all = Buffer.concat([d.update(data, 'base64'), d.final()]), body = all.subarray(16, all.length - all.at(-1)), size = body.readUInt32BE(0);
  return { text: body.subarray(4, 4 + size).toString(), appId: body.subarray(4 + size).toString() };
}

const toXml = (o) => Object.entries(o).map(([k, v]) => `<${k}>${v && typeof v === 'object' ? toXml(v) : typeof v === 'number' ? v : `<![CDATA[${String(v).replaceAll(']]>', ']]]]><![CDATA[>')}]]>`}</${k}>`).join('');
/** The fields of an XML answer; a field that holds fields becomes an object, and a repeated one a list. */
export function fromXml(text) {
  const out = {};
  for (const [, k, body] of text.matchAll(/<(\w+)>((?:<!\[CDATA\[[\s\S]*?\]\]>|(?!<\/\1>)[\s\S])*)<\/\1>/g)) {
    const plain = body.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'), v = /^\s*<\w+>/.test(body) ? fromXml(body) : plain;
    out[k] = k in out ? [out[k], v].flat() : v;
  }
  return out;
}

export async function send({ url, token, account, appId = '', aesKey }, { operation, input = {} }) {
  const { $signature, ...fields } = input, timestamp = String(Math.floor(Date.now() / 1000)), nonce = crypto.randomBytes(8).toString('hex');
  const at = new URL(url), sign = (...more) => ($signature === 'wrong' ? '0'.repeat(40) : sha1(token, timestamp, nonce, ...more));
  const query = (o) => { for (const [k, v] of Object.entries(o)) at.searchParams.set(k, v); };
  query({ signature: sign(), timestamp, nonce });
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
  let message = /<xml>/.test(text) ? fromXml(text).xml : null;
  if (message?.Encrypt && aesKey) {
    if (message.MsgSignature !== sha1(token, String(message.TimeStamp), message.Nonce, message.Encrypt)) return { outcome: 'error', code: 'answer-signature', message: 'the signature of the encrypted answer is wrong', raw };
    message = fromXml(decrypt(aesKey, message.Encrypt).text).xml;
  }
  if (!message && !['', 'success'].includes(text.trim())) return { outcome: 'error', code: 'not-a-reply', message: 'the answer is no message, not empty and not "success"', raw };
  return { outcome: 'ok', data: { reply: message ? message.MsgType : text.trim() || 'empty', inTime: ms < PLATFORM_WAITS, ...(message && { message }) }, raw };
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const file = path.resolve(process.argv[2]), c = JSON.parse(fs.readFileSync(file, 'utf8')), secret = (f) => f && fs.readFileSync(path.resolve(path.dirname(file), f), 'utf8').trim();
  let stdin = '';
  for await (const chunk of process.stdin) stdin += chunk;
  process.stdout.write(JSON.stringify(await send({ ...c, token: secret(c.tokenFile), aesKey: secret(c.aesKeyFile) }, JSON.parse(stdin))));
}
