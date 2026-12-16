/** Web Audio 程序化音效（无需资源文件） */

let ctx = null;
let muted = false;

function ac() {
  if (!ctx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    ctx = new Ctx();
  }
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

export function setMuted(v) {
  muted = !!v;
}

export function isMuted() {
  return muted;
}

function tone(freq, dur, type = "sine", vol = 0.18, slideTo = null) {
  if (muted) return;
  const c = ac();
  if (!c) return;
  const t0 = c.currentTime;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo != null) {
    osc.frequency.linearRampToValueAtTime(slideTo, t0 + dur);
  }
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain);
  gain.connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

export function play(name) {
  switch (name) {
    case "click":
      tone(620, 0.05, "triangle", 0.12);
      break;
    case "select":
      tone(480, 0.06, "sine", 0.1);
      break;
    case "slide":
      tone(220, 0.12, "sawtooth", 0.08, 140);
      break;
    case "bump":
      tone(90, 0.08, "square", 0.1);
      break;
    case "escape":
      tone(523, 0.08, "sine", 0.14);
      setTimeout(() => tone(659, 0.08, "sine", 0.14), 80);
      setTimeout(() => tone(784, 0.14, "sine", 0.16), 160);
      break;
    case "turn":
      tone(400, 0.05, "triangle", 0.1);
      break;
    case "timeout":
      tone(330, 0.2, "sine", 0.12, 220);
      break;
    case "win":
      tone(523, 0.1, "sine", 0.15);
      setTimeout(() => tone(659, 0.1, "sine", 0.15), 100);
      setTimeout(() => tone(784, 0.1, "sine", 0.15), 200);
      setTimeout(() => tone(1046, 0.25, "sine", 0.18), 320);
      break;
    case "draw":
      tone(300, 0.2, "triangle", 0.12);
      setTimeout(() => tone(280, 0.25, "triangle", 0.1), 180);
      break;
    case "illegal":
      tone(140, 0.1, "square", 0.08);
      break;
    case "place":
      tone(700, 0.07, "triangle", 0.12);
      break;
    default:
      tone(500, 0.05, "sine", 0.08);
  }
}

export function unlock() {
  ac();
}
