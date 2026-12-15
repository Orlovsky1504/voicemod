import { Band, EqState, SHELF_Q, effectivePreamp } from "./eq";
import { DEFAULT_PARAMS, VoiceParams } from "./presets";
import { WORKLET_NAME, WORKLET_SOURCE } from "./worklet";

export interface DeviceLists {
  inputs: MediaDeviceInfo[];
  outputs: MediaDeviceInfo[];
}

export async function listDevices(): Promise<DeviceLists> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return {
    inputs: all.filter((d) => d.kind === "audioinput"),
    outputs: all.filter((d) => d.kind === "audiooutput"),
  };
}

export interface StartOptions {
  inputId: string;
  outputId: string;
  monitorId: string;
  noiseSuppression: boolean;
}

type SinkAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void> };

const BIQUAD_TYPE: Record<Band["type"], BiquadFilterType> = {
  PK: "peaking",
  LSC: "lowshelf",
  HSC: "highshelf",
  LP: "lowpass",
  HP: "highpass",
  NO: "notch",
};

/** В Web Audio Q для lowpass/highpass задаётся в дБ, в APO — линейный. */
function webQ(b: Band) {
  if (b.type === "LP" || b.type === "HP") return 20 * Math.log10(Math.max(0.01, b.q));
  if (b.type === "LSC" || b.type === "HSC") return SHELF_Q;
  return b.q;
}

function makeDistortionCurve(amount: number) {
  const n = 2048;
  const curve = new Float32Array(n);
  const k = 1 + amount * 40;
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = (1 - amount) * x + amount * (Math.tanh(k * x) / norm);
  }
  return curve;
}

function makeImpulse(ctx: BaseAudioContext, seconds: number) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 3.2);
    }
  }
  return buf;
}

export class VoiceEngine {
  ctx: SinkContext | null = null;
  running = false;
  actualSampleRate = 48000;
  baseLatencyMs = 0;

  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private inputGain!: GainNode;
  private inAnalyser!: AnalyserNode;
  private pitch!: AudioWorkletNode;
  private ringOsc!: OscillatorNode;
  private ringMul!: GainNode;
  private ringWet!: GainNode;
  private ringDry!: GainNode;
  private ringSum!: GainNode;
  private shaper!: WaveShaperNode;
  private echoDelay!: DelayNode;
  private echoFb!: GainNode;
  private echoWet!: GainNode;
  private echoDry!: GainNode;
  private echoSum!: GainNode;
  private reverb!: ConvolverNode;
  private revWet!: GainNode;
  private revDry!: GainNode;
  private revSum!: GainNode;
  private eqIn!: GainNode;
  private eqOut!: GainNode;
  private eqNodes: BiquadFilterNode[] = [];
  private eqSig = "";
  private eqEnabled = true;
  private preamp!: GainNode;
  private wetGain!: GainNode;
  private dryGain!: GainNode;
  private master!: GainNode;
  private limiter!: DynamicsCompressorNode;
  private outAnalyser!: AnalyserNode;
  private monitorGain!: GainNode;
  private monitorDest!: MediaStreamAudioDestinationNode;
  private monitorEl: SinkAudio | null = null;
  private fallbackDest: MediaStreamAudioDestinationNode | null = null;
  private fallbackEl: SinkAudio | null = null;
  private lastReverbSize = -1;
  private lastDistortion = -1;
  private params: VoiceParams = { ...DEFAULT_PARAMS };
  private eqState: EqState | null = null;
  private bypass = false;
  private muted = false;
  private tdBuf = new Float32Array(1024);
  private fdBuf = new Uint8Array(1024);

  async start(opts: StartOptions) {
    if (this.running) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: opts.inputId ? { exact: opts.inputId } : undefined,
        echoCancellation: false,
        noiseSuppression: opts.noiseSuppression,
        autoGainControl: false,
        channelCount: 1,
      },
    });
    this.stream = stream;

    const ctx: SinkContext = new AudioContext({ latencyHint: "interactive" });
    this.ctx = ctx;
    this.actualSampleRate = ctx.sampleRate;
    this.baseLatencyMs = (ctx.baseLatency || 0) * 1000;

    const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "application/javascript" }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }

    this.source = ctx.createMediaStreamSource(stream);
    this.inputGain = ctx.createGain();
    this.inAnalyser = ctx.createAnalyser();
    this.inAnalyser.fftSize = 1024;

    this.pitch = new AudioWorkletNode(ctx, WORKLET_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: "explicit",
    });

    // кольцевая модуляция (робот)
    this.ringOsc = ctx.createOscillator();
    this.ringOsc.type = "sine";
    this.ringMul = ctx.createGain();
    this.ringMul.gain.value = 0;
    this.ringOsc.connect(this.ringMul.gain);
    this.ringOsc.start();
    this.ringWet = ctx.createGain();
    this.ringDry = ctx.createGain();
    this.ringSum = ctx.createGain();

    // дисторшн
    this.shaper = ctx.createWaveShaper();
    this.shaper.oversample = "4x";

    // эхо
    this.echoDelay = ctx.createDelay(2);
    this.echoFb = ctx.createGain();
    this.echoWet = ctx.createGain();
    this.echoDry = ctx.createGain();
    this.echoSum = ctx.createGain();

    // реверб
    this.reverb = ctx.createConvolver();
    this.revWet = ctx.createGain();
    this.revDry = ctx.createGain();
    this.revSum = ctx.createGain();

    // EQ (как в Equalizer APO)
    this.eqIn = ctx.createGain();
    this.eqOut = ctx.createGain();
    this.preamp = ctx.createGain();

    this.wetGain = ctx.createGain();
    this.dryGain = ctx.createGain();
    this.master = ctx.createGain();
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -2;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.1;
    this.outAnalyser = ctx.createAnalyser();
    this.outAnalyser.fftSize = 2048;
    this.outAnalyser.smoothingTimeConstant = 0.8;

    // Граф
    this.source.connect(this.inputGain);
    this.inputGain.connect(this.inAnalyser);
    this.inputGain.connect(this.pitch);
    // ring
    this.pitch.connect(this.ringMul);
    this.pitch.connect(this.ringDry);
    this.ringMul.connect(this.ringWet);
    this.ringDry.connect(this.ringSum);
    this.ringWet.connect(this.ringSum);
    // distortion
    this.ringSum.connect(this.shaper);
    // echo
    this.shaper.connect(this.echoDry);
    this.shaper.connect(this.echoDelay);
    this.echoDelay.connect(this.echoFb);
    this.echoFb.connect(this.echoDelay);
    this.echoDelay.connect(this.echoWet);
    this.echoDry.connect(this.echoSum);
    this.echoWet.connect(this.echoSum);
    // reverb
    this.echoSum.connect(this.revDry);
    this.echoSum.connect(this.reverb);
    this.reverb.connect(this.revWet);
    this.revDry.connect(this.revSum);
    this.revWet.connect(this.revSum);
    // eq
    this.revSum.connect(this.eqIn);
    this.eqNodes = [];
    this.eqSig = "";
    this.eqIn.connect(this.eqOut);
    this.eqOut.connect(this.preamp);
    this.preamp.connect(this.wetGain);
    this.wetGain.connect(this.master);
    // чистый сигнал (bypass)
    this.inputGain.connect(this.dryGain);
    this.dryGain.connect(this.master);
    this.master.connect(this.limiter);
    this.limiter.connect(this.outAnalyser);

    // Основной выход
    if (typeof ctx.setSinkId === "function") {
      if (opts.outputId) await ctx.setSinkId(opts.outputId).catch(() => undefined);
      this.outAnalyser.connect(ctx.destination);
    } else {
      this.fallbackDest = ctx.createMediaStreamDestination();
      this.outAnalyser.connect(this.fallbackDest);
      const el: SinkAudio = new Audio();
      el.srcObject = this.fallbackDest.stream;
      if (opts.outputId && el.setSinkId) await el.setSinkId(opts.outputId).catch(() => undefined);
      await el.play().catch(() => undefined);
      this.fallbackEl = el;
    }

    // Мониторинг (прослушивание себя) на отдельном устройстве
    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = 0;
    this.monitorDest = ctx.createMediaStreamDestination();
    this.outAnalyser.connect(this.monitorGain);
    this.monitorGain.connect(this.monitorDest);
    const mEl: SinkAudio = new Audio();
    mEl.srcObject = this.monitorDest.stream;
    if (opts.monitorId && mEl.setSinkId) await mEl.setSinkId(opts.monitorId).catch(() => undefined);
    await mEl.play().catch(() => undefined);
    this.monitorEl = mEl;

    this.running = true;
    this.applyParams();
    if (this.eqState) this.setEq(this.eqState, this.eqEnabled);
    this.applyBypass();
    if (ctx.state === "suspended") await ctx.resume();
  }

  async stop() {
    if (!this.running) return;
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.monitorEl?.pause();
    this.fallbackEl?.pause();
    if (this.monitorEl) this.monitorEl.srcObject = null;
    if (this.fallbackEl) this.fallbackEl.srcObject = null;
    this.monitorEl = null;
    this.fallbackEl = null;
    await this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.stream = null;
    this.eqNodes = [];
    this.eqSig = "";
    this.lastReverbSize = -1;
    this.lastDistortion = -1;
  }

  setParams(p: VoiceParams) {
    this.params = p;
    if (this.running) this.applyParams();
  }

  private applyParams() {
    const ctx = this.ctx;
    if (!ctx) return;
    const p = this.params;
    const t = ctx.currentTime;
    const sm = (param: AudioParam, v: number) => param.setTargetAtTime(v, t, 0.02);

    sm(this.pitch.parameters.get("ratio")!, Math.pow(2, p.pitch / 12));
    // для сильного занижения тона нужно длиннее окно
    this.pitch.parameters.get("window")!.value = p.pitch < -5 ? 0.07 : 0.05;

    sm(this.ringOsc.frequency, p.robotFreq);
    sm(this.ringWet.gain, p.robot);
    sm(this.ringDry.gain, 1 - p.robot);

    if (Math.abs(p.distortion - this.lastDistortion) > 0.001) {
      this.lastDistortion = p.distortion;
      this.shaper.curve = p.distortion < 0.001 ? null : makeDistortionCurve(p.distortion);
    }

    sm(this.echoDelay.delayTime, p.echoTime);
    sm(this.echoFb.gain, Math.min(0.9, p.echoFeedback));
    sm(this.echoWet.gain, p.echoMix);
    sm(this.echoDry.gain, 1);

    if (Math.abs(p.reverbSize - this.lastReverbSize) > 0.01) {
      this.lastReverbSize = p.reverbSize;
      this.reverb.buffer = makeImpulse(ctx, p.reverbSize);
    }
    sm(this.revWet.gain, p.reverbMix * 1.4);
    sm(this.revDry.gain, 1 - p.reverbMix * 0.35);

    sm(this.master.gain, this.muted ? 0 : Math.pow(10, p.outGain / 20));
  }

  setBypass(b: boolean) {
    this.bypass = b;
    if (this.running) this.applyBypass();
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.running) this.applyParams();
  }

  private applyBypass() {
    const t = this.ctx!.currentTime;
    this.wetGain.gain.setTargetAtTime(this.bypass ? 0 : 1, t, 0.015);
    this.dryGain.gain.setTargetAtTime(this.bypass ? 1 : 0, t, 0.015);
  }

  setInputGain(db: number) {
    if (this.running) this.inputGain.gain.setTargetAtTime(Math.pow(10, db / 20), this.ctx!.currentTime, 0.02);
  }

  setMonitor(on: boolean) {
    if (this.running) this.monitorGain.gain.setTargetAtTime(on ? 1 : 0, this.ctx!.currentTime, 0.02);
  }

  async setOutputDevice(id: string) {
    if (!this.running) return;
    if (this.ctx?.setSinkId && !this.fallbackEl) await this.ctx.setSinkId(id).catch(() => undefined);
    else if (this.fallbackEl?.setSinkId) await this.fallbackEl.setSinkId(id).catch(() => undefined);
  }

  async setMonitorDevice(id: string) {
    if (this.running && this.monitorEl?.setSinkId) await this.monitorEl.setSinkId(id).catch(() => undefined);
  }

  /** Обновить эквалайзер. enabled=false — встроенный EQ отключён (если EQ делает Equalizer APO). */
  setEq(eq: EqState, enabled: boolean) {
    this.eqState = eq;
    this.eqEnabled = enabled;
    if (!this.running || !this.ctx) return;
    const ctx = this.ctx;
    const active = enabled ? eq.bands.filter((b) => b.enabled) : [];
    const sig = active.map((b) => b.type + b.id).join("|");
    if (sig !== this.eqSig) {
      this.eqSig = sig;
      this.eqIn.disconnect();
      this.eqNodes.forEach((n) => n.disconnect());
      this.eqNodes = active.map((b) => {
        const n = ctx.createBiquadFilter();
        n.type = BIQUAD_TYPE[b.type];
        return n;
      });
      let prev: AudioNode = this.eqIn;
      for (const n of this.eqNodes) {
        prev.connect(n);
        prev = n;
      }
      prev.connect(this.eqOut);
    }
    const t = ctx.currentTime;
    active.forEach((b, i) => {
      const n = this.eqNodes[i];
      n.frequency.setTargetAtTime(b.freq, t, 0.01);
      n.Q.setTargetAtTime(webQ(b), t, 0.01);
      n.gain.setTargetAtTime(b.type === "LP" || b.type === "HP" || b.type === "NO" ? 0 : b.gain, t, 0.01);
    });
    const pre = enabled ? effectivePreamp(eq) : 0;
    this.preamp.gain.setTargetAtTime(Math.pow(10, pre / 20), t, 0.02);
  }

  /** Уровень входа/выхода 0..1 (RMS) */
  getLevels() {
    if (!this.running) return { input: 0, output: 0 };
    const rms = (a: AnalyserNode) => {
      a.getFloatTimeDomainData(this.tdBuf as Float32Array<ArrayBuffer>);
      let s = 0;
      for (let i = 0; i < this.tdBuf.length; i++) s += this.tdBuf[i] * this.tdBuf[i];
      return Math.sqrt(s / this.tdBuf.length);
    };
    return { input: rms(this.inAnalyser), output: rms(this.outAnalyser) };
  }

  getSpectrum(): Uint8Array | null {
    if (!this.running) return null;
    const n = this.outAnalyser.frequencyBinCount;
    if (this.fdBuf.length !== n) this.fdBuf = new Uint8Array(n);
    this.outAnalyser.getByteFrequencyData(this.fdBuf as Uint8Array<ArrayBuffer>);
    return this.fdBuf;
  }
}
