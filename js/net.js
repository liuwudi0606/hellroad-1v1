/**
 * 房间码联机（MQTT 公共 broker，无需自建服务器）
 * 主机权威：处理指令并广播状态；客机只发指令、收状态。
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
        reconnectPeriod: 2000,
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
    throw lastErr || new Error("无法连接联机服务器");
  })();
}

/**
 * @param {{ onPeerJoined: Function, onCommand: Function, onStatus: Function, onError: Function }} handlers
 */
export async function createRoom(handlers) {
  const code = makeRoomCode();
  const mqtt = await loadMqtt();
  const client = await connectMqtt(mqtt);
  handlers.onStatus?.("已连接，等待好友加入…");

  const st = topicState(code);
  const cm = topicCmd(code);

  await sub(client, cm);
  client.on("message", (_topic, buf) => {
    let msg;
    try {
      msg = JSON.parse(buf.toString());
    } catch {
      return;
    }
    if (msg.type === "hello") {
      handlers.onPeerJoined?.(msg);
      return;
    }
    handlers.onCommand?.(msg);
  });

  function sendState(stateObj) {
    client.publish(st, JSON.stringify(stateObj), { qos: 0, retain: true });
  }

  function destroy() {
    try {
      client.publish(st, "", { qos: 0, retain: true });
    } catch {
      /* ignore */
    }
    client.end(true);
  }

  // 大厅占位，方便客机确认房间存在
  sendState({
    phase: "lobby",
    net: { hostReady: true, guestReady: false, room: code },
    message: "等待好友加入",
  });

  return { code, role: "host", sendState, destroy, client };
}

/**
 * @param {string} code
 * @param {{ onState: Function, onStatus: Function, onError: Function }} handlers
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
  handlers.onStatus?.("已连接，同步房间…");

  const st = topicState(room);
  const cm = topicCmd(room);

  await sub(client, st);
  client.on("message", (_topic, buf) => {
    const text = buf.toString();
    if (!text) {
      handlers.onError?.(new Error("房间不存在或已关闭"));
      return;
    }
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    handlers.onState?.(msg);
  });

  function sendCommand(cmd) {
    client.publish(cm, JSON.stringify(cmd), { qos: 0, retain: false });
  }

  // 打招呼
  sendCommand({ type: "hello", at: Date.now() });

  function destroy() {
    client.end(true);
  }

  return { code: room, role: "guest", sendCommand, destroy, client };
}

function sub(client, topic) {
  return new Promise((resolve, reject) => {
    client.subscribe(topic, { qos: 0 }, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}
