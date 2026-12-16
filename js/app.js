import * as Audio from "./audio.js";
import {
  BOARD_SIZE,
  CENTER,
  DEFAULT_SETTINGS,
  TEAMS,
  TURN_TIME_OPTIONS_MS,
  WIN_ESCAPES,
  WIN_ESCAPES_OPTIONS,
  applyMove,
  canControl,
  createMatch,
  legalMovesFor,
  normalizeSettings,
  placeSetupCar,
  setupActor,
  setupOwner,
  startSeat,
  tickClock,
} from "./engine.js";
import { createRoom, joinRoom } from "./net.js";
import {
  displayName,
  formatDuration,
  formatRecordTime,
  loadProfile,
  outcomeLabel,
  recordFinishedGame,
  setPlayerName,
  statsText,
} from "./profile.js";
import { hydrateState, serializeState } from "./serialize.js";

const $ = (sel) => document.querySelector(sel);
const boardEl = $("#board");
const overlayEl = $("#overlay");
const hintEl = $("#hint");
const seedEl = $("#seedLabel");
const toastEl = $("#toast");
const chatPanelEl = $("#chatPanel");
const chatLogEl = $("#chatLog");
const chatInputEl = $("#chatInput");

let state = null;
let lastTs = 0;
let animating = false;
let toastTimer = 0;
let lastSyncAt = 0;
/** 客机自己刚走完的子，收包时不再播一遍动画 */
let suppressFxPieceId = null;
/** 本局是否已记入战绩（完整结束才记） */
let statsRecorded = false;
/** 本地热座临时双方昵称 */
let localNames = { red: "红方", yellow: "黄方" };
let lastGuestHb = 0;
let lastHostStateAt = 0;
let hbTimer = 0;
/** 联机状态文案：连接中 / 等待好友 / 联机中 / 对方没动静… */
let linkHint = "";
let linkWarnShown = false;
/** 从 ?room= 带进来的房间码 */
let pendingRoom = null;
/** @type {{ id: string, name: string, team: string, text: string, mine: boolean }[]} */
let chatMessages = [];
let chatSeq = 0;
const localChatIds = new Set();

/** @type {{ role: 'host'|'guest'|null, myTeam: 'red'|'yellow'|null, code: string|null, session: any, guestJoined: boolean, myName: string, oppName: string }} */
const net = {
  role: null,
  myTeam: null,
  code: null,
  session: null,
  guestJoined: false,
  myName: "",
  oppName: "",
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

const SETTINGS_KEY = "hellroad-match-settings";

/** 房主/本地当前选用的对局设置（开局写入 createMatch） */
let matchSettings = loadSavedSettings();

function loadSavedSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
    return normalizeSettings(raw || DEFAULT_SETTINGS);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(settings) {
  matchSettings = normalizeSettings(settings);
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(matchSettings));
  } catch {
    /* ignore */
  }
  return matchSettings;
}

function settingsSummary(settings) {
  const s = normalizeSettings(settings || matchSettings);
  const sec = Math.round(s.turnTimeMs / 1000);
  return `单回合 ${sec} 秒 · 逃出 ${s.winEscapes} 辆获胜`;
}

function settingsFormHtml(settings, { disabled = false } = {}) {
  const s = normalizeSettings(settings || matchSettings);
  const dis = disabled ? "disabled" : "";
  const turnOpts = TURN_TIME_OPTIONS_MS.map((ms) => {
    const sec = Math.round(ms / 1000);
    const sel = ms === s.turnTimeMs ? "selected" : "";
    return `<option value="${ms}" ${sel}>${sec} 秒</option>`;
  }).join("");
  const winOpts = WIN_ESCAPES_OPTIONS.map((n) => {
    const sel = n === s.winEscapes ? "selected" : "";
    return `<option value="${n}" ${sel}>${n} 辆</option>`;
  }).join("");
  return `
    <section class="settings-block">
      <h3>对局设置</h3>
      <p class="settings-hint">超时指<strong>本回合</strong>用尽即判负，不是全场累计。</p>
      <label class="name-label">单回合限时
        <select id="setTurnTime" class="room-select" ${dis}>${turnOpts}</select>
      </label>
      <label class="name-label">获胜逃脱数
        <select id="setWinEscapes" class="room-select" ${dis}>${winOpts}</select>
      </label>
    </section>`;
}

function readSettingsFromDom() {
  const turnEl = $("#setTurnTime");
  const winEl = $("#setWinEscapes");
  return normalizeSettings({
    turnTimeMs: turnEl ? Number(turnEl.value) : matchSettings.turnTimeMs,
    winEscapes: winEl ? Number(winEl.value) : matchSettings.winEscapes,
  });
}

function bindSettingsForm({ onChange } = {}) {
  const turnEl = $("#setTurnTime");
  const winEl = $("#setWinEscapes");
  const sync = () => {
    const next = saveSettings(readSettingsFromDom());
    onChange?.(next);
  };
  turnEl?.addEventListener("change", sync);
  winEl?.addEventListener("change", sync);
}

function winNeed(stateObj = state) {
  return stateObj?.winEscapes || matchSettings.winEscapes || WIN_ESCAPES;
}

function isCompactUi() {
  return window.matchMedia("(max-width: 820px)").matches;
}

function cellSize() {
  const wrap = $("#boardWrap");
  const compact = isCompactUi();
  const pad = compact ? 2 : 6;
  const ww = Math.max(0, (wrap?.clientWidth || 0) - pad * 2);
  const wh = Math.max(0, (wrap?.clientHeight || 0) - pad * 2);
  // 手机：完全吃满 boardWrap 剩余空间，不再被 0.62 视口系数压小
  if (compact && ww > 40 && wh > 40) {
    return Math.max(11, Math.floor(Math.min(ww, wh) / BOARD_SIZE));
  }
  const vw = Math.max(280, window.innerWidth - 20);
  const vh = Math.max(
    280,
    window.visualViewport?.height || window.innerHeight
  );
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

function clearHb() {
  if (hbTimer) {
    clearInterval(hbTimer);
    hbTimer = 0;
  }
}

function destroyNet(opts = {}) {
  clearHb();
  try {
    net.session?.destroy?.(opts);
  } catch {
    /* ignore */
  }
  net.role = null;
  net.myTeam = null;
  net.code = null;
  net.session = null;
  net.guestJoined = false;
  net.myName = "";
  net.oppName = "";
  lastGuestHb = 0;
  lastHostStateAt = 0;
  linkHint = "";
  linkWarnShown = false;
  clearChat();
  setChatVisible(false);
}

function setLinkHint(text) {
  linkHint = text || "";
  const el = $("#metaFill");
  if (!el) return;
  if (linkHint) el.textContent = linkHint;
}

function roomShareUrl(code) {
  const u = new URL(location.href);
  u.search = "";
  u.hash = "";
  u.searchParams.set("room", String(code || "").toUpperCase());
  return u.toString();
}

function takePendingRoomFromUrl() {
  try {
    const u = new URL(location.href);
    const room = String(u.searchParams.get("room") || "")
      .trim()
      .toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(room)) return null;
    u.searchParams.delete("room");
    const next = `${u.pathname}${u.search}${u.hash}`;
    history.replaceState({}, "", next || u.pathname);
    return room;
  } catch {
    return null;
  }
}

async function copyText(text, okToast) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okToast || "已复制");
    return true;
  } catch {
    showToast(text);
    return false;
  }
}

function clearChat() {
  chatMessages = [];
  localChatIds.clear();
  if (chatLogEl) chatLogEl.innerHTML = "";
  if (chatInputEl) chatInputEl.value = "";
}

function clearChatBadges() {
  for (const id of ["chatBadge", "chatFabBadge"]) {
    const badge = $(`#${id}`);
    if (!badge) continue;
    badge.hidden = true;
    badge.textContent = "0";
  }
}

function setChatVisible(on) {
  if (!chatPanelEl) return;
  chatPanelEl.hidden = !on;
  const fab = $("#btnChatFab");
  if (fab) fab.hidden = !on;
  if (!on) {
    chatPanelEl.classList.remove("open");
    const scrim = $("#chatScrim");
    if (scrim) scrim.hidden = true;
    clearChatBadges();
    const toggle = $("#btnChatToggle");
    if (toggle) toggle.setAttribute("aria-expanded", "false");
  }
}

function setChatOpen(open) {
  if (!chatPanelEl || chatPanelEl.hidden) return;
  chatPanelEl.classList.toggle("open", !!open);
  const scrim = $("#chatScrim");
  if (scrim) scrim.hidden = !(open && isCompactUi());
  const toggle = $("#btnChatToggle");
  if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
  const caret = chatPanelEl.querySelector(".chat-caret");
  if (caret) caret.textContent = open ? "▾" : "▴";
  if (open) {
    clearChatBadges();
    renderChatLog();
    chatInputEl?.focus?.();
  }
}

function bumpChatBadge() {
  if (!chatPanelEl || chatPanelEl.hidden) return;
  if (chatPanelEl.classList.contains("open")) return;
  for (const id of ["chatBadge", "chatFabBadge"]) {
    const badge = $(`#${id}`);
    if (!badge) continue;
    const n = (Number(badge.textContent) || 0) + 1;
    badge.textContent = String(Math.min(99, n));
    badge.hidden = false;
  }
}

function renderChatLog() {
  if (!chatLogEl) return;
  chatLogEl.innerHTML = "";
  for (const m of chatMessages.slice(-40)) {
    const row = document.createElement("div");
    row.className = `chat-line ${m.team || ""} ${m.mine ? "mine" : ""}`;
    const who = document.createElement("span");
    who.className = "chat-who";
    who.textContent = m.mine ? "我" : m.name || "对方";
    const body = document.createElement("span");
    body.className = "chat-text";
    body.textContent = m.text;
    row.append(who, body);
    chatLogEl.appendChild(row);
  }
  chatLogEl.scrollTop = chatLogEl.scrollHeight;
}

function pushChatMessage(msg, mine) {
  const text = String(msg.text || "")
    .replace(/[\u0000-\u001f]/g, "")
    .trim()
    .slice(0, 40);
  if (!text) return;
  chatMessages.push({
    id: `${Date.now()}-${++chatSeq}`,
    name: String(msg.name || "").slice(0, 12),
    team: msg.team === "yellow" ? "yellow" : "red",
    text,
    mine: !!mine,
  });
  if (chatMessages.length > 50) chatMessages = chatMessages.slice(-50);
  renderChatLog();
}

function onNetChat(msg) {
  if (!msg || msg.type !== "chat") return;
  if (msg.id && localChatIds.has(msg.id)) return;
  pushChatMessage(msg, false);
  bumpChatBadge();
  const preview = String(msg.text || "").slice(0, 16);
  showToast(`${msg.name || "对方"}：${preview}`);
}

function sendChatText(raw) {
  if (!isOnline() || !net.session?.sendChat) {
    showToast("仅联机时可聊天");
    return;
  }
  const text = String(raw || "")
    .replace(/[\u0000-\u001f]/g, "")
    .trim()
    .slice(0, 40);
  if (!text) return;
  const id = `m${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  localChatIds.add(id);
  const payload = {
    type: "chat",
    id,
    text,
    name: net.myName || displayName(),
    team: net.myTeam || "red",
    at: Date.now(),
  };
  pushChatMessage(payload, true);
  net.session.sendChat(payload);
  Audio.play("click");
}

function quitToMenu({ notify = true, confirmLeave = true } = {}) {
  if (overlayEl.dataset.mode === "menu") return;
  const inMatch =
    state &&
    !["menu", "result", "abandoned"].includes(state.phase);
  if (confirmLeave && (inMatch || isOnline())) {
    const tip = isOnline()
      ? "确定退出？对方将看到「对方已退出」，本局不计入战绩。"
      : "确定退出当前对局？";
    if (!window.confirm(tip)) return;
  }
  Audio.play("click");
  destroyNet({ notify: isOnline() ? notify : false });
  showMenu();
}

function publishState(fx = null) {
  if (net.role !== "host" || !net.session) return;
  state.fx = fx;
  state.net = {
    room: net.code,
    hostTeam: "red",
    guestTeam: "yellow",
    guestJoined: net.guestJoined,
    hostName: net.myName || displayName(),
    guestName: net.oppName || "黄方",
    hb: Date.now(),
  };
  net.session.sendState(serializeState(state));
  state.fx = null;
}

function escapeAttr(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}

/** 输入框优先；空则用已保存昵称。起过一次后不用每次重填。 */
function applyNameFromInput(inputEl) {
  const typed = String(inputEl?.value || "").trim().slice(0, 12);
  const saved = String(loadProfile().name || "").trim().slice(0, 12);
  const name = typed || saved;
  if (!name) {
    showToast("请先起个昵称");
    inputEl?.focus();
    return null;
  }
  if (typed && typed !== saved) setPlayerName(typed);
  else if (!saved) setPlayerName(name);
  if (inputEl && inputEl.value.trim() !== name) inputEl.value = name;
  return name;
}

function recordOutcomeIfNeeded() {
  if (statsRecorded) return;
  if (!state || state.phase !== "result") return;
  statsRecorded = true;
  const winner = state.stats.winner;
  // 本地热座：当前昵称记在红方；联机按自己执子
  const myTeam = isOnline() ? net.myTeam : "red";
  const oppTeam = myTeam === "red" ? "yellow" : "red";
  let outcome = "draw";
  if (winner === myTeam) outcome = "win";
  else if (winner) outcome = "loss";
  const oppName = isOnline()
    ? net.oppName || (oppTeam === "yellow" ? "黄方" : "红方")
    : localNames[oppTeam] || "对手";
  recordFinishedGame(outcome, {
    mode: isOnline() ? "online" : "local",
    opp: oppName,
    durationMs: state.stats.durationMs || 0,
    escapesMe: state.escapes?.[myTeam] || 0,
    escapesOpp: state.escapes?.[oppTeam] || 0,
  });
}

function peerLeftSafe() {
  if (overlayEl.dataset.mode === "abandoned") return;
  if (!state || state.phase === "menu" || state.phase === "result") return;
  showOpponentLeft();
}

function showOpponentLeft(reasonTitle) {
  clearHb();
  animating = false;
  // 未完成对局：不记战绩、不恢复
  statsRecorded = true; // 阻止后续误记
  const leftName = net.oppName || "对方";
  const title = reasonTitle || "对方已退出";
  try {
    net.session?.destroy?.({ notify: false });
  } catch {
    /* ignore */
  }
  net.session = null;
  net.role = null;
  net.guestJoined = false;
  setChatVisible(false);
  setLinkHint("");

  overlayEl.hidden = false;
  overlayEl.dataset.mode = "abandoned";
  overlayEl.innerHTML = `
    <div class="card">
      <h2>${title}</h2>
      <p class="sub">${leftName} 离开了房间。本局未完成，不计入战绩，也不会恢复进度。</p>
      <button class="primary" id="btnHome">回首页</button>
    </div>`;
  $("#btnHome").onclick = () => {
    Audio.play("click");
    destroyNet({ notify: false });
    showMenu();
  };
  Audio.play("draw");
}

function startHeartbeat() {
  clearHb();
  lastGuestHb = Date.now();
  lastHostStateAt = Date.now();
  linkWarnShown = false;
  hbTimer = setInterval(() => {
    if (!isOnline()) return;
    if (state?.phase === "result" || state?.phase === "abandoned") return;

    const silentMs =
      net.role === "guest"
        ? Date.now() - (lastHostStateAt || Date.now())
        : net.guestJoined
          ? Date.now() - (lastGuestHb || Date.now())
          : 0;

    if (net.role === "guest" && net.session?.sendCommand) {
      net.session.sendCommand({
        type: "hb",
        at: Date.now(),
        name: net.myName,
      });
    }
    if (net.role === "host") publishState();

    // 仅对局中检测对方是否还在；文案用日常说法，不提「心跳」
    if (state?.phase === "lobby") {
      if (net.role === "host" && !net.guestJoined) {
        setLinkHint("等待好友加入");
      } else {
        setLinkHint("联机正常");
      }
      return;
    }

    if (silentMs > 12000) {
      showOpponentLeft("对方好像断开了");
      return;
    }
    if (silentMs > 7000) {
      setLinkHint("对方好像没动静…");
      if (!linkWarnShown) {
        linkWarnShown = true;
        showToast("对方好像没动静了");
      }
    } else {
      linkWarnShown = false;
      setLinkHint("联机中");
    }
  }, 2500);
}

function emptyLobbyState(message, settings = matchSettings) {
  const s = normalizeSettings(settings);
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
    timeLeft: { red: s.turnTimeMs, yellow: s.turnTimeMs },
    turnTimeMs: s.turnTimeMs,
    winEscapes: s.winEscapes,
    timeBank: s.turnTimeMs,
    settings: s,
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

  if (
    state.phase === "lobby" ||
    state.phase === "menu" ||
    state.phase === "abandoned" ||
    !state.slots?.length
  ) {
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

  // 选先手预览 / 布置阶段：未放的落点显示标记；已放的只显示彩色车（不再叠灰层）
  if (
    (state.phase === "setup" || state.phase === "seat") &&
    state.slots?.length
  ) {
    const owner = state.phase === "setup" ? setupOwner(state) : null;
    const canPlace =
      state.phase === "setup" && canActNow() && !animating;
    for (const slot of state.slots) {
      if (state.setup?.placed?.[slot.id]) continue;
      const interactive = canPlace;
      const mark = document.createElement(interactive ? "button" : "div");
      if (interactive) mark.type = "button";
      const tone = owner || "preview-slot";
      mark.className = `slot-btn ${tone}${interactive ? "" : " preview"}`;
      mark.style.left = `${slot.c * size}px`;
      mark.style.top = `${slot.r * size}px`;
      const w = slot.orient === "H" ? 2 : 1;
      const h = slot.orient === "V" ? 2 : 1;
      mark.style.width = `${w * size}px`;
      mark.style.height = `${h * size}px`;
      if (interactive) {
        mark.title = `放置${TEAMS[owner].name}车辆`;
        mark.textContent = "＋";
        mark.addEventListener("click", () => onPlaceSlot(slot.id));
      } else if (state.phase === "seat") {
        mark.title = "开局落点";
        mark.textContent = "·";
      } else {
        mark.title = "等待对方选择落点";
        mark.textContent = "·";
      }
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
    showToast(`${TEAMS[team].name} 逃脱成功！（${n}/${winNeed()}）`, team);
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
  if (cmd.type === "hb") {
    lastGuestHb = Date.now();
    linkWarnShown = false;
    if (cmd.name) net.oppName = String(cmd.name).slice(0, 12);
    return;
  }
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
    statsRecorded = false;
    showOnlineSeat();
  }
}

async function applyGuestState(data) {
  if (net.role !== "guest") return;
  lastHostStateAt = Date.now();
  linkWarnShown = false;
  if (data.phase && data.phase !== "lobby" && data.phase !== "abandoned") {
    setLinkHint("联机中");
  }
  if (data.net?.hostName) net.oppName = data.net.hostName;

  if (data.phase === "lobby") {
    const lobbySettings = normalizeSettings(
      data.settings || {
        turnTimeMs: data.turnTimeMs ?? data.timeBank,
        winEscapes: data.winEscapes,
      }
    );
    state = emptyLobbyState(
      data.message || "已加入，等待房主开始…",
      lobbySettings
    );
    state.net = data.net;
    syncChrome();
    showGuestWaiting({
      title: "已加入房间",
      detail: data.message || "等待房主开始并选择先手…",
      showBoard: false,
      settings: lobbySettings,
    });
    return;
  }

  if (data.phase === "seat") {
    state = hydrateState(data);
    state.message = data.message || "房主正在选择先手…";
    syncUI();
    showGuestWaiting({
      title: "房主正在选择先手",
      detail: "棋盘已生成，选定后开始布置落点。你可以先查看布局。",
      showBoard: true,
      settings: state.settings,
    });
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
  const prevPhase = state?.phase;
  state = next;

  // 布置阶段：若轮到自己操作则收起等待条；否则继续提示房主/对方在干什么
  if (state.phase === "setup") {
    const actor = setupActor(state);
    const myTurn = actor === net.myTeam;
    if (myTurn) {
      clearGuestBanner();
    } else {
      const hostName = net.oppName || "房主";
      showGuestWaiting({
        title: `${hostName} 正在布置`,
        detail: state.message || "对方正在选择落点，请稍候…",
        showBoard: true,
      });
    }
  } else {
    clearGuestBanner();
  }

  if (fx?.escaped && fx.team) {
    const n = state.escapes[fx.team];
    if (n > (prevEsc[fx.team] || 0)) {
      Audio.play("escape");
      showToast(`${TEAMS[fx.team].name} 逃脱成功！（${n}/${winNeed()}）`, fx.team);
    }
  }

  if (prevPhase === "seat" && state.phase === "setup") {
    showToast("开始布置落点");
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
  if (state.phase === "seat") {
    const iAmHost = net.myTeam === "red";
    return {
      who: iAmHost ? "房主" : "房主",
      whoTeam: "red",
      action: iAmHost ? "请选择先手" : "等待房主选择先手",
      tasks: {
        red: iAmHost ? "请选择先手" : "正在选择先手",
        yellow: iAmHost ? "等待中" : "请等待",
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
      else {
        const who =
          actor === "red" ? net.oppName || "房主" : net.oppName || TEAMS[actor].name;
        action = net.myTeam === actor ? action : `等待${who}布置落点`;
      }
    }
    return { who: TEAMS[actor].name, whoTeam: actor, action, tasks };
  }

  const turn = state.turn;
  const other = turn === "red" ? "yellow" : "red";
  let action = "移动己方车或中立车（对方刚动过的中立车除外）";
  if (isOnline()) {
    if (canActNow()) action = `轮到你：${action}`;
    else {
      const who =
        turn === net.myTeam
          ? TEAMS[turn].name
          : turn === "red"
            ? net.oppName || "房主"
            : net.oppName || TEAMS[turn].name;
      action = `等待${who}行动`;
    }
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
    seedEl.textContent = `房间 ${net.code} · ${net.myName || displayName()}`;
  } else {
    seedEl.textContent = state.seed ? `种子 ${state.seed}` : "";
  }

  const bar = $("#statusBar");
  bar.classList.remove("red", "yellow");
  if (status.whoTeam) bar.classList.add(status.whoTeam);
  $("#statusWho").textContent = status.who;
  $("#statusAction").textContent = status.action;

  const actor = state.phase === "setup" ? setupActor(state) : null;
  const redLabel = isOnline()
    ? net.myTeam === "red"
      ? net.myName || "红方"
      : net.oppName || "红方"
    : localNames.red;
  const yellowLabel = isOnline()
    ? net.myTeam === "yellow"
      ? net.myName || "黄方"
      : net.oppName || "黄方"
    : localNames.yellow;
  if ($("#name-red")) $("#name-red").textContent = redLabel;
  if ($("#name-yellow")) $("#name-yellow").textContent = yellowLabel;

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
    $(`#escapes-${team}`).textContent = `${state.escapes?.[team] || 0} / ${winNeed()}`;
    const turnMs = state.turnTimeMs || matchSettings.turnTimeMs;
    const left = state.timeLeft?.[team];
    const showMs =
      state.phase === "play" && state.turn === team
        ? left ?? turnMs
        : turnMs;
    const timeEl = $(`#time-${team}`);
    timeEl.textContent = fmtTime(showMs);
    timeEl.classList.toggle(
      "time-active",
      state.phase === "play" && state.turn === team
    );
    timeEl.classList.toggle(
      "time-low",
      state.phase === "play" &&
        state.turn === team &&
        (left ?? turnMs) <= 10_000
    );
  }

  if (linkHint) {
    $("#metaFill").textContent = linkHint;
  } else if (state.layoutMeta) {
    $("#metaFill").textContent = `密度 ${(state.layoutMeta.fill * 100).toFixed(0)}% · 中立 ${state.layoutMeta.neutrals} · 障碍 ${state.layoutMeta.barriers}`;
  } else if (isOnline()) {
    $("#metaFill").textContent = "联机中";
  } else {
    $("#metaFill").textContent = "";
  }
}

function syncUI() {
  renderBoard();
  syncChrome();
  if (state.phase === "result" && overlayEl.dataset.mode !== "result") {
    showResult();
  }
}

function showMenu() {
  destroyNet({ notify: false });
  animating = false;
  statsRecorded = false;
  setChatVisible(false);
  state = createMatch();
  state.phase = "menu";
  const profile = loadProfile();
  const savedName = profile.name || "";
  overlayEl.hidden = false;
  overlayEl.dataset.mode = "menu";
  overlayEl.innerHTML = `
    <div class="card">
      <h1>地狱上班路</h1>
      <p class="sub">1v1 · 先逃出 3 辆车获胜</p>
      <label class="name-label">昵称
        <input id="playerName" class="room-input" maxlength="12" placeholder="例如：小明" value="${escapeAttr(savedName)}" />
      </label>
      <p class="meta" id="statsLine">${statsText(profile)}</p>
      <ul class="rules">
        <li>车只能沿长轴滑动，撞到障碍或其他车才停</li>
        <li>可动己方车，或对方<strong>刚动过</strong>之外的中立车</li>
        <li>默认逃出 3 辆获胜；<strong>单回合</strong>超时即判负（可在房间设置改）</li>
        <li>联机：房主红方，好友输入房间码加入（黄方）</li>
        <li>仅完整结束的对局计入战绩；中途退出不统计</li>
      </ul>
      <div class="row">
        <button class="primary" id="btnLocal">本地对战</button>
        <button class="primary" id="btnCreate">创建房间</button>
        <button id="btnJoin">加入房间</button>
      </div>
      <div class="row">
        <button id="btnRecords">战绩</button>
        <button id="btnMute">${Audio.isMuted() ? "开启声音" : "静音"}</button>
      </div>
    </div>`;
  const nameInput = $("#playerName");
  if (nameInput && savedName) nameInput.value = savedName;
  const persistName = () => {
    const n = String(nameInput?.value || "").trim().slice(0, 12);
    if (n) setPlayerName(n);
  };
  nameInput?.addEventListener("change", persistName);
  nameInput?.addEventListener("blur", persistName);
  $("#btnLocal").onclick = () => {
    Audio.unlock();
    if (!applyNameFromInput(nameInput)) return;
    Audio.play("click");
    showSeat();
  };
  $("#btnCreate").onclick = () => {
    Audio.unlock();
    if (!applyNameFromInput(nameInput)) return;
    Audio.play("click");
    startHostRoom();
  };
  $("#btnJoin").onclick = () => {
    Audio.unlock();
    if (!applyNameFromInput(nameInput)) return;
    Audio.play("click");
    showJoin();
  };
  $("#btnRecords").onclick = () => {
    Audio.unlock();
    Audio.play("click");
    showRecords();
  };
  $("#btnMute").onclick = () => {
    Audio.setMuted(!Audio.isMuted());
    Audio.play("click");
    showMenu();
  };
  syncChrome();
  renderBoard();
}

function showRecords(opts = {}) {
  const onBack = opts.onBack || showMenu;
  const profile = loadProfile();
  const list = profile.history || [];
  const rows = list.length
    ? list
        .map((h) => {
          const tag = outcomeLabel(h.outcome);
          const mode = h.mode === "online" ? "联机" : "本地";
          const opp = h.opp || "对手";
          const score = `${h.escapesMe}-${h.escapesOpp}`;
          return `<li class="record-item ${h.outcome}">
            <span class="record-tag">${tag}</span>
            <span class="record-main">${mode} · vs ${escapeAttr(opp)} · 逃脱 ${score}</span>
            <span class="record-meta">${formatRecordTime(h.at)} · ${formatDuration(h.durationMs)}</span>
          </li>`;
        })
        .join("")
    : `<li class="record-empty">还没有完整结束的对局</li>`;

  overlayEl.hidden = false;
  overlayEl.dataset.mode = "records";
  overlayEl.innerHTML = `
    <div class="card">
      <h2>战绩</h2>
      <p class="sub">${statsText(profile)}</p>
      <ul class="record-list">${rows}</ul>
      <button class="primary" id="btnBack">返回</button>
    </div>`;
  $("#btnBack").onclick = () => {
    Audio.play("click");
    onBack();
  };
}

function showSeat() {
  animating = false;
  statsRecorded = false;
  const me = displayName();
  localNames = { red: me, yellow: "对手" };
  matchSettings = loadSavedSettings();
  state = createMatch({ settings: matchSettings });
  overlayEl.hidden = false;
  overlayEl.dataset.mode = "seat";
  overlayEl.innerHTML = `
    <div class="card">
      <h2>本地对战</h2>
      <p class="sub">
        你是 <strong>${me}</strong>（红方）。后手为先手指定 3 个落点，再由先手选自己最后 1 个；剩余 4 个自动归后手。
      </p>
      ${settingsFormHtml(matchSettings)}
      <h3 class="settings-subhead">选择先手</h3>
      <div class="row">
        <button class="primary red" id="btnRedFirst">红方先手</button>
        <button class="primary yellow" id="btnYellowFirst">黄方先手</button>
      </div>
      <button class="ghost seat-back" id="btnBack">返回</button>
      <p class="meta" id="seatMeta">布局种子 ${state.seed} · ${settingsSummary(matchSettings)}</p>
    </div>`;
  bindSettingsForm({
    onChange: (s) => {
      state = createMatch({ settings: s, seed: state.seed });
      const meta = $("#seatMeta");
      if (meta) {
        meta.textContent = `布局种子 ${state.seed} · ${settingsSummary(s)}`;
      }
      renderBoard();
      syncChrome();
    },
  });
  const enterSetup = (redFirst) => {
    Audio.play("click");
    const s = saveSettings(readSettingsFromDom());
    state = createMatch({ settings: s, seed: state.seed });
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
  statsRecorded = false;
  const s = saveSettings(readSettingsFromDom());
  state = createMatch({ settings: s });
  state.phase = "seat";
  state.message = "房主正在选择先手…";
  state.net = {
    room: net.code,
    hostTeam: "red",
    guestTeam: "yellow",
    guestJoined: true,
    hostName: net.myName,
    guestName: net.oppName,
  };
  // 先把本局棋盘同步给客机，避免对方干等空白盘
  publishState();
  overlayEl.hidden = false;
  overlayEl.dataset.mode = "seat";
  overlayEl.classList.remove("overlay-banner");
  const opp = net.oppName || "黄方";
  overlayEl.innerHTML = `
    <div class="card">
      <h2>选择先手</h2>
      <p class="sub">你是房主 <strong>${net.myName || "红方"}</strong>，好友 <strong>${opp}</strong> 是黄方。选定后开始布置。</p>
      ${settingsFormHtml(s)}
      <div class="row">
        <button class="primary red" id="btnRedFirst">红方先手</button>
        <button class="primary yellow" id="btnYellowFirst">黄方先手</button>
      </div>
      <p class="meta" id="seatMeta">房间 ${net.code} · ${settingsSummary(s)}</p>
    </div>`;
  bindSettingsForm({
    onChange: (next) => {
      state = createMatch({ settings: next, seed: state.seed });
      state.phase = "seat";
      state.message = "房主正在选择先手…";
      state.net = {
        room: net.code,
        hostTeam: "red",
        guestTeam: "yellow",
        guestJoined: true,
        hostName: net.myName,
        guestName: net.oppName,
      };
      const meta = $("#seatMeta");
      if (meta) meta.textContent = `房间 ${net.code} · ${settingsSummary(next)}`;
      publishState();
      renderBoard();
      syncChrome();
    },
  });
  const enterSetup = (redFirst) => {
    Audio.play("click");
    const next = saveSettings(readSettingsFromDom());
    state = createMatch({ settings: next, seed: state.seed });
    state.net = {
      room: net.code,
      hostTeam: "red",
      guestTeam: "yellow",
      guestJoined: true,
      hostName: net.myName,
      guestName: net.oppName,
    };
    startSeat(state, redFirst);
    overlayEl.hidden = true;
    overlayEl.dataset.mode = "";
    overlayEl.innerHTML = "";
    overlayEl.classList.remove("overlay-banner");
    syncUI();
    publishState();
  };
  $("#btnRedFirst").onclick = () => enterSetup(true);
  $("#btnYellowFirst").onclick = () => enterSetup(false);
  syncChrome();
  renderBoard();
}

async function startHostRoom() {
  net.myName = displayName();
  net.oppName = "";
  matchSettings = loadSavedSettings();
  setLinkHint("正在连接…");
  overlayEl.hidden = false;
  overlayEl.dataset.mode = "lobby";
  overlayEl.innerHTML = `
    <div class="card">
      <h2>创建房间</h2>
      <p class="sub" id="lobbyStatus">正在连接…</p>
      <p class="room-code" id="lobbyCode">······</p>
      <p class="meta">房主：${net.myName}（红方）</p>
      ${settingsFormHtml(matchSettings)}
      <p class="meta" id="lobbySettingsMeta">${settingsSummary(matchSettings)}</p>
      <div class="row">
        <button class="primary" id="btnCopyLink" disabled>复制邀请链接</button>
        <button id="btnCopy" disabled>复制房间码</button>
      </div>
      <div class="row">
        <button id="btnCancelLobby">取消</button>
      </div>
    </div>`;

  $("#btnCancelLobby").onclick = () => {
    Audio.play("click");
    destroyNet();
    showMenu();
  };

  const pushLobbySettings = () => {
    if (!net.session || net.guestJoined) return;
    const s = saveSettings(readSettingsFromDom());
    state = emptyLobbyState("等待好友加入…", s);
    const meta = $("#lobbySettingsMeta");
    if (meta) meta.textContent = settingsSummary(s);
    publishState();
  };
  bindSettingsForm({ onChange: () => pushLobbySettings() });

  try {
    const session = await createRoom({
      onStatus: (t) => {
        const el = $("#lobbyStatus");
        if (el) el.textContent = t;
        setLinkHint(t);
      },
      onPeerJoined: (msg) => {
        if (net.guestJoined) return;
        net.guestJoined = true;
        lastGuestHb = Date.now();
        linkWarnShown = false;
        if (msg?.name) net.oppName = String(msg.name).slice(0, 12);
        setLinkHint("好友已加入");
        Audio.play("turn");
        showToast(`${net.oppName || "好友"}已加入`, "yellow");
        saveSettings(readSettingsFromDom());
        showOnlineSeat();
      },
      onCommand: (cmd) => {
        handleHostCommand(cmd);
      },
      onChat: (msg) => onNetChat(msg),
      onPeerLeft: () => peerLeftSafe(),
      onError: (e) => {
        if (state?.phase === "result" || overlayEl.dataset.mode === "abandoned")
          return;
        if (net.guestJoined && state && state.phase !== "menu") {
          peerLeftSafe();
          return;
        }
        setLinkHint("连接失败");
        showToast(e.message || "连不上");
      },
    });
    net.role = "host";
    net.myTeam = "red";
    net.code = session.code;
    net.session = session;
    net.guestJoined = false;
    clearChat();
    setChatVisible(true);
    setLinkHint("等待好友加入");
    state = emptyLobbyState("等待好友加入…", matchSettings);
    const codeEl = $("#lobbyCode");
    const statusEl = $("#lobbyStatus");
    const copyBtn = $("#btnCopy");
    const copyLinkBtn = $("#btnCopyLink");
    const share = roomShareUrl(session.code);
    if (codeEl) codeEl.textContent = session.code;
    if (statusEl) {
      statusEl.textContent = "已连上。把邀请链接或房间码发给好友吧。";
    }
    if (copyBtn) {
      copyBtn.disabled = false;
      copyBtn.onclick = async () => {
        Audio.play("click");
        await copyText(session.code, "房间码已复制");
      };
    }
    if (copyLinkBtn) {
      copyLinkBtn.disabled = false;
      copyLinkBtn.onclick = async () => {
        Audio.play("click");
        await copyText(share, "邀请链接已复制");
      };
    }
    publishState();
    startHeartbeat();
    syncChrome();
  } catch (e) {
    setLinkHint("");
    overlayEl.innerHTML = `
      <div class="card">
        <h2>创建失败</h2>
        <p class="sub">${e.message || e}</p>
        <button class="primary" id="btnBack">返回</button>
      </div>`;
    $("#btnBack").onclick = () => showMenu();
  }
}

function showJoin(prefillCode = "") {
  const code0 = String(prefillCode || pendingRoom || "")
    .trim()
    .toUpperCase();
  pendingRoom = null;
  overlayEl.hidden = false;
  overlayEl.dataset.mode = "join";
  overlayEl.innerHTML = `
    <div class="card">
      <h2>加入房间</h2>
      <p class="sub">输入好友的 6 位房间码（你将执黄方）</p>
      <input id="joinCode" class="room-input" maxlength="6" placeholder="例如 A3K9MP" autocomplete="off" value="${escapeAttr(code0)}" />
      <div class="row">
        <button class="primary" id="btnDoJoin">加入</button>
        <button id="btnBack">返回</button>
      </div>
      <p class="meta" id="joinStatus">${code0 ? "已填入邀请房间码，点加入即可" : ""}</p>
    </div>`;
  const input = $("#joinCode");
  if (input && code0) input.value = code0;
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
  if (status) status.textContent = "正在连接…";
  setLinkHint("正在连接…");
  const myName = displayName();
  try {
    const session = await joinRoom(code, {
      playerName: myName,
      onStatus: (t) => {
        if (status) status.textContent = t;
        setLinkHint(t);
      },
      onState: (data) => applyGuestState(data),
      onChat: (msg) => onNetChat(msg),
      onPeerLeft: () => peerLeftSafe(),
      onError: (e) => {
        if (overlayEl.dataset.mode === "abandoned") return;
        if (state && state.phase !== "menu" && state.phase !== "result") {
          peerLeftSafe();
          return;
        }
        setLinkHint("连接失败");
        showToast(e.message || "加入失败");
        destroyNet({ notify: false });
        showMenu();
      },
    });
    net.role = "guest";
    net.myTeam = "yellow";
    net.code = session.code;
    net.session = session;
    net.guestJoined = true;
    net.myName = myName;
    clearChat();
    setChatVisible(true);
    setLinkHint("已加入，等待开局");
    state = emptyLobbyState("已加入，等待房主选择先手…");
    startHeartbeat();
    showGuestWaiting();
    syncChrome();
  } catch (e) {
    setLinkHint("");
    if (status) status.textContent = e.message || String(e);
  }
}

function clearGuestBanner() {
  if (overlayEl.dataset.mode === "wait" || overlayEl.dataset.mode === "lobby") {
    overlayEl.hidden = true;
    overlayEl.dataset.mode = "";
    overlayEl.innerHTML = "";
  }
  overlayEl.classList.remove("overlay-banner");
}

/**
 * 客机等待提示。showBoard=true 时用顶部横幅，棋盘仍可见。
 */
function showGuestWaiting(opts = {}) {
  const title = opts.title || "已加入房间";
  const detail =
    opts.detail ||
    `你是 ${net.myName || "黄方"}（黄方）。等待房主开始…`;
  const showBoard = !!opts.showBoard;
  const settingsText = settingsSummary(
    opts.settings || state?.settings || matchSettings
  );

  overlayEl.hidden = false;
  overlayEl.dataset.mode = showBoard ? "wait" : "lobby";
  overlayEl.classList.toggle("overlay-banner", showBoard);

  if (showBoard) {
    overlayEl.innerHTML = `
      <div class="wait-banner">
        <div class="wait-banner-copy">
          <strong id="lobbyStatusTitle">${title}</strong>
          <span id="lobbyStatus">${detail}</span>
          <span class="wait-settings" id="guestSettingsMeta">${settingsText}</span>
        </div>
        <button type="button" id="btnLeave">离开</button>
      </div>`;
  } else {
    overlayEl.innerHTML = `
      <div class="card">
        <h2>${title}</h2>
        <p class="room-code">${net.code || ""}</p>
        <p class="sub" id="lobbyStatus">${detail}</p>
        <p class="meta" id="guestSettingsMeta">房间设置：${settingsText}</p>
        <p class="meta">联机状态：正常</p>
        <button id="btnLeave">离开房间</button>
      </div>`;
  }
  $("#btnLeave").onclick = () => {
    Audio.play("click");
    destroyNet();
    showMenu();
  };
}

function showResult() {
  recordOutcomeIfNeeded();
  const w = state.stats.winner;
  const redName =
    (isOnline()
      ? net.myTeam === "red"
        ? net.myName
        : net.oppName
      : localNames.red) || "红方";
  const yellowName =
    (isOnline()
      ? net.myTeam === "yellow"
        ? net.myName
        : net.oppName
      : localNames.yellow) || "黄方";
  const title = w
    ? `${w === "red" ? redName : yellowName} 获胜`
    : "平局";
  if (!w) Audio.play("draw");

  const need = winNeed();
  const reasonMap = {
    escape: `率先逃出 ${need} 辆车`,
    timeout: "本回合超时判负",
    "time-score": "双方时间耗尽，按逃脱数判定",
    draw: "逃脱数相同",
  };
  if (w && state.stats.reason === "timeout") Audio.play("win");
  const profile = loadProfile();

  overlayEl.hidden = false;
  overlayEl.dataset.mode = "result";
  overlayEl.innerHTML = `
    <div class="card">
      <h2 class="${w || "draw"}">${title}</h2>
      <p class="sub">${reasonMap[state.stats.reason] || state.stats.reason || ""}</p>
      <table class="stats">
        <thead><tr><th></th><th>${redName}</th><th>${yellowName}</th></tr></thead>
        <tbody>
          <tr><td>逃脱</td><td>${state.escapes.red}</td><td>${state.escapes.yellow}</td></tr>
          <tr><td>总手数</td><td>${state.stats.moves.red}</td><td>${state.stats.moves.yellow}</td></tr>
          <tr><td>动己方</td><td>${state.stats.ownMoved.red}</td><td>${state.stats.ownMoved.yellow}</td></tr>
          <tr><td>动中立</td><td>${state.stats.neutralsMoved.red}</td><td>${state.stats.neutralsMoved.yellow}</td></tr>
        </tbody>
      </table>
      <p class="meta">${settingsSummary(state.settings || matchSettings)}</p>
      <p class="meta">对局 ${fmtTime(state.stats.durationMs)}${isOnline() ? ` · 房间 ${net.code}` : ` · 种子 ${state.seed}`}</p>
      <p class="meta">${statsText(profile)}</p>
      <div class="row">
        <button class="primary" id="btnAgain">再来一局</button>
        <button id="btnRecords">战绩</button>
        <button id="btnHome">回首页</button>
      </div>
    </div>`;
  $("#btnAgain").onclick = () => {
    Audio.play("click");
    statsRecorded = false;
    if (net.role === "host") {
      showOnlineSeat();
    } else if (net.role === "guest") {
      net.session.sendCommand({ type: "rematch" });
      showGuestWaiting({
        title: "已请求再来一局",
        detail: "等待房主选择先手…",
        showBoard: false,
      });
    } else {
      showSeat();
    }
  };
  $("#btnRecords").onclick = () => {
    Audio.play("click");
    showRecords({ onBack: () => showResult() });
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
  $("#btnQuit").onclick = () => {
    if (animating) return;
    quitToMenu({ notify: true, confirmLeave: true });
  };
  $("#btnNew").onclick = () => {
    if (animating) return;
    quitToMenu({ notify: true, confirmLeave: true });
  };
  const chatForm = $("#chatForm");
  chatForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!chatInputEl) return;
    sendChatText(chatInputEl.value);
    chatInputEl.value = "";
    chatInputEl.focus();
  });
  const toggleChat = () => {
    if (!chatPanelEl || chatPanelEl.hidden) return;
    Audio.play("click");
    setChatOpen(!chatPanelEl.classList.contains("open"));
  };
  $("#btnChatToggle")?.addEventListener("click", toggleChat);
  $("#btnChatFab")?.addEventListener("click", toggleChat);
  $("#chatScrim")?.addEventListener("click", () => {
    if (chatPanelEl?.classList.contains("open")) {
      Audio.play("click");
      setChatOpen(false);
    }
  });
  boardEl.addEventListener("click", () => {
    if (animating || !canActNow()) return;
    if (state?.selectedId) {
      state.selectedId = null;
      Audio.play("click");
      syncUI();
    }
  });
  const relayout = () => {
    if (!animating) renderBoard();
  };
  window.addEventListener("resize", relayout);
  window.visualViewport?.addEventListener("resize", relayout);
  window.visualViewport?.addEventListener("scroll", relayout);
  document.addEventListener("pointerdown", () => Audio.unlock(), {
    once: true,
  });
}

function main() {
  pendingRoom = takePendingRoomFromUrl();
  state = createMatch();
  state.phase = "menu";
  bindChrome();
  showMenu();
  if (pendingRoom) {
    // 邀请链接：有昵称则直接进加入页并预填房间码
    const name = loadProfile().name;
    if (name) showJoin(pendingRoom);
    else showToast("请先填写昵称，再加入房间");
  }
  requestAnimationFrame(frame);
}

main();
