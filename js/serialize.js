/** 对局状态序列化（联机同步用） */

import { normalizeSettings } from "./engine.js";

export function serializeState(state) {
  const settings = normalizeSettings(
    state.settings || {
      turnTimeMs: state.turnTimeMs ?? state.timeBank,
      winEscapes: state.winEscapes,
    }
  );
  return {
    seed: state.seed,
    layoutMeta: state.layoutMeta,
    slots: state.slots,
    pieces: [...state.pieces.values()],
    phase: state.phase,
    first: state.first,
    second: state.second,
    turn: state.turn,
    setup: state.setup,
    lastMovedNeutralId: state.lastMovedNeutralId,
    escapes: state.escapes,
    escapedIds: state.escapedIds,
    timeLeft: state.timeLeft,
    turnTimeMs: settings.turnTimeMs,
    winEscapes: settings.winEscapes,
    timeBank: settings.turnTimeMs,
    settings,
    stats: state.stats,
    selectedId: null,
    message: state.message,
    fx: state.fx || null,
    net: state.net || null,
  };
}

export function hydrateState(data) {
  const pieces = new Map();
  for (const p of data.pieces || []) {
    pieces.set(p.id, { ...p });
  }
  const settings = normalizeSettings(
    data.settings || {
      turnTimeMs: data.turnTimeMs ?? data.timeBank,
      winEscapes: data.winEscapes,
    }
  );
  return {
    ...data,
    pieces,
    setup: {
      step: data.setup?.step ?? 0,
      placed: { ...(data.setup?.placed || {}) },
    },
    escapes: { red: 0, yellow: 0, ...data.escapes },
    escapedIds: {
      red: [...(data.escapedIds?.red || [])],
      yellow: [...(data.escapedIds?.yellow || [])],
    },
    timeLeft: {
      red: settings.turnTimeMs,
      yellow: settings.turnTimeMs,
      ...data.timeLeft,
    },
    turnTimeMs: settings.turnTimeMs,
    winEscapes: settings.winEscapes,
    timeBank: settings.turnTimeMs,
    settings,
    stats: { ...data.stats },
    selectedId: null,
    fx: data.fx || null,
    net: data.net || null,
  };
}
