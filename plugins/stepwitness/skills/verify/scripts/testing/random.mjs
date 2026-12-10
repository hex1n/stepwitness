// Seeded random inputs for the invariant tests: one seed gives the same inputs on every run, so a failure repeats.
import assert from 'node:assert/strict';

/** A generator with the usual draws: next() in [0, 1), int(n) in [0, n), pick, chance and shuffle. */
export function seeded(seed) {
  let s = seed | 0;
  const next = () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  return {
    next, int,
    pick: (xs) => xs[int(xs.length)],
    chance: (p) => next() < p,
    shuffle: (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = int(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; },
  };
}

/** Run `body` `runs` times. It returns a counterexample text when the invariant is broken; the first one fails the test. */
export async function holds(runs, body) {
  for (let i = 0; i < runs; i++) {
    const broken = await body(i);
    if (broken) assert.fail(`counterexample at run ${i}: ${broken}`);
  }
}
