/** 玩家昵称与战绩（仅统计完整结束的对局） */

const KEY = "hellroad_profile_v1";
const HISTORY_MAX = 20;

const DEFAULT = () => ({
  name: "",
  wins: 0,
  losses: 0,
  draws: 0,
  games: 0,
  history: [],
});

function normalizeHistory(list) {
  if (!Array.isArray(list)) return [];
  return list
    .slice(0, HISTORY_MAX)
    .map((h) => ({
      at: Number(h.at) || 0,
      outcome: h.outcome === "win" || h.outcome === "loss" ? h.outcome : "draw",
      mode: h.mode === "online" ? "online" : "local",
      opp: String(h.opp || "").slice(0, 12),
      durationMs: Number(h.durationMs) || 0,
      escapesMe: Number(h.escapesMe) || 0,
      escapesOpp: Number(h.escapesOpp) || 0,
    }))
    .filter((h) => h.at > 0);
}

export function loadProfile() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT();
    const p = JSON.parse(raw);
    return {
      ...DEFAULT(),
      ...p,
      name: String(p.name || "").slice(0, 12),
      wins: Number(p.wins) || 0,
      losses: Number(p.losses) || 0,
      draws: Number(p.draws) || 0,
      games: Number(p.games) || 0,
      history: normalizeHistory(p.history),
    };
  } catch {
    return DEFAULT();
  }
}

export function saveProfile(profile) {
  const next = {
    ...DEFAULT(),
    ...profile,
    name: String(profile.name || "").trim().slice(0, 12),
    history: normalizeHistory(profile.history),
  };
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

export function setPlayerName(name) {
  const p = loadProfile();
  p.name = String(name || "").trim().slice(0, 12);
  return saveProfile(p);
}

export function displayName(profile = loadProfile()) {
  return profile.name || "玩家";
}

/**
 * 记录一局完整结果（己方视角）
 * @param {'win'|'loss'|'draw'} outcome
 * @param {{ mode?: 'local'|'online', opp?: string, durationMs?: number, escapesMe?: number, escapesOpp?: number }} [meta]
 */
export function recordFinishedGame(outcome, meta = {}) {
  const p = loadProfile();
  p.games += 1;
  if (outcome === "win") p.wins += 1;
  else if (outcome === "loss") p.losses += 1;
  else p.draws += 1;
  const entry = {
    at: Date.now(),
    outcome: outcome === "win" || outcome === "loss" ? outcome : "draw",
    mode: meta.mode === "online" ? "online" : "local",
    opp: String(meta.opp || (meta.mode === "online" ? "对手" : "本机")).slice(
      0,
      12
    ),
    durationMs: Number(meta.durationMs) || 0,
    escapesMe: Number(meta.escapesMe) || 0,
    escapesOpp: Number(meta.escapesOpp) || 0,
  };
  p.history = [entry, ...normalizeHistory(p.history)].slice(0, HISTORY_MAX);
  return saveProfile(p);
}

export function statsText(profile = loadProfile()) {
  return `战绩 ${profile.wins}胜 ${profile.losses}负 ${profile.draws}平 · 共${profile.games}局`;
}

export function outcomeLabel(outcome) {
  if (outcome === "win") return "胜";
  if (outcome === "loss") return "负";
  return "平";
}

export function formatRecordTime(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDuration(ms) {
  const s = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}
