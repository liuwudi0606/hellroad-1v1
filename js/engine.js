/**
 * 1v1 对战引擎（本地热座）
 *
 * 布置：后手为先手指定 3 个落点 → 先手选自己最后 1 个 → 剩余 4 个归后手
 * 例：黄方先手时，由红方决定黄方 3 辆车的位置。
 */

import {
  BOARD_SIZE,
  CENTER,
  cellsOf,
  generateLayout,
  inBounds,
  isEdge,
} from "./layout.js";

export const TEAMS = {
  red: { id: "red", name: "红方", color: "#e5484d" },
  yellow: { id: "yellow", name: "黄方", color: "#f5d90a" },
};

/** 默认获胜逃脱数（可被房间设置覆盖） */
export const WIN_ESCAPES = 3;
/** @deprecated 旧累计时限；现为单回合默认秒数 */
export const TIME_BANK_MS = 60_000;

export const TURN_TIME_OPTIONS_MS = Object.freeze([
  30_000, 45_000, 60_000, 90_000, 120_000,
]);
export const WIN_ESCAPES_OPTIONS = Object.freeze([2, 3, 4]);

export const DEFAULT_SETTINGS = Object.freeze({
  turnTimeMs: 60_000,
  winEscapes: 3,
});

export function normalizeSettings(raw = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  let turnTimeMs = Number(src.turnTimeMs ?? src.timeBankMs ?? src.timeBank);
  if (!Number.isFinite(turnTimeMs) || turnTimeMs <= 0) {
    turnTimeMs = DEFAULT_SETTINGS.turnTimeMs;
  }
  if (!TURN_TIME_OPTIONS_MS.includes(turnTimeMs)) {
    turnTimeMs = TURN_TIME_OPTIONS_MS.reduce((best, cur) =>
      Math.abs(cur - turnTimeMs) < Math.abs(best - turnTimeMs) ? cur : best
    );
  }
  let winEscapes = Number(src.winEscapes ?? WIN_ESCAPES);
  if (!WIN_ESCAPES_OPTIONS.includes(winEscapes)) {
    winEscapes = DEFAULT_SETTINGS.winEscapes;
  }
  return { turnTimeMs, winEscapes };
}

/** 每回合开始时重置双方显示为完整单回合时限（仅当前行棋方扣时） */
export function armTurnClock(state) {
  const ms = state.turnTimeMs || DEFAULT_SETTINGS.turnTimeMs;
  state.timeLeft.red = ms;
  state.timeLeft.yellow = ms;
}

export function createMatch(options = {}) {
  const seed = options.seed ?? ((Math.random() * 2 ** 32) >>> 0);
  const layout = generateLayout(seed);
  const settings = normalizeSettings(
    options.settings || {
      turnTimeMs: options.turnTimeMs ?? options.timeBankMs,
      winEscapes: options.winEscapes,
    }
  );

  const pieces = new Map();

  for (const b of layout.barriers) {
    pieces.set(b.id, {
      id: b.id,
      kind: "barrier",
      team: null,
      r: b.r,
      c: b.c,
      len: 1,
      orient: "H",
      escaped: false,
    });
  }

  for (const n of layout.neutrals) {
    pieces.set(n.id, {
      id: n.id,
      kind: "neutral",
      team: null,
      r: n.r,
      c: n.c,
      len: n.len,
      orient: n.orient,
      escaped: false,
    });
  }

  return {
    seed: layout.seed,
    layoutMeta: layout.meta,
    slots: layout.slots,
    pieces,
    phase: "menu", // menu | setup | play | result
    first: "red",
    second: "yellow",
    turn: "red",
    setup: {
      step: 0, // 0 后手摆先手3辆；1 先手摆自己1辆
      placed: {},
    },
    lastMovedNeutralId: null,
    escapes: { red: 0, yellow: 0 },
    escapedIds: { red: [], yellow: [] },
    timeLeft: { red: settings.turnTimeMs, yellow: settings.turnTimeMs },
    turnTimeMs: settings.turnTimeMs,
    winEscapes: settings.winEscapes,
    /** 兼容旧字段名 */
    timeBank: settings.turnTimeMs,
    settings,
    stats: {
      moves: { red: 0, yellow: 0 },
      neutralsMoved: { red: 0, yellow: 0 },
      ownMoved: { red: 0, yellow: 0 },
      startedAt: 0,
      endedAt: 0,
      durationMs: 0,
      winner: null,
      reason: null,
    },
    selectedId: null,
    message: "",
  };
}

/** 布置阶段：当前谁在点落点 */
export function setupActor(state) {
  if (state.phase !== "setup") return null;
  return state.setup.step === 0 ? state.second : state.first;
}

/** 布置阶段：当前落点会归属哪一方 */
export function setupOwner(state) {
  if (state.phase !== "setup") return null;
  return state.first; // step0/1 都是在放先手的车；后手 4 辆自动填
}

export function setupHint(state) {
  const actor = TEAMS[setupActor(state)].name;
  const owner = TEAMS[state.first].name;
  if (state.setup.step === 0) {
    const n = Object.values(state.setup.placed).filter(
      (t) => t === state.first
    ).length;
    return `${actor}操作：为${owner}指定落点（已选 ${n}/3）`;
  }
  return `${owner}操作：为自己选择最后 1 个落点`;
}

export function buildOcc(state) {
  const occ = Array.from({ length: BOARD_SIZE }, () =>
    Array(BOARD_SIZE).fill(null)
  );
  for (const p of state.pieces.values()) {
    if (p.escaped) continue;
    if (p.kind === "barrier") {
      occ[p.r][p.c] = p.id;
      continue;
    }
    for (const { r, c } of cellsOf(p)) {
      occ[r][c] = p.id;
    }
  }
  return occ;
}

export function slideDestination(piece, occ, dr, dc) {
  if (piece.orient === "H" && dr !== 0) return null;
  if (piece.orient === "V" && dc !== 0) return null;
  if (dr === 0 && dc === 0) return null;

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

  if (!moved) return null;
  return { r, c };
}

export function legalMovesFor(state, pieceId) {
  const piece = state.pieces.get(pieceId);
  if (!piece || piece.escaped || piece.kind === "barrier") return [];
  if (!canControl(state, piece)) return [];

  const occ = buildOcc(state);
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

  const moves = [];
  for (const [dr, dc] of dirs) {
    const dest = slideDestination(piece, occ, dr, dc);
    if (dest) moves.push({ dr, dc, ...dest });
  }
  return moves;
}

export function canControl(state, piece) {
  if (state.phase !== "play") return false;
  if (!piece || piece.kind === "barrier" || piece.escaped) return false;
  if (piece.kind === "neutral") {
    return piece.id !== state.lastMovedNeutralId;
  }
  return piece.team === state.turn;
}

function touchesEdge(piece) {
  for (const { r, c } of cellsOf(piece)) {
    if (isEdge(r, c)) return true;
  }
  return false;
}

export function applyMove(state, pieceId, destR, destC) {
  if (state.phase !== "play") return { ok: false, reason: "not-play" };
  if (state.timeLeft[state.turn] <= 0) return { ok: false, reason: "no-time" };

  const piece = state.pieces.get(pieceId);
  if (!piece) return { ok: false, reason: "missing" };
  if (!canControl(state, piece)) return { ok: false, reason: "forbidden" };

  const moves = legalMovesFor(state, pieceId);
  const hit = moves.find((m) => m.r === destR && m.c === destC);
  if (!hit) return { ok: false, reason: "illegal" };

  piece.r = destR;
  piece.c = destC;

  const team = state.turn;
  state.stats.moves[team] += 1;
  if (piece.kind === "neutral") {
    state.stats.neutralsMoved[team] += 1;
    state.lastMovedNeutralId = piece.id;
  } else {
    state.stats.ownMoved[team] += 1;
    state.lastMovedNeutralId = null;
  }

  let escaped = false;
  if (piece.team && touchesEdge(piece)) {
    piece.escaped = true;
    state.escapes[piece.team] += 1;
    state.escapedIds[piece.team].push(piece.id);
    escaped = true;
  }

  state.selectedId = null;

  const need = state.winEscapes || WIN_ESCAPES;
  if (state.escapes[team] >= need) {
    endMatch(state, team, "escape");
    return { ok: true, escaped, win: true };
  }

  passTurn(state);
  return { ok: true, escaped, win: false };
}

export function passTurn(state) {
  if (state.phase !== "play") return;
  state.turn = state.turn === "red" ? "yellow" : "red";
  state.selectedId = null;
  armTurnClock(state);
  state.message = `${TEAMS[state.turn].name} 行动`;
}

function loseByTimeout(state, loser) {
  const winner = loser === "red" ? "yellow" : "red";
  endMatch(state, winner, "timeout");
  state.message = `${TEAMS[loser].name} 超时判负`;
}

export function endMatch(state, winner, reason) {
  state.phase = "result";
  state.stats.winner = winner;
  state.stats.reason = reason;
  state.stats.endedAt = Date.now();
  if (state.stats.startedAt) {
    state.stats.durationMs = state.stats.endedAt - state.stats.startedAt;
  }
  state.selectedId = null;
}

export function startSeat(state, firstIsRed) {
  state.first = firstIsRed ? "red" : "yellow";
  state.second = firstIsRed ? "yellow" : "red";
  state.turn = state.first;
  state.phase = "setup";
  state.setup = { step: 0, placed: {} };
  state.message = setupHint(state);
}

export function placeSetupCar(state, slotId, orientOverride) {
  if (state.phase !== "setup") return { ok: false };
  if (state.setup.placed[slotId]) return { ok: false, reason: "taken" };
  if (state.setup.step > 1) return { ok: false };

  const slot = state.slots.find((s) => s.id === slotId);
  if (!slot) return { ok: false };

  // step0/1：放的都是先手的车（step0 由后手代为指定）
  const owner = state.first;
  const id = `${owner}-s${slotId}`;
  state.pieces.set(id, {
    id,
    kind: "team",
    team: owner,
    r: slot.r,
    c: slot.c,
    len: 2,
    orient: orientOverride || slot.orient,
    escaped: false,
    slotId,
  });
  state.setup.placed[slotId] = owner;

  if (state.setup.step === 0) {
    const firstPlaced = Object.values(state.setup.placed).filter(
      (t) => t === state.first
    ).length;
    if (firstPlaced >= 3) {
      state.setup.step = 1;
    }
    state.message = setupHint(state);
    return { ok: true };
  }

  // step1 完成 → 剩余 4 格自动归后手
  for (const s of state.slots) {
    if (state.setup.placed[s.id]) continue;
    const nid = `${state.second}-s${s.id}`;
    state.pieces.set(nid, {
      id: nid,
      kind: "team",
      team: state.second,
      r: s.r,
      c: s.c,
      len: 2,
      orient: s.orient,
      escaped: false,
      slotId: s.id,
    });
    state.setup.placed[s.id] = state.second;
  }
  beginPlay(state);
  return { ok: true, started: true };
}

export function beginPlay(state) {
  state.phase = "play";
  state.turn = state.first;
  state.stats.startedAt = Date.now();
  armTurnClock(state);
  state.message = `${TEAMS[state.turn].name} 行动`;
}

export function tickClock(state, dtMs) {
  if (state.phase !== "play") return;
  const t = state.turn;
  if (state.timeLeft[t] <= 0) return;
  state.timeLeft[t] = Math.max(0, state.timeLeft[t] - dtMs);
  if (state.timeLeft[t] <= 0) {
    loseByTimeout(state, t);
  }
}

export function emptySlots(state) {
  return state.slots.filter((s) => !state.setup.placed[s.id]);
}

export { BOARD_SIZE, CENTER, cellsOf, isEdge, inBounds };
