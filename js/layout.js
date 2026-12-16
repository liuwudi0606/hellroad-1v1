/**
 * 受控随机布局生成器
 *
 * 1. 14×14；中心 6×6 内随机生成 8 个不重叠落点。
 * 2. 圆形死障碍固定 4 个且分散（互不挨着）；不上最外两圈、不进中心。
 * 3. 中立车禁止进中心 6×6；数量固定贴近原版密度：
 *    2 格车 30 + 3 格车 14 = 44 辆（约占外围可放区一半以上）。
 * 4. 四边留空；撤中立后 8 落点仍可仅靠障碍滑到边缘。
 * 5. 多数落点无法一步逃出。
 * 6. 禁止死锁开局：
 *    - 硬夹：两端被障碍/同向车/边界贴住
 *    - 更严：任一落点/中立车开局必须至少有一格可滑（含十字挡死）
 *    - 中心门口十字向钉死；同轨同向永久封死（同列上下竖中立夹竖车等）
 *    - 冻结传播：不可动十字向车也当墙
 */

export const BOARD_SIZE = 14;

/** 中心 6×6：行列 4～9 */
export const CENTER = Object.freeze({ r0: 4, c0: 4, r1: 9, c1: 9 });

export function cellsOf(piece) {
  const cells = [];
  for (let i = 0; i < piece.len; i++) {
    cells.push(
      piece.orient === "H"
        ? { r: piece.r, c: piece.c + i }
        : { r: piece.r + i, c: piece.c }
    );
  }
  return cells;
}

export function inBounds(r, c) {
  return r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE;
}

export function isCenter(r, c) {
  return (
    r >= CENTER.r0 && r <= CENTER.r1 && c >= CENTER.c0 && c <= CENTER.c1
  );
}

export function isEdge(r, c) {
  return r === 0 || c === 0 || r === BOARD_SIZE - 1 || c === BOARD_SIZE - 1;
}

function isOuterRing(r, c) {
  return r <= 1 || c <= 1 || r >= BOARD_SIZE - 2 || c >= BOARD_SIZE - 2;
}

function randInt(rng, a, b) {
  return a + Math.floor(rng() * (b - a + 1));
}

function shuffle(rng, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** mulberry32 */
export function makeRng(seed) {
  let t = seed >>> 0;
  return function rng() {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function emptyOcc() {
  return Array.from({ length: BOARD_SIZE }, () =>
    Array(BOARD_SIZE).fill(null)
  );
}

function markCells(occ, cells, id) {
  for (const { r, c } of cells) {
    if (!inBounds(r, c) || occ[r][c] != null) return false;
  }
  for (const { r, c } of cells) occ[r][c] = id;
  return true;
}

function countOccupied(occ) {
  let n = 0;
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) if (occ[r][c] != null) n++;
  }
  return n;
}

function freeOnEdge(occ, edge) {
  let n = 0;
  if (edge === "top") {
    for (let c = 0; c < BOARD_SIZE; c++) if (occ[0][c] == null) n++;
  } else if (edge === "bottom") {
    for (let c = 0; c < BOARD_SIZE; c++) if (occ[BOARD_SIZE - 1][c] == null) n++;
  } else if (edge === "left") {
    for (let r = 0; r < BOARD_SIZE; r++) if (occ[r][0] == null) n++;
  } else {
    for (let r = 0; r < BOARD_SIZE; r++) if (occ[r][BOARD_SIZE - 1] == null) n++;
  }
  return n;
}

function pieceFromSlot(slot, id) {
  return { id, r: slot.r, c: slot.c, len: 2, orient: slot.orient };
}

/** 中心 6×6 内所有合法 2 格落点候选 */
function slotCandidates() {
  const list = [];
  for (let r = CENTER.r0; r <= CENTER.r1; r++) {
    for (let c = CENTER.c0; c <= CENTER.c1 - 1; c++) {
      list.push({ r, c, orient: "H" });
    }
  }
  for (let r = CENTER.r0; r <= CENTER.r1 - 1; r++) {
    for (let c = CENTER.c0; c <= CENTER.c1; c++) {
      list.push({ r, c, orient: "V" });
    }
  }
  return list;
}

/**
 * 在中心 6×6 随机挑 8 个不重叠落点（横竖都有）
 */
export function generateStartSlots(rng) {
  for (let tryN = 0; tryN < 80; tryN++) {
    const occ = emptyOcc();
    const picked = [];
    const cands = shuffle(rng, slotCandidates());
    for (const cand of cands) {
      if (picked.length >= 8) break;
      const id = `slot-${picked.length}`;
      const piece = { id, r: cand.r, c: cand.c, len: 2, orient: cand.orient };
      if (!markCells(occ, cellsOf(piece), id)) continue;
      picked.push({
        id: picked.length,
        r: cand.r,
        c: cand.c,
        orient: cand.orient,
      });
    }
    if (picked.length < 8) continue;
    const h = picked.filter((s) => s.orient === "H").length;
    const v = picked.length - h;
    // 至少各 2 个朝向，避免全横/全竖太单调
    if (h < 2 || v < 2) continue;
    return picked;
  }
  // 保底：环状固定（仍保证 8 个）
  return [
    { id: 0, r: 4, c: 5, orient: "H" },
    { id: 1, r: 4, c: 7, orient: "H" },
    { id: 2, r: 5, c: 4, orient: "V" },
    { id: 3, r: 5, c: 9, orient: "V" },
    { id: 4, r: 7, c: 4, orient: "V" },
    { id: 5, r: 7, c: 9, orient: "V" },
    { id: 6, r: 9, c: 5, orient: "H" },
    { id: 7, r: 9, c: 7, orient: "H" },
  ];
}

function canReachEdge(piece, barrierSet) {
  const key = (r, c) => r * BOARD_SIZE + c;
  const onEdge = (pr, pc) => {
    for (let i = 0; i < piece.len; i++) {
      const r = piece.orient === "H" ? pr : pr + i;
      const c = piece.orient === "H" ? pc + i : pc;
      if (isEdge(r, c)) return true;
    }
    return false;
  };

  const dirs =
    piece.orient === "H"
      ? [
          [0, -1],
          [0, 1],
        ]
      : [
          [-1, 0],
          [1, 0],
        ];

  const seen = new Set([key(piece.r, piece.c)]);
  const q = [{ r: piece.r, c: piece.c }];

  while (q.length) {
    const cur = q.shift();
    if (onEdge(cur.r, cur.c)) return true;

    for (const [dr, dc] of dirs) {
      let r = cur.r;
      let c = cur.c;
      let last = null;
      while (true) {
        const nr = r + dr;
        const nc = c + dc;
        let fits = true;
        for (let i = 0; i < piece.len; i++) {
          const cr = piece.orient === "H" ? nr : nr + i;
          const cc = piece.orient === "H" ? nc + i : nc;
          if (!inBounds(cr, cc) || barrierSet.has(key(cr, cc))) {
            fits = false;
            break;
          }
        }
        if (!fits) break;
        r = nr;
        c = nc;
        last = { r, c };
      }
      if (!last) continue;
      const k = key(last.r, last.c);
      if (!seen.has(k)) {
        seen.add(k);
        q.push(last);
      }
    }
  }
  return false;
}

function canEscapeInOneSlide(piece, occ) {
  const dirs =
    piece.orient === "H"
      ? [
          [0, -1],
          [0, 1],
        ]
      : [
          [-1, 0],
          [1, 0],
        ];

  for (const [dr, dc] of dirs) {
    let r = piece.r;
    let c = piece.c;
    let moved = false;
    while (true) {
      const nr = r + dr;
      const nc = c + dc;
      let fits = true;
      for (let i = 0; i < piece.len; i++) {
        const cr = piece.orient === "H" ? nr : nr + i;
        const cc = piece.orient === "H" ? nc + i : nc;
        if (!inBounds(cr, cc)) {
          fits = false;
          break;
        }
        const owner = occ[cr][cc];
        if (owner != null && owner !== piece.id) {
          fits = false;
          break;
        }
      }
      if (!fits) break;
      r = nr;
      c = nc;
      moved = true;
    }
    if (!moved) continue;
    for (let i = 0; i < piece.len; i++) {
      const cr = piece.orient === "H" ? r : r + i;
      const cc = piece.orient === "H" ? c + i : c;
      if (isEdge(cr, cc)) return true;
    }
  }
  return false;
}

function tryPlaceBarrier(rng, occ, barriers, id) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const r = randInt(rng, 2, BOARD_SIZE - 3);
    const c = randInt(rng, 2, BOARD_SIZE - 3);
    if (isCenter(r, c)) continue;
    if (occ[r][c] != null) continue;
    // 圆形死障碍彼此至少隔 3 格，避免扎堆
    let tooClose = false;
    for (const b of barriers) {
      if (Math.abs(b.r - r) + Math.abs(b.c - c) < 3) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    occ[r][c] = id;
    barriers.push({ id, r, c, kind: "barrier" });
    return true;
  }
  return false;
}

/** 轴向两端紧邻格（越界也返回，便于判硬挡） */
function axisEndCells(piece) {
  if (piece.orient === "H") {
    return [
      { r: piece.r, c: piece.c - 1 },
      { r: piece.r, c: piece.c + piece.len },
    ];
  }
  return [
    { r: piece.r - 1, c: piece.c },
    { r: piece.r + piece.len, c: piece.c },
  ];
}

/**
 * 硬挡：棋盘外 / 障碍 / 同向车。
 * 空格或十字向车不算——后者还能挪开，不是死夹。
 */
function isHardBlockAt(occ, idMap, piece, r, c) {
  if (!inBounds(r, c)) return true;
  const id = occ[r][c];
  if (id == null) return false;
  const other = idMap.get(id);
  if (!other) return true;
  if (other.kind === "barrier") return true;
  if (other.orient && other.orient === piece.orient) return true;
  return false;
}

/** 两端都被硬挡贴住 → 永久夹死 */
export function isHardWedged(piece, occ, idMap) {
  const ends = axisEndCells(piece);
  return ends.every((e) => isHardBlockAt(occ, idMap, piece, e.r, e.c));
}

function buildIdMap(slots, barriers, neutrals) {
  const map = new Map();
  for (const b of barriers) {
    map.set(b.id, { id: b.id, kind: "barrier", r: b.r, c: b.c, len: 1 });
  }
  for (const s of slots) {
    const id = `slot-${s.id}`;
    map.set(id, {
      id,
      kind: "slot",
      r: s.r,
      c: s.c,
      len: 2,
      orient: s.orient,
    });
  }
  for (const n of neutrals) {
    map.set(n.id, n);
  }
  return map;
}

function allMovablePieces(slots, neutrals) {
  const list = [];
  for (const s of slots) {
    list.push({
      id: `slot-${s.id}`,
      r: s.r,
      c: s.c,
      len: 2,
      orient: s.orient,
      kind: "slot",
    });
  }
  for (const n of neutrals) list.push(n);
  return list;
}

/** 轴向至少能滑出一格（与局内 slide 第一步一致） */
export function canPieceSlide(piece, occ) {
  const dirs =
    piece.orient === "H"
      ? [
          [0, -1],
          [0, 1],
        ]
      : [
          [-1, 0],
          [1, 0],
        ];
  for (const [dr, dc] of dirs) {
    const nr = piece.r + dr;
    const nc = piece.c + dc;
    let fits = true;
    for (let i = 0; i < piece.len; i++) {
      const cr = piece.orient === "H" ? nr : nr + i;
      const cc = piece.orient === "H" ? nc + i : nc;
      if (!inBounds(cr, cc)) {
        fits = false;
        break;
      }
      const owner = occ[cr][cc];
      if (owner != null && owner !== piece.id) {
        fits = false;
        break;
      }
    }
    if (fits) return true;
  }
  return false;
}

/**
 * 中心出口被钉死：横落点所在行，中心左右门外侧格子都被竖车/障碍堵住；
 * 竖落点同理（上下门外被横车/障碍堵住）。
 * → 「中心左右两个竖向中立」夹死横车出路。
 */
function hasPinnedCenterGates(slots, occ, idMap) {
  for (const slot of slots) {
    if (slot.orient === "H") {
      const r = slot.r;
      const lc = CENTER.c0 - 1;
      const rc = CENTER.c1 + 1;
      if (!inBounds(r, lc) || !inBounds(r, rc)) continue;
      const L = idMap.get(occ[r][lc]);
      const R = idMap.get(occ[r][rc]);
      const blockH = (o) =>
        o && (o.kind === "barrier" || o.orient === "V");
      if (blockH(L) && blockH(R)) return true;
    } else {
      const c = slot.c;
      const tr = CENTER.r0 - 1;
      const br = CENTER.r1 + 1;
      if (!inBounds(tr, c) || !inBounds(br, c)) continue;
      const T = idMap.get(occ[tr][c]);
      const B = idMap.get(occ[br][c]);
      const blockV = (o) =>
        o && (o.kind === "barrier" || o.orient === "H");
      if (blockV(T) && blockV(B)) return true;
    }
  }
  return false;
}

/** 同轨：横车同行 / 竖车同列（同向车永远无法互相穿过） */
function sharesTrack(a, b) {
  if (a.orient !== b.orient) return false;
  return a.orient === "H" ? a.r === b.r : a.c === b.c;
}

/**
 * 落点逃逸墙：障碍 + 同轨同向车（永久挡）+ 当前冻住的十字向车。
 * 同列上下竖中立夹死竖落点，就靠「同轨同向」抓出来。
 */
function escapeWallForSlot(slot, slots, barriers, neutrals, occ) {
  const wall = new Set();
  const add = (r, c) => wall.add(r * BOARD_SIZE + c);

  for (const b of barriers) add(b.r, b.c);

  for (const n of neutrals) {
    if (n.orient === slot.orient && sharesTrack(slot, n)) {
      for (const cell of cellsOf(n)) add(cell.r, cell.c);
      continue;
    }
    if (!canPieceSlide(n, occ)) {
      for (const cell of cellsOf(n)) add(cell.r, cell.c);
    }
  }

  for (const other of slots) {
    if (other.id === slot.id) continue;
    const p = pieceFromSlot(other, `slot-${other.id}`);
    if (other.orient === slot.orient && sharesTrack(slot, other)) {
      for (const cell of cellsOf(p)) add(cell.r, cell.c);
      continue;
    }
    if (!canPieceSlide(p, occ)) {
      for (const cell of cellsOf(p)) add(cell.r, cell.c);
    }
  }
  return wall;
}

/** 任一落点在「同轨永久挡 + 冻住墙」下仍到不了边缘 */
function hasUnescapableSlots(slots, barriers, neutrals, occ) {
  for (const s of slots) {
    const wall = escapeWallForSlot(s, slots, barriers, neutrals, occ);
    const p = { r: s.r, c: s.c, len: 2, orient: s.orient };
    if (!canReachEdge(p, wall)) return true;
  }
  return false;
}

/**
 * 开局死锁判定（严格）：
 * 1) 硬夹：两端障碍/同向/边界
 * 2) 软死：任一落点或中立车当前 0 步可滑
 * 3) 中心左右/上下出口同时被十字向车钉住
 * 4) 同轨同向永久封死（竖落点被同列上下竖中立夹死等）+ 冻住墙传播
 */
export function hasDeadlockLayout(slots, barriers, neutrals, occ) {
  const idMap = buildIdMap(slots, barriers, neutrals);
  const pieces = allMovablePieces(slots, neutrals);

  for (const p of pieces) {
    if (isHardWedged(p, occ, idMap)) return true;
    if (!canPieceSlide(p, occ)) return true;
  }
  if (hasPinnedCenterGates(slots, occ, idMap)) return true;
  if (hasUnescapableSlots(slots, barriers, neutrals, occ)) return true;
  return false;
}

/** @deprecated 名称保留，内部已升级为完整死锁检测 */
function hasHardWedge(slots, barriers, neutrals, occ) {
  return hasDeadlockLayout(slots, barriers, neutrals, occ);
}

function unmarkCells(occ, cells) {
  for (const { r, c } of cells) {
    if (inBounds(r, c)) occ[r][c] = null;
  }
}

/** 原版观感：固定中立车数量与车长配比 */
export const NEUTRAL_FIXED = Object.freeze({
  len2: 30,
  len3: 14, // 合计 44
});

function allNeutralCandidates(len) {
  const list = [];
  // 横
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c <= BOARD_SIZE - len; c++) {
      const piece = { r, c, len, orient: "H" };
      if (cellsOf(piece).some((p) => isCenter(p.r, p.c))) continue;
      list.push({ r, c, orient: "H", len });
    }
  }
  // 竖
  for (let r = 0; r <= BOARD_SIZE - len; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const piece = { r, c, len, orient: "V" };
      if (cellsOf(piece).some((p) => isCenter(p.r, p.c))) continue;
      list.push({ r, c, orient: "V", len });
    }
  }
  return list;
}

/**
 * 试放一辆中立车：占格成功且不造成任何落点/中立硬夹死才提交。
 * @returns {boolean}
 */
function tryCommitNeutral(occ, slots, barriers, neutrals, piece) {
  const cells = cellsOf(piece);
  if (!markCells(occ, cells, piece.id)) return false;
  neutrals.push(piece);
  if (hasHardWedge(slots, barriers, neutrals, occ)) {
    neutrals.pop();
    unmarkCells(occ, cells);
    return false;
  }
  return true;
}

/** 按固定数量贪心放置；返回是否凑够 */
function placeFixedNeutrals(rng, occ, neutrals, nextIdRef, plan, slots, barriers) {
  const order = [];
  for (let i = 0; i < plan.len2; i++) order.push(2);
  for (let i = 0; i < plan.len3; i++) order.push(3);
  // 先放大的，减少碎空间导致放不下
  order.sort((a, b) => b - a);
  // 轻微打乱同车长顺序
  const big = order.filter((x) => x === 3);
  const small = order.filter((x) => x === 2);
  const seq = [...shuffle(rng, big), ...shuffle(rng, small)];

  for (const len of seq) {
    const cands = shuffle(rng, allNeutralCandidates(len));
    let placed = false;
    for (const cand of cands) {
      const id = `N${nextIdRef.v++}`;
      const piece = {
        id,
        type: "neutral",
        kind: "neutral",
        r: cand.r,
        c: cand.c,
        len,
        orient: cand.orient,
      };
      if (tryCommitNeutral(occ, slots, barriers, neutrals, piece)) {
        placed = true;
        break;
      }
    }
    if (!placed) return false;
  }
  return true;
}

function tryPlaceNeutral(rng, occ, neutrals, id, len, slots, barriers) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const orient = rng() < 0.5 ? "H" : "V";
    const maxR = orient === "H" ? BOARD_SIZE - 1 : BOARD_SIZE - len;
    const maxC = orient === "H" ? BOARD_SIZE - len : BOARD_SIZE - 1;
    const r = randInt(rng, 0, maxR);
    const c = randInt(rng, 0, maxC);
    const piece = { id, type: "neutral", kind: "neutral", r, c, len, orient };
    const cells = cellsOf(piece);
    if (cells.some((p) => isCenter(p.r, p.c))) continue;
    if (tryCommitNeutral(occ, slots, barriers, neutrals, piece)) return true;
  }
  return false;
}

/**
 * @param {number} [seed]
 */
export function generateLayout(seed = (Math.random() * 2 ** 32) >>> 0) {
  let lastErr = "unknown";

  // soft：死锁约束变严后，允许略减中立车以保证可生成
  const plans = [
    { ...NEUTRAL_FIXED },
    { len2: 28, len3: 12 },
    { len2: 26, len3: 10 },
    { len2: 24, len3: 8 },
    { len2: 22, len3: 8 },
  ];

  for (let soft = 0; soft < plans.length; soft++) {
    const plan = plans[soft];
    const need = plan.len2 + plan.len3;
    const minHardSlots = Math.max(3, 6 - soft);
    const edgeFreeMin = Math.max(2, 4 - soft);

    for (let attempt = 0; attempt < 120; attempt++) {
      const rng = makeRng((seed + soft * 10007 + attempt * 9176) >>> 0);
      const slots = generateStartSlots(rng);
      const occ = emptyOcc();
      const barriers = [];
      const neutrals = [];
      const nextIdRef = { v: 1 };

      for (const slot of slots) {
        const p = pieceFromSlot(slot, `slot-${slot.id}`);
        markCells(occ, cellsOf(p), p.id);
      }

      // 圆形死障碍：固定 4 个，分散
      let barrierOk = true;
      for (let i = 0; i < 4; i++) {
        if (!tryPlaceBarrier(rng, occ, barriers, `B${nextIdRef.v++}`)) {
          barrierOk = false;
          break;
        }
      }
      if (!barrierOk || barriers.length !== 4) {
        lastErr = `barriers ${barriers.length}`;
        continue;
      }
      // 障碍本身不能把落点两端硬夹死
      if (hasHardWedge(slots, barriers, [], occ)) {
        lastErr = "slot wedged by barriers";
        continue;
      }

      if (!placeFixedNeutrals(rng, occ, neutrals, nextIdRef, plan, slots, barriers)) {
        lastErr = `neutrals place fail need=${need}`;
        continue;
      }
      if (neutrals.length !== need) {
        lastErr = `neutrals ${neutrals.length}/${need}`;
        continue;
      }
      if (hasHardWedge(slots, barriers, neutrals, occ)) {
        lastErr = "hard wedge";
        continue;
      }

      const fill = countOccupied(occ) / (BOARD_SIZE * BOARD_SIZE);

      const edges = ["top", "bottom", "left", "right"];
      if (edges.some((e) => freeOnEdge(occ, e) < edgeFreeMin)) {
        lastErr = "edge sealed";
        continue;
      }

      const barrierSet = new Set(
        barriers.map((b) => b.r * BOARD_SIZE + b.c)
      );
      let allReach = true;
      for (const slot of slots) {
        const p = { r: slot.r, c: slot.c, len: 2, orient: slot.orient };
        if (!canReachEdge(p, barrierSet)) {
          allReach = false;
          break;
        }
      }
      if (!allReach) {
        lastErr = "unreachable vs barriers";
        continue;
      }

      let hard = 0;
      for (const slot of slots) {
        const p = pieceFromSlot(slot, `slot-${slot.id}`);
        if (!canEscapeInOneSlide(p, occ)) hard++;
      }
      if (hard < minHardSlots) {
        lastErr = `too easy hard=${hard}`;
        continue;
      }

      return {
        seed: (seed + soft * 10007 + attempt * 9176) >>> 0,
        slots,
        barriers,
        neutrals,
        meta: {
          fill: Number(fill.toFixed(3)),
          barriers: barriers.length,
          neutrals: neutrals.length,
          hardSlots: hard,
          soft,
          attempts: attempt + 1,
        },
      };
    }
  }

  return fallbackLayout(seed, lastErr);
}

function fallbackLayout(seed, reason) {
  const rng = makeRng(seed ^ 0xa5a5a5a5);
  const slots = generateStartSlots(rng);
  const occ = emptyOcc();
  for (const slot of slots) {
    markCells(
      occ,
      cellsOf(pieceFromSlot(slot, `slot-${slot.id}`)),
      `slot-${slot.id}`
    );
  }
  const barriers = [];
  const neutrals = [];
  const nextIdRef = { v: 1 };
  for (let i = 0; i < 4; i++) {
    tryPlaceBarrier(rng, occ, barriers, `B${nextIdRef.v++}`);
  }
  // 若障碍已夹死落点，清掉障碍重放更松
  if (hasHardWedge(slots, barriers, [], occ)) {
    for (const b of barriers) occ[b.r][b.c] = null;
    barriers.length = 0;
    for (let i = 0; i < 4; i++) {
      tryPlaceBarrier(rng, occ, barriers, `B${nextIdRef.v++}`);
    }
  }
  const plans = [
    { len2: 26, len3: 10 },
    { len2: 22, len3: 8 },
    { len2: 18, len3: 6 },
  ];
  let ok = false;
  for (const plan of plans) {
    neutrals.length = 0;
    // 重建 occ：slots + barriers
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) occ[r][c] = null;
    }
    for (const slot of slots) {
      markCells(
        occ,
        cellsOf(pieceFromSlot(slot, `slot-${slot.id}`)),
        `slot-${slot.id}`
      );
    }
    for (const b of barriers) occ[b.r][b.c] = b.id;
    if (placeFixedNeutrals(rng, occ, neutrals, nextIdRef, plan, slots, barriers)) {
      ok = true;
      break;
    }
  }
  if (!ok) {
    while (neutrals.length < 24) {
      if (
        !tryPlaceNeutral(
          rng,
          occ,
          neutrals,
          `N${nextIdRef.v++}`,
          rng() < 0.7 ? 2 : 3,
          slots,
          barriers
        )
      ) {
        break;
      }
    }
  }
  return {
    seed,
    slots,
    barriers,
    neutrals,
    meta: {
      fill: countOccupied(occ) / (BOARD_SIZE * BOARD_SIZE),
      barriers: barriers.length,
      neutrals: neutrals.length,
      hardSlots: -1,
      soft: 99,
      attempts: 0,
      fallback: true,
      reason,
      noHardWedge: !hasHardWedge(slots, barriers, neutrals, occ),
    },
  };
}
