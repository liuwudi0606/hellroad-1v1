/** 对局状态序列化（联机同步用） */

export function serializeState(state) {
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
    timeBank: state.timeBank,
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
    timeLeft: { ...data.timeLeft },
    stats: { ...data.stats },
    selectedId: null,
    fx: data.fx || null,
    net: data.net || null,
  };
}
