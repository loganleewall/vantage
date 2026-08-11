'use strict';

// Deterministic PRNG. Every match in the study is a pure function of its seed,
// which is what makes the whole tournament byte-for-byte reproducible.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// FNV-1a over a string -> 32-bit seed. Lets us derive a stable seed from
// (masterSeed, game, agentA, agentB, rep) without keeping a counter.
function hashSeed(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

// Sample from a Dirichlet-ish simplex by normalising exponential draws.
function simplex(rng, n, concentration = 1) {
  const xs = [];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    let x = 0;
    for (let k = 0; k < concentration; k++) x += -Math.log(1 - rng());
    xs.push(x);
    sum += x;
  }
  return xs.map((x) => x / sum);
}

// Turn a share vector into integer troops summing exactly to `total`
// (largest-remainder apportionment, so rounding never loses a troop).
function apportion(shares, total) {
  const raw = shares.map((s) => s * total);
  const floors = raw.map((r) => Math.floor(r));
  let used = floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((x, y) => y.frac - x.frac);
  let k = 0;
  while (used < total) {
    floors[order[k % order.length].i]++;
    used++;
    k++;
  }
  return floors;
}

module.exports = { mulberry32, hashSeed, pick, simplex, apportion };
