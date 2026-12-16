import * as Audio from "./audio.js";
import {
  BOARD_SIZE,
  CENTER,
  TEAMS,
  WIN_ESCAPES,
  applyMove,
  canControl,
  createMatch,
  emptySlots,
  legalMovesFor,
  placeSetupCar,
  setupActor,
  setupOwner,
  startSeat,
  tickClock,
} from "./engine.js";
import { createRoom, joinRoom } from "./net.js";
import { hydrateState, serializeState } from "./serialize.js";

const $ = (sel) => document.querySelector(sel);
const boardEl = $("#board");
const overlayEl = $("#overlay");
const hintEl = $("#hint");
const seedEl = $("#seedLabel");
const toastEl = $("#toast");

let state = null;
let lastTs = 0;
let animating = false;
let toastTimer = 0;
let lastSyncAt = 0;
/** 客机自己刚走完的子，收包时不再播一遍动画 */
let suppressFxPieceId = null;

/** @type {{ role: 'host'|'guest'|null, myTeam: 'red'|'yellow'|null, code: string|null, session: any, guestJoined: boolean }} */
const net = {
  role: null,
  myTeam: null,
  code: null,
  session: null,
  guestJoined: false,
};

function isOnline() {
  return net.role === "host" || net.role === "guest";
}

function canActNow() {
  if (!state) return false;
  if (!isOnline()) return true;
  if (state.phase === "setup") return setupActor(state) === net.myTeam;
  if (state.phase === "play") return state.turn === net.myTeam;
  return false;
}

function fmtTime(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function cellSize() {
  const wrap = $("#boardWrap");
  const pad = 6;
  const ww = Math.max(0, (wrap?.clientWidth || 0) - pad * 2);
  const wh = Math.max(0, (wrap?.clientHeight || 0) - pad * 2);
  const vw = Math.max(280, window.innerWidth - 20);
  const vh = Math.max(280, window.innerHeight);
  // 手机竖屏优先保证棋盘够大；桌面吃满 boardWrap
  const byViewport = Math.min(vw - 8, vh * 0.62);
  const side = Math.min(
    ww || byViewport,
    wh || byViewport,
    byViewport,
    720
  );
  return Math.max(14, Math.floor(side / BOARD_SIZE));
}

function showToast(text, team) {
  clearTimeout(toastTimer);
  toastEl.hidden = false;
  toastEl.className = team ? `show ${team}` : "show";
  toastEl.textContent = text;
  void toastEl.offsetWidth;
  toastEl.classList.add("show");
  toastTimer = setTimeout(() => {
    toastEl.classList.remove("show");
    setTimeout(() => {
      toastEl.hidden = true;
    }, 220);
  }, 1600);
}

function destroyNet() {
  try {
    net.session?.destroy?.();
  } catch {
    /* ignore */
  }
  net.role = null;
  net.myTeam = null;
  net.code = null;
  net.session = null;
  net.guestJoined = false;
}

function publishState(fx = null) {
  if (net.role !== "host" || !net.session) return;
  state.fx = fx;
  state.net = {
    room: net.code,
    hostTeam: "red",
    guestTeam: "yellow",
    guestJoined: net.guestJoined,
  };
  net.session.sendState(serializeState(state));
  state.fx = null;
}

function emptyLobbyState(message) {
  return {
    seed: 0,
    layoutMeta: null,
    slots: [],
    pieces: new Map(),
    phase: "lobby",
    first: "red",
    second: "yellow",
    turn: "red",
    setup: { step: 0, placed: {} },
    lastMovedNeutralId: null,
    escapes: { red: 0, yellow: 0 },
    escapedIds: { red: [], yellow: [] },
    timeLeft: { red: 60000, yellow: 60000 },
    timeBank: 60000,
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
    message: message || "联机大厅",
    fx: null,
    net: { room: net.code, guestJoined: net.guestJoined },
  };
}

function renderBoard() {
  if (!state) return;
  const size = cellSize();
  boardEl.style.width = `${size * BOARD_SIZE}px`;
  boardEl.style.height = `${size * BOARD_SIZE}px`;
  boardEl.style.setProperty("--cell", `${size}px`);
  boardEl.innerHTML = "";

  if (state.phase === "lobby" || state.phase === "menu" || !state.slots?.length) {
    return;
  }

  const grid = document.createElement("div");
  grid.className = "grid";
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const cell = document.createElement("div");
      cell.className = "cell";
      if (
        r >= CENTER.r0 &&
        r <= CENTER.r1 &&
        c >= CENTER.c0 &&
        c <= CENTER.c1
      ) {
        cell.classList.add("center");
      }
      grid.appendChild(cell);
    }
  }
  boardEl.appendChild(grid);

  const frame = document.createElement("div");
  frame.className = "center-frame";
  frame.style.left = `${CENTER.c0 * size}px`;
  frame.style.top = `${CENTER.r0 * size}px`;
  frame.style.width = `${(CENTER.c1 - CENTER.c0 + 1) * size}px`;
  frame.style.height = `${(CENTER.r1 - CENTER.r0 + 1) * size}px`;
  boardEl.appendChild(frame);

  const allowSetup = state.phase === "setup" && canActNow() && !animating;
  if (allowSetup) {
    const owner = setupOwner(state);
    for (const slot of emptySlots(state)) {
      const mark = document.createElement("button");
      mark.type = "button";
      mark.className = `slot-btn ${owner}`;
      mark.style.left = `${slot.c * size}px`;
      mark.style.top = `${slot.r * size}px`;
      const w = slot.orient === "H" ? 2 : 1;
      const h = slot.orient === "V" ? 2 : 1;
      mark.style.width = `${w * size}px`;
      mark.style.height = `${h * size}px`;
      mark.title = `放置${TEAMS[owner].name}车辆`;
      mark.textContent = "＋";
      mark.addEventListener("click", () => onPlaceSlot(slot.id));
      boardEl.appendChild(mark);
    }
  }

  const moves =
    state.selectedId && state.phase === "play" && !animating && canActNow()
      ? legalMovesFor(state, state.selectedId)
      : [];

  for (const p of state.pieces.values()) {
    if (p.escaped) continue;
    const isBarrier = p.kind === "barrier";
    const el = document.createElement(isBarrier ? "div" : "button");
    if (!isBarrier) el.type = "button";
    el.className = `piece ${p.kind}`;
    el.dataset.id = p.id;
    if (p.team) el.classList.add(p.team);
    if (p.id === state.selectedId) el.classList.add("selected");
    if (
      state.phase === "play" &&
      !animating &&
      canActNow() &&
      canControl(state, p)
    ) {
      el.classList.add("can-move");
    }
    if (p.id === state.lastMovedNeutralId) el.classList.add("locked");

    const w = p.orient === "H" ? p.len : 1;
    const h = p.orient === "V" ? p.len : 1;
    el.style.left = `${p.c * size + 2}px`;
    el.style.top = `${p.r * size + 2}px`;
    el.style.width = `${w * size - 4}px`;
    el.style.height = `${h * size - 4}px`;

    if (!isBarrier) {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        onPieceClick(p.id);
      });
    }
    boardEl.appendChild(el);
  }

  for (const m of moves) {
    const ghost = document.createElement("button");
    ghost.type = "button";
    ghost.className = "dest";
    const piece = state.pieces.get(state.selectedId);
    const w = piece.orient === "H" ? piece.len : 1;
    const h = piece.orient === "V" ? piece.len : 1;
    ghost.style.left = `${m.c * size + 2}px`;
    ghost.style.top = `${m.r * size + 2}px`;
    ghost.style.width = `${w * size - 4}px`;
    ghost.style.height = `${h * size - 4}px`;
    ghost.addEventListener("click", (e) => {
      e.stopPropagation();
      doMove(state.selectedId, m.r, m.c);
    });
    boardEl.appendChild(ghost);
  }
}

function onPlaceSlot(slotId) {
  if (animating || !canActNow()) return;
  if (net.role === "guest") {
    Audio.play("place");
    net.session.sendCommand({ type: "place", slotId });
    return;
  }
  const res = placeSetupCar(state, slotId);
  if (res.ok) {
    Audio.play("place");
    syncUI();
    publishState();
  } else Audio.play("illegal");
}

function onPieceClick(id) {
  if (!state || state.phase !== "play" || animating || !canActNow()) return;
  const piece = state.pieces.get(id);
  if (!canControl(state, piece)) {
    Audio.play("illegal");
    return;
  }
  const moves = legalMovesFor(state, id);
  if (!moves.length) {
    Audio.play("bump");
    state.message = "这辆车当前无法滑动";
    syncChrome();
    return;
  }
  if (state.selectedId === id) {
    state.selectedId = null;
    Audio.play("click");
  } else {
    state.selectedId = id;
    Audio.play("select");
  }
  syncUI();
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function animateSlide(pieceId, fromR, fromC, toR, toC) {
  const size = cellSize();
  const el = boardEl.querySelector(`.piece[data-id="${CSS.escape(pieceId)}"]`);
  if (!el) return;

  boardEl.querySelectorAll(".dest").forEach((n) => n.remove());
  el.classList.remove("selected");
  el.classList.add("sliding");

  const dist = Math.abs(toR - fromR) + Math.abs(toC - fromC);
  const dur = Math.min(780, Math.max(160, 70 + dist * 52));
  el.style.transitionDuration = `${dur}ms`;

  await waitMs(16);
  el.style.left = `${toC * size + 2}px`;
  el.style.top = `${toR * size + 2}px`;
  await waitMs(dur + 20);
  el.classList.remove("sliding");
}

async function finishMoveEffects(piece, res) {
  if (res.escaped && piece?.team) {
    const team = piece.team;
    const n = state.escapes[team];
    Audio.play("escape");
    showToast(`${TEAMS[team].name} 逃脱成功！（${n}/${WIN_ESCAPES}）`, team);
    syncUI();
    if (res.win) {
      await waitMs(700);
      Audio.play("win");
      syncUI();
      return;
    }
    await waitMs(450);
  }
  Audio.play("turn");
  syncUI();
}

async function doMove(id, r, c) {
  if (!state || animating || state.phase !== "play" || !canActNow()) return;
  const piece = state.pieces.get(id);
  if (!piece) return;

  const moves = legalMovesFor(state, id);
  if (!moves.find((m) => m.r === r && m.c === c)) {
    Audio.play("illegal");
    return;
  }

  const fromR = piece.r;
  const fromC = piece.c;

  if (net.role === "guest") {
    animating = true;
    state.selectedId = null;
    renderBoard();
    syncChrome();
    Audio.play("slide");
    await animateSlide(id, fromR, fromC, r, c);
    // 乐观更新本地坐标，避免等包时闪回
    piece.r = r;
    piece.c = c;
    animating = false;
    suppressFxPieceId = id;
    net.session.sendCommand({
      type: "move",
      pieceId: id,
      r,
      c,
      fromR,
      fromC,
    });
    syncUI();
    return;
  }

  // host / local
  animating = true;
  state.selectedId = null;
  renderBoard();
  syncChrome();
  Audio.play("slide");
  await animateSlide(id, fromR, fromC, r, c);

  const res = applyMove(state, id, r, c);
  animating = false;
  if (!res.ok) {
    Audio.play("illegal");
    syncUI();
    return;
  }

  publishState({
    kind: "slide",
    pieceId: id,
    fromR,
    fromC,
    toR: r,
    toC: c,
    escaped: !!res.escaped,
    team: piece.team,
  });
  await finishMoveEffects(piece, res);
}

async function handleHostCommand(cmd) {
  if (net.role !== "host" || !state) return;
  if (cmd.type === "place") {
    if (setupActor(state) !== "yellow") return; // guest is yellow
    const res = placeSetupCar(state, cmd.slotId);
    if (res.ok) {
      Audio.play("place");
      syncUI();
      publishState();
    }
    return;
  }
  if (cmd.type === "move") {
    if (state.phase !== "play" || state.turn !== "yellow") return;
    const piece = state.pieces.get(cmd.pieceId);
    if (!piece) return;
    const fromR = piece.r;
    const fromC = piece.c;
    const moves = legalMovesFor(state, cmd.pieceId);
    if (!moves.find((m) => m.r === cmd.r && m.c === cmd.c)) return;

    animating = true;
    state.selectedId = null;
    renderBoard();
    Audio.play("slide");
    await animateSlide(cmd.pieceId, fromR, fromC, cmd.r, cmd.c);
    const res = applyMove(state, cmd.pieceId, cmd.r, cmd.c);
    animating = false;
    if (!res.ok) {
      syncUI();
      publishState();
      return;
    }
    publishState({
      kind: "slide",
      pieceId: cmd.pieceId,
      fromR,
      fromC,
      toR: cmd.r,
      toC: cmd.c,
      escaped: !!res.escaped,
      team: piece.team,
    });
    await finishMoveEffects(piece, res);
    return;
  }
  if (cmd.type === "rematch") {
    showOnlineSeat();
  }
}

async function applyGuestState(data) {
  if (net.role !== "guest") return;

  if (data.phase === "lobby") {
    state = emptyLobbyState(data.message || "已加入，等待房主选择先手…");
    state.net = data.net;
    syncChrome();
    showGuestWaiting();
    return;
  }

  const fx = data.fx;
  const next = hydrateState(data);

  // 对方（主机）走子时播滑动；自己刚走过的跳过
  const skipFx = fx?.pieceId && fx.pieceId === suppressFxPieceId;
  if (skipFx) suppressFxPieceId = null;
  if (
    !skipFx &&
    fx?.kind === "slide" &&
    state?.phase === "play" &&
    state.pieces?.has?.(fx.pieceId)
  ) {
    const local = state.pieces.get(fx.pieceId);
    if (local && (local.r !== fx.toR || local.c !== fx.toC)) {
      animating = true;
      renderBoard();
      Audio.play("slide");
      await animateSlide(fx.pieceId, fx.fromR, fx.fromC, fx.toR, fx.toC);
      animating = false;
    }
  }

  const prevEsc = state?.escapes ? { ...state.escapes } : { red: 0, yellow: 0 };
  state = next;
  overlayEl.hidden = true;
  overlayEl.dataset.mode = "";
  overlayEl.innerHTML = "";

  if (fx?.escaped && fx.team) {
    const n = state.escapes[fx.team];
    if (n > (prevEsc[fx.team] || 0)) {
      Audio.play("escape");
      showToast(`${TEAMS[fx.team].name} 逃脱成功！（${n}/${WIN_ESCAPES}）`, fx.team);
    }
  }

  syncUI();
}

function describeStatus() {
  if (!state || state.phase === "menu") {
    return {
      who: "—",
      whoTeam: "",
      action: "选择本地或联机开始",
      tasks: { red: "", yellow: "" },
    };
  }
  if (state.phase === "lobby") {
    return {
      who: isOnline() ? (net.myTeam === "red" ? "红方" : "黄方") : "—",
      whoTeam: net.myTeam || "",
      action: state.message || "联机大厅",
      tasks: {
        red: net.myTeam === "red" ? "你是房主（红方）" : "对手",
        yellow: net.myTeam === "yellow" ? "你是客机（黄方）" : "对手",
      },
    };
  }
  if (state.phase === "result") {
    const w = state.stats.winner;
    return {
      who: w ? TEAMS[w].name : "平局",
      whoTeam: w || "",
      action: w ? "获胜" : "双方逃脱数相同",
      tasks: { red: "", yellow: "" },
    };
  }

  if (state.phase === "setup") {
    const actor = setupActor(state);
    const owner = setupOwner(state);
    const n = Object.values(state.setup.placed).filter(
      (t) => t === state.first
    ).length;
    const tasks = { red: "等待中", yellow: "等待中" };
    let action;
    if (state.setup.step === 0) {
      action = `为${TEAMS[owner].name}指定落点（${n}/3）— 点中心「＋」`;
      tasks[actor] = `给${TEAMS[owner].name}选 ${3 - n} 个落点`;
      tasks[owner] = "等待后手指定你的落点";
    } else {
      action = "为自己选择最后 1 个落点 — 点中心「＋」";
      tasks[actor] = "选自己最后 1 个落点";
      tasks[state.second] = "等待先手选完，其余归你";
    }
    if (isOnline()) {
      if (canActNow()) action = `轮到你：${action}`;
      else action = `等待${TEAMS[actor].name}：${action}`;
    }
    return { who: TEAMS[actor].name, whoTeam: actor, action, tasks };
  }

  const turn = state.turn;
  const other = turn === "red" ? "yellow" : "red";
  let action = "移动己方车或中立车（对方刚动过的中立车除外）";
  if (isOnline()) {
    action = canActNow() ? `轮到你：${action}` : `等待${TEAMS[turn].name}行动`;
  }
  return {
    who: TEAMS[turn].name,
    whoTeam: turn,
    action,
    tasks: {
      [turn]: isOnline() && net.myTeam === turn ? "轮到你下棋" : "当前行动方",
      [other]: isOnline() && net.myTeam === other ? "等待对方" : "等待中",
    },
  };
}

function syncChrome() {
  if (!state) return;
  const status = describeStatus();
  hintEl.textContent = state.message || `${status.who}：${status.action}`;
  if (isOnline() && net.code) {
    seedEl.textContent = `房间 ${net.code} · 你是${TEAMS[net.myTeam].name}`;
  } else {
    seedEl.textContent = state.seed ? `种子 ${state.seed}` : "";
  }

  const bar = $("#statusBar");
  bar.classList.remove("red", "yellow");
  if (status.whoTeam) bar.classList.add(status.whoTeam);
  $("#statusWho").textContent = status.who;
  $("#statusAction").textContent = status.action;

  const actor = state.phase === "setup" ? setupActor(state) : null;

  for (const team of ["red", "yellow"]) {
    const panel = $(`#panel-${team}`);
    const isActive =
      (state.phase === "play" && state.turn === team) ||
      (state.phase === "setup" && actor === team);
    panel.classList.toggle("active", isActive);
    panel.classList.toggle(
      "first",
      state.phase !== "menu" &&
        state.phase !== "lobby" &&
        state.first === team
    );
    panel.classList.toggle("me", isOnline() && net.myTeam === team);
    const badge = panel.querySelector(".turn-badge");
    if (badge) {
      if (isOnline() && net.myTeam === team && canActNow()) {
        badge.hidden = false;
        badge.textContent = "请操作";
      } else if (isActive && !isOnline()) {
        badge.hidden = false;
        badge.textContent = "请操作";
      } else {
        badge.hidden = true;
      }
    }
    $(`#task-${team}`).textContent = status.tasks[team] || "";
    $(`#escapes-${team}`).textContent = `${state.escapes?.[team] || 0} / ${WIN_ESCAPES}`;
    $(`#time-${team}`).textContent = fmtTime(state.timeLeft?.[team] || 0);
  }

  $("#metaFill").textContent = state.layoutMeta
    ? `密度 ${(state.layoutMeta.fill * 100).toFixed(0)}% · 中立 ${state.layoutMeta.neutrals} · 障碍 ${state.layoutMeta.barriers}`
    : isOnline()
      ? "联机中"
      : "";
}

function syncUI() {
  renderBoard();
  syncChrome();
  if (state.phase === "result" && overlayEl.dataset.mode !== "result") {
    showResult();
  }
}

function showMenu() {
  destroyNet();
  animating = false;
  state = createMatch();
  state.phase = "menu";
  overlayEl.hidden = false;
  overlayEl.dataset.mode = "menu";
  overlayEl.innerHTML = `
    <div class="card">
      <h1>地狱上班路</h1>
      <p class="sub">1v1 · 先逃出 3 辆车获胜</p>
      <ul class="rules">
        <li>车只能沿长轴滑动，撞到障碍或其他车才停</li>
        <li>可动己方车，或对方<strong>刚动过</strong>之外的中立车</li>
        <li>碰到棋盘边缘即逃脱；每人累计 1 分钟</li>
        <li>联机：房主红方，好友输入房间码加入（黄方）</li>
      </ul>
      <div class="row">
        <button class="primary" id="btnLocal">本地热座</button>
        <button class="primary" id="btnCreate">创建房间</button>
        <button id="btnJoin">加入房间</button>
      </div>
      <div class="row">
        <button id="btnMute">${Audio.isMuted() ? "开启声音" : "静音"}</button>
      </div>
    </div>`;
  $("#btnLocal").onclick = () => {
    Audio.unlock();
    Audio.play("click");
    showSeat();
  };
  $("#btnCreate").onclick = () => {
    Audio.unlock();
    Audio.play("click");
    startHostRoom();
  };
  $("#btnJoin").onclick = () => {
    Audio.unlock();
    Audio.play("click");
    showJoin();
  };
  $("#btnMute").onclick = () => {
    Audio.setMuted(!Audio.isMuted());
    Audio.play("click");
    showMenu();
  };
  syncChrome();
  renderBoard();
}

function showSeat() {
  animating = false;
  state = createMatch();
  overlayEl.hidden = false;
  overlayEl.dataset.mode = "seat";
  overlayEl.innerHTML = `
    <div class="card">
      <h2>选择先手</h2>
      <p class="sub">
        <strong>后手</strong>为<strong>先手</strong>指定 3 个落点，再由先手选自己最后 1 个；剩余 4 个自动归后手。
      </p>
      <div class="row">
        <button class="primary red" id="btnRedFirst">红方先手</button>
        <button class="primary yellow" id="btnYellowFirst">黄方先手</button>
      </div>
      <button class="ghost" id="btnBack">返回</button>
      <p class="meta">布局种子 ${state.seed} · 密度 ${(state.layoutMeta.fill * 100).toFixed(0)}%</p>
    </div>`;
  const enterSetup = (redFirst) => {
    Audio.play("click");
    startSeat(state, redFirst);
    overlayEl.hidden = true;
    overlayEl.dataset.mode = "";
    overlayEl.innerHTML = "";
    syncUI();
  };
  $("#btnRedFirst").onclick = () => enterSetup(true);
  $("#btnYellowFirst").onclick = () => enterSetup(false);
  $("#btnBack").onclick = () => {
    Audio.play("click");
    showMenu();
  };
  syncChrome();
  renderBoard();
}

function showOnlineSeat() {
  animating = false;
  state = createMatch();
  state.net = {
    room: net.code,
    hostTeam: "red",
    guestTeam: "yellow",
    guestJoined: true,
  };
  overlayEl.hidden = false;
  overlayEl.dataset.mode = "seat";
  overlayEl.innerHTML = `
    <div class="card">
      <h2>选择先手</h2>
      <p class="sub">你是房主（红方），好友是黄方。选定后开始布置。</p>
      <div class="row">
        <button class="primary red" id="btnRedFirst">红方先手</button>
        <button class="primary yellow" id="btnYellowFirst">黄方先手</button>
      </div>
      <p class="meta">房间 ${net.code} · 种子 ${state.seed}</p>
    </div>`;
  const enterSetup = (redFirst) => {
    Audio.play("click");
    startSeat(state, redFirst);
    overlayEl.hidden = true;
    overlayEl.dataset.mode = "";
    overlayEl.innerHTML = "";
    syncUI();
    publishState();
  };
  $("#btnRedFirst").onclick = () => enterSetup(true);
  $("#btnYellowFirst").onclick = () => enterSetup(false);
  syncChrome();
  renderBoard();
}

async function startHostRoom() {
  overlayEl.hidden = false;
  overlayEl.dataset.mode = "lobby";
  overlayEl.innerHTML = `
    <div class="card">
      <h2>创建房间</h2>
      <p class="sub" id="lobbyStatus">正在连接联机服务…</p>
      <p class="room-code" id="lobbyCode">······</p>
      <div class="row">
        <button class="primary" id="btnCopy" disabled>复制房间码</button>
        <button id="btnCancelLobby">取消</button>
      </div>
    </div>`;

  $("#btnCancelLobby").onclick = () => {
    Audio.play("click");
    destroyNet();
    showMenu();
  };

  try {
    const session = await createRoom({
      onStatus: (t) => {
        const el = $("#lobbyStatus");
        if (el) el.textContent = t;
      },
      onPeerJoined: () => {
        if (net.guestJoined) return;
        net.guestJoined = true;
        Audio.play("turn");
        showToast("好友已加入", "yellow");
        showOnlineSeat();
      },
      onCommand: (cmd) => {
        handleHostCommand(cmd);
      },
      onError: (e) => {
        showToast(e.message || "联机错误");
      },
    });
    net.role = "host";
    net.myTeam = "red";
    net.code = session.code;
    net.session = session;
    net.guestJoined = false;
    state = emptyLobbyState("等待好友加入…");
    const codeEl = $("#lobbyCode");
    const statusEl = $("#lobbyStatus");
    const copyBtn = $("#btnCopy");
    if (codeEl) codeEl.textContent = session.code;
    if (statusEl) statusEl.textContent = "把房间码发给好友，等待加入…";
    if (copyBtn) {
      copyBtn.disabled = false;
      copyBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(session.code);
          showToast("房间码已复制");
        } catch {
          showToast(session.code);
        }
        Audio.play("click");
      };
    }
    syncChrome();
  } catch (e) {
    overlayEl.innerHTML = `
      <div class="card">
        <h2>创建失败</h2>
        <p class="sub">${e.message || e}</p>
        <button class="primary" id="btnBack">返回</button>
      </div>`;
    $("#btnBack").onclick = () => showMenu();
  }
}

function showJoin() {
  overlayEl.hidden = false;
  overlayEl.dataset.mode = "join";
  overlayEl.innerHTML = `
    <div class="card">
      <h2>加入房间</h2>
      <p class="sub">输入好友的 6 位房间码（你将执黄方）</p>
      <input id="joinCode" class="room-input" maxlength="6" placeholder="例如 A3K9MP" autocomplete="off" />
      <div class="row">
        <button class="primary" id="btnDoJoin">加入</button>
        <button id="btnBack">返回</button>
      </div>
      <p class="meta" id="joinStatus"></p>
    </div>`;
  $("#btnBack").onclick = () => {
    Audio.play("click");
    showMenu();
  };
  $("#btnDoJoin").onclick = () => doJoin($("#joinCode").value);
  $("#joinCode").addEventListener("keydown", (e) => {
    if (e.key === "Enter") doJoin($("#joinCode").value);
  });
}

async function doJoin(code) {
  const status = $("#joinStatus");
  if (status) status.textContent = "连接中…";
  try {
    const session = await joinRoom(code, {
      onStatus: (t) => {
        if (status) status.textContent = t;
      },
      onState: (data) => applyGuestState(data),
      onError: (e) => {
        showToast(e.message || "加入失败");
        destroyNet();
        showMenu();
      },
    });
    net.role = "guest";
    net.myTeam = "yellow";
    net.code = session.code;
    net.session = session;
    net.guestJoined = true;
    state = emptyLobbyState("已加入，等待房主选择先手…");
    showGuestWaiting();
    syncChrome();
  } catch (e) {
    if (status) status.textContent = e.message || String(e);
  }
}

function showGuestWaiting() {
  overlayEl.hidden = false;
  overlayEl.dataset.mode = "lobby";
  overlayEl.innerHTML = `
    <div class="card">
      <h2>已加入房间</h2>
      <p class="room-code">${net.code || ""}</p>
      <p class="sub">你是黄方。等待房主选择先手并开始布置…</p>
      <button id="btnLeave">离开房间</button>
    </div>`;
  $("#btnLeave").onclick = () => {
    Audio.play("click");
    destroyNet();
    showMenu();
  };
}

function showResult() {
  const w = state.stats.winner;
  const title = w ? `${TEAMS[w].name} 获胜` : "平局";
  if (!w) Audio.play("draw");

  const reasonMap = {
    escape: "率先逃出 3 辆车",
    "time-score": "双方时间耗尽，按逃脱数判定",
    draw: "逃脱数相同",
  };

  overlayEl.hidden = false;
  overlayEl.dataset.mode = "result";
  overlayEl.innerHTML = `
    <div class="card">
      <h2 class="${w || "draw"}">${title}</h2>
      <p class="sub">${reasonMap[state.stats.reason] || state.stats.reason || ""}</p>
      <table class="stats">
        <thead><tr><th></th><th>红方</th><th>黄方</th></tr></thead>
        <tbody>
          <tr><td>逃脱</td><td>${state.escapes.red}</td><td>${state.escapes.yellow}</td></tr>
          <tr><td>总手数</td><td>${state.stats.moves.red}</td><td>${state.stats.moves.yellow}</td></tr>
          <tr><td>动己方</td><td>${state.stats.ownMoved.red}</td><td>${state.stats.ownMoved.yellow}</td></tr>
          <tr><td>动中立</td><td>${state.stats.neutralsMoved.red}</td><td>${state.stats.neutralsMoved.yellow}</td></tr>
          <tr><td>剩余时间</td><td>${fmtTime(state.timeLeft.red)}</td><td>${fmtTime(state.timeLeft.yellow)}</td></tr>
        </tbody>
      </table>
      <p class="meta">对局 ${fmtTime(state.stats.durationMs)}${isOnline() ? ` · 房间 ${net.code}` : ` · 种子 ${state.seed}`}</p>
      <div class="row">
        <button class="primary" id="btnAgain">再来一局</button>
        <button id="btnHome">回首页</button>
      </div>
    </div>`;
  $("#btnAgain").onclick = () => {
    Audio.play("click");
    if (net.role === "host") {
      showOnlineSeat();
    } else if (net.role === "guest") {
      net.session.sendCommand({ type: "rematch" });
      showGuestWaiting();
      const sub = $("#lobbyStatus") || overlayEl.querySelector(".sub");
      if (sub) sub.textContent = "已请求再来一局，等待房主开始…";
    } else {
      showSeat();
    }
  };
  $("#btnHome").onclick = () => {
    Audio.play("click");
    showMenu();
  };
  if (net.role === "host") publishState();
}

function frame(ts) {
  if (!lastTs) lastTs = ts;
  const dt = Math.min(100, ts - lastTs);
  lastTs = ts;
  // 仅主机 / 本地走表并同步
  if (
    state &&
    state.phase === "play" &&
    !animating &&
    net.role !== "guest"
  ) {
    const before = state.phase;
    tickClock(state, dt);
    syncChrome();
    if (net.role === "host" && ts - lastSyncAt > 800) {
      lastSyncAt = ts;
      publishState();
    }
    if (state.phase === "result" && before !== "result") {
      syncUI();
      if (net.role === "host") publishState();
    }
  } else if (state && state.phase === "play") {
    syncChrome();
  }
  requestAnimationFrame(frame);
}

function bindChrome() {
  $("#btnNew").onclick = () => {
    if (animating) return;
    Audio.play("click");
    showMenu();
  };
  boardEl.addEventListener("click", () => {
    if (animating || !canActNow()) return;
    if (state?.selectedId) {
      state.selectedId = null;
      Audio.play("click");
      syncUI();
    }
  });
  window.addEventListener("resize", () => {
    if (!animating) renderBoard();
  });
  document.addEventListener("pointerdown", () => Audio.unlock(), {
    once: true,
  });
}

function main() {
  state = createMatch();
  state.phase = "menu";
  bindChrome();
  showMenu();
  requestAnimationFrame(frame);
}

main();
