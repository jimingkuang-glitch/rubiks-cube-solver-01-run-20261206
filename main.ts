// Two-phase Rubik's cube solver (Herbert Kociemba's two-phase algorithm), implemented from the published
// coordinate method: phase 1 drives (twist, flip, slice) to the G1 subgroup, phase 2 drives
// (cornerPerm, edgePerm, slicePerm) to solved. The search optimises total length: it enumerates phase-1
// prefixes by increasing depth and keeps only phase-2 completions that beat the best total so far.
// Several views of the same cube are tried (identity, inverse, and the two other choices of UD axis via
// whole-cube rotation); the shortest mapped-back solution wins. Deterministic: budgets are node counts,
// never the clock.
//
// Cube model: corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB; edges UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR.
// Moves are numbered face*3+power, faces U,R,F,D,L,B, power 0/1/2 = quarter/half/counter-quarter (HTM).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// The six clockwise quarter turns as cubie permutations/orientation deltas (the standard cube definition).
const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

/** Compose cubie cubes: the cube `a` followed by `b` (out.cp[to] = a.cp[b.cp[to]]). */
function compose(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const f = b.cp[i]; cp[i] = a.cp[f]; co[i] = (a.co[f] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = b.ep[i]; ep[i] = a.ep[f]; eo[i] = (a.eo[f] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
// MOVES[m], m = face*3 + power.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const q = QUARTER[f], h = compose(q, q), c = compose(h, q);
  MOVES.push(q, h, c);
}
const FACE_OF = (m) => (m / 3) | 0;
const AXIS_OF_FACE = [0, 1, 2, 0, 1, 2]; // U/D -> 0, R/L -> 1, F/B -> 2

// ---------- facelet string <-> cubie ----------
const CF = [ // corner facelet indices, per corner, in colour order
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EF = [ // edge facelet indices
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CCOL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const ECOL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
    const want = s[CF[i][ori]] + s[CF[i][(ori + 1) % 3]] + s[CF[i][(ori + 2) % 3]];
    cp[i] = CCOL.indexOf(want); co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]], b = s[EF[i][1]];
    let j = ECOL.indexOf(a + b), o = 0;
    if (j < 0) { j = ECOL.indexOf(b + a); o = 1; }
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
const invertMoves = (seq) => seq.slice().reverse().map((m) => FACE_OF(m) * 3 + (2 - (m % 3)));

// ---------- coordinates ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const Cnk = (n, k) => { // binomial for n up to 12 (not via FACT, which stops at 8)
  if (k < 0 || n < k) return 0;
  k = Math.min(k, n - k);
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
};

const twistOf = (co) => { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; };
const flipOf = (eo) => { let t = 0; for (let i = 0; i < 11; i++) t = t * 2 + eo[i]; return t; };
function sliceOf(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return Cnk(p[0], 1) + Cnk(p[1], 2) + Cnk(p[2], 3) + Cnk(p[3], 4);
}
const SLICE_GOAL = Cnk(8, 1) + Cnk(9, 2) + Cnk(10, 3) + Cnk(11, 4); // 494: slice edges home
function permRank(a) { // rank of a permutation of 0..n-1 (Lehmer code)
  const n = a.length; let r = 0;
  for (let i = 0; i < n - 1; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++; r += c * FACT[n - 1 - i]; }
  return r;
}
function permUnrank(r, n) {
  const a = [], avail = Array.from({ length: n }, (_, i) => i);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i], k = (r / f) | 0; r -= k * f; a.push(avail.splice(k, 1)[0]); }
  return a;
}
function coFromTwist(t) { const co = new Array(8); let sum = 0; for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; } co[7] = (3 - (sum % 3)) % 3; return co; }
function eoFromFlip(t) { const eo = new Array(12); let sum = 0; for (let i = 10; i >= 0; i--) { eo[i] = t % 2; sum += eo[i]; t = (t / 2) | 0; } eo[11] = sum % 2; return eo; }
function epFromSlice(s) { // an ep whose slice edges (8..11, in order) sit at the positions slice s names
  const pos = [];
  for (let k = 3; k >= 0; k--) { let p = k; while (Cnk(p + 1, k + 1) <= s) p++; pos.push(p); s -= Cnk(p, k + 1); }
  pos.reverse();
  const ep = new Array(12); let si = 8, ni = 0;
  for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? si++ : ni++;
  return ep;
}

// ---------- move tables on coordinates ----------
function applyMoveToArrays(st, m) { // st: {cp,co,ep,eo} mutated by move m
  const mv = MOVES[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const f = mv.cp[i]; cp[i] = st.cp[f]; co[i] = (st.co[f] + mv.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = mv.ep[i]; ep[i] = st.ep[f]; eo[i] = (st.eo[f] + mv.eo[i]) % 2; }
  st.cp = cp; st.co = co; st.ep = ep; st.eo = eo;
}

let twistMove, flipMove, sliceMove, cornerMove2, edgeMove2, slicePermMove2;
let pruneTS, pruneFS, pruneCS, pruneES;
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U,U2,U',D,D2,D',R2,L2,F2,B2 as move numbers

function buildTables() {
  twistMove = new Int32Array(2187 * 18); flipMove = new Int32Array(2048 * 18); sliceMove = new Int32Array(495 * 18);
  for (let t = 0; t < 2187; t++) for (let m = 0; m < 18; m++) {
    const st = { cp: IDENTITY.cp.slice(), co: coFromTwist(t), ep: IDENTITY.ep.slice(), eo: IDENTITY.eo.slice() };
    applyMoveToArrays(st, m); twistMove[t * 18 + m] = twistOf(st.co);
  }
  for (let t = 0; t < 2048; t++) for (let m = 0; m < 18; m++) {
    const st = { cp: IDENTITY.cp.slice(), co: IDENTITY.co.slice(), ep: IDENTITY.ep.slice(), eo: eoFromFlip(t) };
    applyMoveToArrays(st, m); flipMove[t * 18 + m] = flipOf(st.eo);
  }
  for (let s = 0; s < 495; s++) for (let m = 0; m < 18; m++) {
    const st = { cp: IDENTITY.cp.slice(), co: IDENTITY.co.slice(), ep: epFromSlice(s), eo: IDENTITY.eo.slice() };
    applyMoveToArrays(st, m); sliceMove[s * 18 + m] = sliceOf(st.ep);
  }
  cornerMove2 = new Int32Array(40320 * 10); edgeMove2 = new Int32Array(40320 * 10); slicePermMove2 = new Int32Array(24 * 10);
  for (let p = 0; p < 40320; p++) for (let k = 0; k < 10; k++) {
    const st = { cp: permUnrank(p, 8), co: IDENTITY.co.slice(), ep: IDENTITY.ep.slice(), eo: IDENTITY.eo.slice() };
    applyMoveToArrays(st, P2MOVES[k]); cornerMove2[p * 10 + k] = permRank(st.cp);
  }
  for (let p = 0; p < 40320; p++) for (let k = 0; k < 10; k++) {
    const st = { cp: IDENTITY.cp.slice(), co: IDENTITY.co.slice(), ep: permUnrank(p, 8).concat([8, 9, 10, 11]), eo: IDENTITY.eo.slice() };
    applyMoveToArrays(st, P2MOVES[k]); edgeMove2[p * 10 + k] = permRank(st.ep.slice(0, 8));
  }
  for (let p = 0; p < 24; p++) for (let k = 0; k < 10; k++) {
    const st = { cp: IDENTITY.cp.slice(), co: IDENTITY.co.slice(), ep: [0, 1, 2, 3, 4, 5, 6, 7].concat(permUnrank(p, 4).map((x) => x + 8)), eo: IDENTITY.eo.slice() };
    applyMoveToArrays(st, P2MOVES[k]); slicePermMove2[p * 10 + k] = permRank(st.ep.slice(8).map((x) => x - 8));
  }
  // pruning tables by BFS
  const bfs = (size, start, step) => {
    const dist = new Uint8Array(size).fill(255); dist[start] = 0;
    const q = new Int32Array(size); let qh = 0, qt = 0; q[qt++] = start;
    while (qh < qt) {
      const cur = q[qh++], d = dist[cur] + 1;
      step(cur, (nxt) => { if (dist[nxt] === 255) { dist[nxt] = d; q[qt++] = nxt; } });
    }
    return dist;
  };
  pruneTS = bfs(2187 * 495, SLICE_GOAL, (cur, emit) => {
    const tw = (cur / 495) | 0, sl = cur % 495;
    for (let m = 0; m < 18; m++) emit(twistMove[tw * 18 + m] * 495 + sliceMove[sl * 18 + m]);
  });
  pruneFS = bfs(2048 * 495, SLICE_GOAL, (cur, emit) => {
    const fl = (cur / 495) | 0, sl = cur % 495;
    for (let m = 0; m < 18; m++) emit(flipMove[fl * 18 + m] * 495 + sliceMove[sl * 18 + m]);
  });
  pruneCS = bfs(40320 * 24, 0, (cur, emit) => {
    const cp = (cur / 24) | 0, sp = cur % 24;
    for (let k = 0; k < 10; k++) emit(cornerMove2[cp * 10 + k] * 24 + slicePermMove2[sp * 10 + k]);
  });
  pruneES = bfs(40320 * 24, 0, (cur, emit) => {
    const ep = (cur / 24) | 0, sp = cur % 24;
    for (let k = 0; k < 10; k++) emit(edgeMove2[ep * 10 + k] * 24 + slicePermMove2[sp * 10 + k]);
  });
}

// ---------- search ----------
let nodes = 0, nodeCap = 0;
let lastNodesUsed = 0;
const h1 = (tw, fl, sl) => Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
const h2 = (cp, ep, sp) => Math.max(pruneCS[cp * 24 + sp], pruneES[ep * 24 + sp]);

// Phase-2 IDA*: find a completion of length <= limit for coords (cp, ep, sp); returns move list or null.
function solvePhase2(cp, ep, sp, limit) {
  const path = [];
  const dfs = (cp, ep, sp, depth, lastFace, lastAxis) => {
    if (nodes++ > nodeCap) return false;
    if (depth === 0) return cp === 0 && ep === 0 && sp === 0;
    if (h2(cp, ep, sp) > depth) return false;
    for (let k = 0; k < 10; k++) {
      const m = P2MOVES[k], face = FACE_OF(m), axis = AXIS_OF_FACE[face];
      if (face === lastFace) continue;
      if (axis === lastAxis && face < lastFace) continue;
      path.push(m);
      if (dfs(cornerMove2[cp * 10 + k], edgeMove2[ep * 10 + k], slicePermMove2[sp * 10 + k], depth - 1, face, axis)) return true;
      path.pop();
      if (nodes > nodeCap) return false;
    }
    return false;
  };
  for (let d = h2(cp, ep, sp); d <= limit; d++) {
    path.length = 0;
    if (dfs(cp, ep, sp, d, -1, -1)) return path.slice();
    if (nodes > nodeCap) return null;
  }
  return null;
}

// Solve one cubie cube; budget counts DFS nodes. When target is set, only a solution strictly shorter
// than target is of interest (pass 1 then aims at target-1, not 22). Returns move array or null.
function solveCube(cube, budget, target = null) {
  nodes = 0; nodeCap = budget;
  const tw0 = twistOf(cube.co), fl0 = flipOf(cube.eo), sl0 = sliceOf(cube.ep);
  let best = null;
  const lb1 = h1(tw0, fl0, sl0);
  const path = [];
  let onEndpoint = () => false; // returns true -> unwind immediately
  // The DFS walks coordinates only (three table lookups per node, no allocation); the endpoint's
  // phase-2 coordinates are recovered by replaying the path over the original cube, which is rare
  // compared with internal nodes.
  const dfs1 = (tw, fl, sl, depth, lastFace, lastAxis) => {
    if (nodes++ > nodeCap) return true;
    if (depth === 0) {
      if (tw === 0 && fl === 0 && sl === SLICE_GOAL) return onEndpoint();
      return false;
    }
    if (h1(tw, fl, sl) > depth) return false;
    for (let m = 0; m < 18; m++) {
      const face = FACE_OF(m), axis = AXIS_OF_FACE[face];
      if (face === lastFace) continue;
      if (axis === lastAxis && face < lastFace) continue;
      path.push(m);
      const stop = dfs1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth - 1, face, axis);
      path.pop();
      if (stop || nodes > nodeCap) return true;
    }
    return false;
  };
  const endpointCoords = () => {
    const st = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
    for (const m of path) applyMoveToArrays(st, m);
    return [permRank(st.cp), permRank(st.ep.slice(0, 8)), permRank(st.ep.slice(8).map((x) => x - 8))];
  };
  // Pass 1: a first complete solution (at most 22 moves, or target-1 when chasing an incumbent).
  const cap1 = target === null ? 22 : target - 1;
  onEndpoint = () => {
    const [cp2, ep2, sp2] = endpointCoords();
    const limit = cap1 - path.length;
    if (limit >= 0 && h2(cp2, ep2, sp2) <= limit) {
      const tail = solvePhase2(cp2, ep2, sp2, limit);
      if (tail !== null) { best = path.concat(tail); return true; }
    }
    return false;
  };
  for (let d1 = lb1; d1 <= 12 && best === null; d1++) {
    if (dfs1(tw0, fl0, sl0, d1, -1, -1)) break;
    if (nodes > nodeCap) break;
  }
  if (best === null) { lastNodesUsed = nodes; return null; }
  // Pass 2: optimise against the incumbent.
  onEndpoint = () => {
    const [cp2, ep2, sp2] = endpointCoords();
    const limit = best.length - 1 - path.length;
    if (limit >= 0 && h2(cp2, ep2, sp2) <= limit) {
      const tail = solvePhase2(cp2, ep2, sp2, limit);
      if (tail !== null) best = path.concat(tail);
    }
    return false;
  };
  for (let d1 = lb1; d1 < best.length && d1 <= 14; d1++) {
    dfs1(tw0, fl0, sl0, d1, -1, -1);
    if (nodes > nodeCap) break;
  }
  lastNodesUsed = nodes;
  return best;
}

/** Merge adjacent turns of one face (U U2 -> U', U U' -> cancel, ...): shortens the written sequence. */
function mergeAdjacent(moves) {
  const out = [];
  for (const m of moves) {
    const face = FACE_OF(m);
    if (out.length && FACE_OF(out[out.length - 1]) === face) {
      const prev = out.pop();
      const sum = ((prev % 3) + 1 + ((m % 3) + 1)) % 4; // quarter-turn units
      if (sum !== 0) out.push(face * 3 + (sum - 1));
    } else out.push(m);
  }
  return out;
}

const moveName = (m) => FACES[FACE_OF(m)] + ['', '2', "'"][m % 3];

// ---------- whole-cube rotations (axis variants) ----------
// Facelet position/normal in 3D (x: R+, y: U+, z: F+), per the net in the header.
function faceletPN(idx) {
  const face = (idx / 9) | 0, r = ((idx % 9) / 3) | 0, c = idx % 3;
  switch (face) {
    case 0: return [[c - 1, 1, r - 1], [0, 1, 0]];        // U: F at bottom
    case 1: return [[1, 1 - r, 1 - c], [1, 0, 0]];        // R
    case 2: return [[c - 1, 1 - r, 1], [0, 0, 1]];        // F
    case 3: return [[c - 1, -1, 1 - r], [0, -1, 0]];      // D: F at top
    case 4: return [[-1, 1 - r, c - 1], [-1, 0, 0]];      // L
    default: return [[1 - c, 1 - r, -1], [0, 0, -1]];     // B
  }
}
function pnToFacelet(p, n) {
  let face;
  if (n[1] === 1) face = 0; else if (n[0] === 1) face = 1; else if (n[2] === 1) face = 2;
  else if (n[1] === -1) face = 3; else if (n[0] === -1) face = 4; else face = 5;
  let r, c;
  switch (face) {
    case 0: r = p[2] + 1; c = p[0] + 1; break;
    case 1: r = 1 - p[1]; c = 1 - p[2]; break;
    case 2: r = 1 - p[1]; c = p[0] + 1; break;
    case 3: r = 1 - p[2]; c = p[0] + 1; break;
    case 4: r = 1 - p[1]; c = p[2] + 1; break;
    default: r = 1 - p[1]; c = 1 - p[0]; break;
  }
  return face * 9 + r * 3 + c;
}
const rotX = ([x, y, z]) => [x, -z, y];  // +90 deg about the R axis: U -> F
const rotZ = ([x, y, z]) => [-y, x, z];  // +90 deg about the F axis: U -> L
const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function faceMapOf(rot) { // faceMap[f] = the face that face f's centre moves to under rot
  return FACE_NORMALS.map((n) => FACE_NORMALS.findIndex((m) => {
    const r = rot(n); return r[0] === m[0] && r[1] === m[1] && r[2] === m[2];
  }));
}
function rotationPerm(rot) { // P[targetIndex] = sourceIndex for the rotated string
  const P = new Array(54);
  for (let i = 0; i < 54; i++) {
    const [p, n] = faceletPN(i);
    P[pnToFacelet(rot(p), rot(n))] = i;
  }
  return P;
}
function rotateString(s, rot) {
  // Geometrically rotate the whole cube, then rename colours so the centres sit on their home faces
  // again: the result is the standard facelet string of the conjugated cube R*C*R^-1.
  const P = rotationPerm(rot), raw = new Array(54);
  for (let j = 0; j < 54; j++) raw[j] = s[P[j]];
  const rename = {};
  for (let f = 0; f < 6; f++) rename[raw[9 * f + 4]] = FACES[f];
  return raw.map((ch) => rename[ch]).join('');
}
const invertPerm = (p) => { const q = new Array(p.length); p.forEach((v, i) => { q[v] = i; }); return q; };

// Solve a facelet string, trying several views of the cube under one shared node budget.
// variantCap caps each single view; totalBudget caps the sum. Returns merged move array or null.
function solveString(s, totalBudget = 24_000_000, variantCap = 4_000_000) {
  const base = fromFacelets(s);
  const variants = [{ cube: base, map: (mv) => mv }, { cube: invertCube(base), map: invertMoves }];
  for (const rot of [rotX, rotZ]) {
    const rc = fromFacelets(rotateString(s, rot));
    const ifm = invertPerm(faceMapOf(rot));
    const remap = (mv) => mv.map((m) => ifm[FACE_OF(m)] * 3 + (m % 3));
    variants.push({ cube: rc, map: remap });
    variants.push({ cube: invertCube(rc), map: (mv) => remap(invertMoves(mv)) });
  }
  let best = null, spent = 0;
  for (const v of variants) {
    if (best !== null && best.length <= 16) break;
    const cap = Math.min(variantCap, totalBudget - spent);
    if (cap <= 0) break;
    const sol = solveCube(v.cube, cap, best === null ? null : best.length);
    spent += lastNodesUsed;
    if (sol !== null) {
      const mapped = mergeAdjacent(v.map(sol));
      if (best === null || mapped.length < best.length) best = mapped;
    }
  }
  return best;
}

// ---------- entry point ----------
{
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildTables();
  for (const id of readdirSync(I).sort()) {
    const sol = solveString(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (sol ?? []).map(moveName).join(' ') + '\n');
  }
}
