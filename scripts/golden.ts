// Эталон для сверки Rust-обработки с JS-воркетами: `npx vite-node scripts/golden.ts <папка>`,
// затем `VM_GOLDEN=<папка> cargo test matches_js` в src-tauri.
import { writeFileSync, mkdirSync } from "node:fs";
import { WORKLET_SOURCE, pitchWindowSec } from "../src/audio/worklet";
import { CLICK_GATE_SOURCE } from "../src/audio/clickGateWorklet";

const dir = process.argv[process.argv.length - 1];
mkdirSync(dir, { recursive: true });
const registry: Record<string, new () => { process: (i: Float32Array[][], o: Float32Array[][], p: Record<string, number[]>) => boolean }> = {};
class Base { port = { postMessage() {}, onmessage: null }; }
new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", `${WORKLET_SOURCE}\n${CLICK_GATE_SOURCE}`)(
  Base, (n: string, c: never) => { registry[n] = c; }, 48000,
);

// «голос» (гармоники с огибающей) + короткие шумовые щелчки каждые 0,4 с
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
const x = new Float32Array(48000 * 3);
for (let i = 0; i < x.length; i++) {
  const t = i / 48000;
  let v = 0;
  for (let h = 1; h <= 8; h++) v += Math.sin(2 * Math.PI * 130 * h * t) / h;
  v *= 0.08 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 2 * t));
  const since = i % 19200;
  if (i > 19200 && since < 480) v += rnd() * 0.5 * Math.exp(-since / 90);
  x[i] = v;
}
const save = (n: string, a: Float32Array) => writeFileSync(`${dir}/${n}`, Buffer.from(a.buffer));
save("input.f32", x);
const run = (name: string, params: Record<string, number[]>) => {
  const node = new registry[name]();
  const y = new Float32Array(x.length);
  for (let o = 0; o + 128 <= x.length; o += 128) {
    const out = new Float32Array(128);
    node.process([[x.subarray(o, o + 128)]], [[out]], params);
    y.set(out, o);
  }
  return y;
};
for (const s of [-8, -2, 4, 11]) save(`pitch_${s}.f32`, run("voicemod-pitch-shifter", { ratio: [Math.fround(2 ** (s / 12))], window: [Math.fround(pitchWindowSec(s))] }));
save("gate.f32", run("voicemod-click-gate", {}));
console.log("ok");
