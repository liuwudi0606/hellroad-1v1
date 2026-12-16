/**
 * 房间码联机（MQTT 公共 broker）
 * 主机权威；支持离开通知与心跳掉线检测。
 */

const BROKERS = [
  "wss://broker.emqx.io:8084/mqtt",
  "wss://broker.hivemq.com:8884/mqtt",
];
const PREFIX = "hellroad/v1";

function topicState(code) {
  return `${PREFIX}/${code}/state`;
}
function topicCmd(code) {
  return `${PREFIX}/${code}/cmd`;
}
function topicChat(code) {
  return `${PREFIX}/${code}/chat`;
}

export function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i++) {
    s += chars[(Math.random() * chars.length) | 0];
  }
  return s;
}

async function loadMqtt() {
  if (window.mqtt?.connect) return window.mqtt;
  const urls = [
    "https://cdn.jsdelivr.net/npm/mqtt@5.10.1/+esm",
    "https://esm.sh/mqtt@5.10.1",
  ];
  let lastErr;
  for (const url of urls) {
    try {
      const mod = await import(url);
      return mod.default || mod;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("无法加载 mqtt 库");
}

function connectMqtt(mqtt) {
  let lastErr = null;
  const tryOne = (url) =>
    new Promise((resolve, reject) => {
      const client = mqtt.connect(url, {
        connectTimeout: 8000,
        reconnectPeriod: 0, // 不自动重连：掉线即视为退出，不恢复进度
        clean: true,
        clientId: `hr_${Math.random().toString(16).slice(2, 10)}`,
      });
      const t = setTimeout(() => {
        client.end(true);
        reject(new Error(`连接超时 ${url}`));
      }, 9000);
      client.on("connect", () => {
        clearTimeout(t);
        resolve(client);
      });
      client.on("error", (e) => {
        lastErr = e;
      });
    });

  return (async () => {
    for (const url of BROKERS) {
      try {
        return await tryOne(url);
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error("连不上联机服务，请检查网络后重试");
  })();
}

function sub(client, topic) {
  return new Promise((resolve, reject) => {
    client.subscribe(topic, { qos: 0 }, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/**
 * @param {{ onPeerJoined: Function, onCommand: Function, onStatus: Function, onError: Function, onPeerLeft: Function, onChat: Function }} handlers
 */
export async function createRoom(handlers) {
  const code = makeRoomCode();
  const mqtt = await loadMqtt();
  const client = await connectMqtt(mqtt);
  handlers.onStatus?.("已连上，等待好友加入…");

  const st = topicState(code);
  const cm = topicCmd(code);
  const ch = topicChat(code);
  let closed = false;

  await sub(client, cm);
  await sub(client, ch);
  client.on("message", (topic, buf) => {
    let msg;
    try {
      msg = JSON.parse(buf.toString());
    } catch {
      return;
    }
    if (topic === ch) {
      if (msg?.type === "chat") handlers.onChat?.(msg);
      return;
    }
    if (msg.type === "hello") {
      handlers.onPeerJoined?.(msg);
      return;
    }
    if (msg.type === "leave") {
      handlers.onPeerLeft?.(msg);
      return;
    }
    handlers.onCommand?.(msg);
  });

  client.on("close", () => {
    if (!closed) handlers.onError?.(new Error("网络断开了"));
  });

  function sendState(stateObj) {
    if (closed) return;
    client.publish(st, JSON.stringify(stateObj), { qos: 0, retain: true });
  }

  function sendChat(payload) {
    if (closed) return;
    client.publish(ch, JSON.stringify(payload), { qos: 0, retain: false });
  }

  function announceLeave() {
    if (closed) return;
    try {
      sendState({
        phase: "abandoned",
        message: "对方已退出",
        net: { room: code, abandoned: true },
      });
    } catch {
      /* ignore */
    }
  }

  function destroy(opts = {}) {
    if (closed) return;
    closed = true;
    if (opts.notify !== false) announceLeave();
    try {
      // 稍后再清 retain，让对方先收到 abandoned
      setTimeout(() => {
        try {
          client.publish(st, "", { qos: 0, retain: true });
        } catch {
          /* ignore */
        }
        client.end(true);
      }, 400);
    } catch {
      try {
        client.end(true);
      } catch {
        /* ignore */
      }
    }
  }

  sendState({
    phase: "lobby",
    net: { hostReady: true, guestReady: false, room: code },
    message: "等待好友加入",
  });

  return { code, role: "host", sendState, sendChat, destroy, client };
}

/**
 * @param {string} code
 * @param {{ onState: Function, onStatus: Function, onError: Function, onPeerLeft: Function, onChat: Function, playerName?: string }} handlers
 */
export async function joinRoom(code, handlers) {
  const room = String(code || "")
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(room)) {
    throw new Error("房间码应为 6 位字母数字");
  }
  const mqtt = await loadMqtt();
  const client = await connectMqtt(mqtt);
  handlers.onStatus?.("已连上，正在同步房间…");

  const st = topicState(room);
  const cm = topicCmd(room);
  const ch = topicChat(room);
  let closed = false;

  await sub(client, st);
  await sub(client, ch);
  client.on("message", (topic, buf) => {
    const text = buf.toString();
    if (topic === ch) {
      if (!text) return;
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (msg?.type === "chat") handlers.onChat?.(msg);
      return;
    }
    if (!text) {
      if (!closed) handlers.onPeerLeft?.({ reason: "closed" });
      return;
    }
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.phase === "abandoned") {
      handlers.onPeerLeft?.(msg);
      return;
    }
    handlers.onState?.(msg);
  });

  client.on("close", () => {
    if (!closed) handlers.onError?.(new Error("网络断开了"));
  });

  function sendCommand(cmd) {
    if (closed) return;
    client.publish(cm, JSON.stringify(cmd), { qos: 0, retain: false });
  }

  function sendChat(payload) {
    if (closed) return;
    client.publish(ch, JSON.stringify(payload), { qos: 0, retain: false });
  }

  sendCommand({
    type: "hello",
    at: Date.now(),
    name: handlers.playerName || "玩家",
  });

  function destroy(opts = {}) {
    if (closed) return;
    closed = true;
    if (opts.notify !== false) {
      try {
        sendCommand({ type: "leave", at: Date.now() });
      } catch {
        /* ignore */
      }
    }
    try {
      client.end(true);
    } catch {
      /* ignore */
    }
  }

  return { code: room, role: "guest", sendCommand, sendChat, destroy, client };
}
