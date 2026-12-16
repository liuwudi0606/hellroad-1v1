/** 玩家昵称与战绩（仅统计完整结束的对局） */

const KEY = "hellroad_profile_v1";

const DEFAULT = () => ({
  name: "",
  wins: 0,
  losses: 0,
  draws: 0,
  games: 0,
});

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
 */
export function recordFinishedGame(outcome) {
  const p = loadProfile();
  p.games += 1;
  if (outcome === "win") p.wins += 1;
  else if (outcome === "loss") p.losses += 1;
  else p.draws += 1;
  return saveProfile(p);
}

export function recordLocalFinished(myName, oppName, winnerTeam, myTeam) {
  // 本地热座：只给当前设备上的「自己」记一笔（用 myName 写入档案）
  setPlayerName(myName);
  if (!winnerTeam) return recordFinishedGame("draw");
  return recordFinishedGame(winnerTeam === myTeam ? "win" : "loss");
}

export function statsText(profile = loadProfile()) {
  return `战绩 ${profile.wins}胜 ${profile.losses}负 ${profile.draws}平 · 共${profile.games}局`;
}
