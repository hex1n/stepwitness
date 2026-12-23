// A value that a scenario takes from an earlier answer of its own run and uses as it is, in an expectation or in the
// input of a later call. The runner fills it in from its record of that call and keeps where it stands, so an
// expectation of a later run can be compared by where the value was read and not by what it was that day.
import { isDeepStrictEqual } from 'node:util';

const PATH = /^(?:[^.[\]]+|\[\d+\])(?:\.[^.[\]]+|\[\d+\])*$/;
/** The keys of a path such as `items[0].id`; '' is the whole value. */
export function keysOf(path = '') {
  if (path === '') return [];
  if (typeof path !== 'string' || !PATH.test(path)) throw new Error(`path ${JSON.stringify(path)}: use keys joined by "." and list places in brackets, such as items[0].id`);
  return [...path.matchAll(/\[(\d+)\]|[^.[\]]+/g)].map((m) => (m[1] === undefined ? m[0] : Number(m[1])));
}
export const pathText = (keys) => keys.map((k, i) => (typeof k === 'number' ? `[${k}]` : `${i ? '.' : ''}${k}`)).join('');

/** What stands at the keys, or undefined. */
export const valueAt = (value, keys) => keys.reduce((v, k) => (v && typeof v === 'object' && Object.hasOwn(v, k) ? v[k] : undefined), value);

const NOT_PLAIN = 'a value from s.read goes into an expectation or an input as it is; what the code works out from an answer is a stated value: take it from the answer\'s data';
/** What s.read gives: the place in the record of a call, and what stands there. Working with it is an error, because its result would no longer be what was read. */
export class ReadValue {
  constructor(call, path, value) { Object.assign(this, { call, path, value }); Object.freeze(this); }
  toJSON() { throw new Error(NOT_PLAIN); }
  [Symbol.toPrimitive]() { throw new Error(NOT_PLAIN); }
}

const isPlain = (v) => !!v && typeof v === 'object' && (Array.isArray(v) || [Object.prototype, null].includes(Object.getPrototypeOf(v)));
/** A value with each ReadValue in it filled in, and where those stood: { value, reads: [{ at, call, path }] }. A value that holds none is returned as it is. */
export function fillReads(value) {
  const reads = [];
  const fill = (v, at) => {
    if (v instanceof ReadValue) { reads.push({ at, call: v.call, path: v.path }); return v.value; }
    if (!isPlain(v)) return v;
    const n = reads.length, out = Array.isArray(v) ? v.map((x, i) => fill(x, [...at, i])) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, [...at, k])]));
    return reads.length > n ? out : v;
  };
  return { value: fill(value, []), reads };
}

/** Whether what stands at a read's place is what the record of its call holds. `before`: the call that uses the value; it can only have read earlier answers. */
export function readHolds(value, r, calls, before = calls.length) {
  if (!Array.isArray(r?.at) || !Array.isArray(r.path) || !Number.isInteger(r.call) || r.call < 0 || r.call >= before) return false;
  const answer = calls[r.call]?.stdout, was = answer?.outcome === 'ok' ? valueAt(answer.data, r.path) : undefined;
  return was !== undefined && isDeepStrictEqual(valueAt(value, r.at), was);
}

/** The value with `<read>` at each of the places. */
export function withoutRead(value, places) {
  if (!places.length) return value;
  const out = [structuredClone(value)];
  for (const at of places) {
    const keys = [0, ...at], last = keys.pop(), holder = valueAt(out, keys);
    if (holder && typeof holder === 'object' && Object.hasOwn(holder, last)) holder[last] = '<read>';
  }
  return out[0];
}

/** Whether nothing in the value is stated beside what stands at the places: no other scalar, and no empty list or object. */
export function whollyRead(value, places, at = []) {
  if (places.some((p) => isDeepStrictEqual(p, at))) return true;
  if (!value || typeof value !== 'object') return false;
  const list = Object.entries(value);
  return list.length > 0 && list.every(([k, v]) => whollyRead(v, places, [...at, Array.isArray(value) ? Number(k) : k]));
}

const nameOf = (c) => `${c.adapter} ${c.operation}`;
/**
 * Where the values of `reads` come from: [{ at, path, adapter, operation, target?, input, reads?, after? }], by place.
 * `input` is what was asked, with `<read>` for each part that was itself read, and `reads` for those parts. `after`: what had
 * changed the system before the question. That is each call on the ledger, or, in a write scenario (`writes`) with none on
 * a ledger, each other operation called so far; the same question before and after a change is not the same expectation.
 */
export function sourcesOf(reads, calls, writes = false) {
  const ledgered = calls.some((c) => c.callId);
  const source = ({ at, call, path }) => {
    const c = calls[call], earlier = calls.slice(0, call).filter((x) => !x.notSent), own = (c.reads ?? []).filter((r) => readHolds(c.input, r, calls, call));
    const after = ledgered ? earlier.filter((x) => x.callId).map(nameOf) : writes ? [...new Set(earlier.map(nameOf))].sort() : [];
    return { at, path: pathText(path), adapter: c.adapter, operation: c.operation, ...(c.target && { target: c.target }), input: withoutRead(c.input, own.map((r) => r.at)),
      ...(own.length && { reads: own.map(source) }), ...(after.length && { after }) };
  };
  return reads.map(source).sort((a, b) => (pathText(a.at) < pathText(b.at) ? -1 : 1));
}
