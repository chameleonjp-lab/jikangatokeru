import type { IAudioEngine, TimeMeltSnapshot } from './types';

/**
 * 100% プロシージャル Web Audio API 音響エンジン（荘厳で静かなオーケストラBGM ＋ 神秘的SE）。
 * - ステレオ大聖堂インパルス応答（ConvolverNode）を起動時にプロシージャル生成
 * - 弦楽アンサンブル（微細デチューン2重sawtooth→温かなローパス）＋コントラバス＋天上の倍音
 * - 和声進行は state.activeTime に同期するため、動いている間だけ荘厳に呼吸し、
 *   立ち止まった瞬間（v === 0）に現在の和音のまま静謐な残響へ凍結する
 */
export class AudioEngine implements IAudioEngine {
  private ctx: AudioContext | null = null;
  private isBuilt = false;
  private isUnlocked = false;

  // 共通マスターチェーン
  private masterGain: GainNode | null = null;
  private lowpass: BiquadFilterNode | null = null;
  private freezeHighShelf: BiquadFilterNode | null = null;
  private delayFeedbackGain: GainNode | null = null;
  private sfxDryBus: GainNode | null = null;
  private sfxReverbBus: GainNode | null = null;

  // 5空間オーケストラ・レイヤー
  private zoneGains: GainNode[] = [];
  private allBgmOscs: OscillatorNode[] = [];

  // Zone 0 弦楽アンサンブル（和声進行対応：Am9 → Fmaj7 → G6 → Em7）
  private z0BassOsc: OscillatorNode | null = null;
  private z0VoiceOscs: Array<{ oscA: OscillatorNode; oscB: OscillatorNode }> = [];
  private z0ChordIdx = -1;

  // Zone 1 水銀の部屋（冷徹な弦＋チェレスタ/グラス倍音）
  private z1FmModGain: GainNode | null = null;

  // Zone 2 モノリス庭園（弦楽四重奏の浮遊和音＋融解微分音）
  private z2Oscs: OscillatorNode[] = [];
  private readonly z2DetuneSigns = [-1.0, 0.75, -0.6, 1.0];

  // Zone 3 逃げ水ハイウェイ（低弦・ホルンペダル＋陽炎の風弦）
  private z3LfoOsc: OscillatorNode | null = null;

  // Zone 4 グリッド流体空間（大聖堂オーケストラ・トゥッティ＋高域星輝）
  private z4ShimmerGain: GainNode | null = null;

  public unlock(): Promise<void> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }

    if (!this.isBuilt) {
      this.buildGraph(this.ctx);
      this.isBuilt = true;
    }

    const resumePromise = this.ctx.state === 'suspended' ? this.ctx.resume() : Promise.resolve();
    this.isUnlocked = true;
    return resumePromise;
  }

  /** 大聖堂・コンサートホール風のステレオ残響インパルス応答をプロシージャル生成（2.8秒） */
  private createCathedralImpulse(ctx: AudioContext): AudioBuffer {
    const duration = 2.8;
    const length = Math.floor(ctx.sampleRate * duration);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        // 温かな初期反射＋滑らかな指数減衰
        const env = Math.pow(1 - t, 2.75) * (0.65 + 0.35 * Math.sin(i * 0.0013 + ch));
        const white = Math.random() * 2 - 1;
        // 高域を柔らかく丸めて弦楽が美しく溶けるホール響きにする
        lp = lp * 0.72 + white * 0.28;
        data[i] = lp * env * 0.55;
      }
    }
    return impulse;
  }

  /** 温かなオーケストラ弦楽セクション1声（2本の微細デチューン鋸波→温かなLPF）を生成 */
  private createStringVoice(
    ctx: AudioContext,
    freq: number,
    level: number,
    dest: AudioNode,
    cutoffHz = 920
  ): { oscA: OscillatorNode; oscB: OscillatorNode } {
    const now = ctx.currentTime;
    const oscA = ctx.createOscillator();
    const oscB = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscB.type = 'sawtooth';
    oscA.frequency.setValueAtTime(freq, now);
    oscB.frequency.setValueAtTime(freq, now);
    oscA.detune.setValueAtTime(-5.5, now);
    oscB.detune.setValueAtTime(5.5, now);

    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.setValueAtTime(cutoffHz, now);
    lpf.Q.setValueAtTime(0.7, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime(level, now);

    oscA.connect(lpf);
    oscB.connect(lpf);
    lpf.connect(g);
    g.connect(dest);

    oscA.start(now);
    oscB.start(now);
    this.allBgmOscs.push(oscA, oscB);
    return { oscA, oscB };
  }

  private buildGraph(ctx: AudioContext): void {
    const now = ctx.currentTime;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-16, now);
    compressor.knee.setValueAtTime(20, now);
    compressor.ratio.setValueAtTime(3.5, now);
    compressor.attack.setValueAtTime(0.01, now);
    compressor.release.setValueAtTime(0.22, now);
    compressor.connect(ctx.destination);

    // 共有ステレオ大聖堂リバーブ
    const convolver = ctx.createConvolver();
    convolver.buffer = this.createCathedralImpulse(ctx);
    const reverbOut = ctx.createGain();
    reverbOut.gain.setValueAtTime(0.68, now);
    convolver.connect(reverbOut);
    reverbOut.connect(compressor);

    // マスターアクティブゲイン
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, now);
    masterGain.connect(compressor);
    this.masterGain = masterGain;

    // 神秘的SE用バス（Dry + 大聖堂リバーブ両方へ送る）
    const sfxDryBus = ctx.createGain();
    sfxDryBus.gain.setValueAtTime(0.45, now);
    sfxDryBus.connect(compressor);
    this.sfxDryBus = sfxDryBus;

    const sfxReverbBus = ctx.createGain();
    sfxReverbBus.gain.setValueAtTime(0.55, now);
    sfxReverbBus.connect(convolver);
    this.sfxReverbBus = sfxReverbBus;

    // フリーズ用ハイシェルフ
    const highShelf = ctx.createBiquadFilter();
    highShelf.type = 'highshelf';
    highShelf.frequency.setValueAtTime(1200, now);
    highShelf.gain.setValueAtTime(-18.0, now);
    highShelf.connect(masterGain);
    this.freezeHighShelf = highShelf;

    // 融解連動ローパス
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.setValueAtTime(2800, now);
    lowpass.Q.setValueAtTime(0.8, now);
    this.lowpass = lowpass;

    // Dry + Hall Reverb + Melt Feedback Delay
    const dryGain = ctx.createGain();
    dryGain.gain.setValueAtTime(0.58, now);
    lowpass.connect(dryGain);
    dryGain.connect(highShelf);

    const hallSend = ctx.createGain();
    hallSend.gain.setValueAtTime(0.52, now);
    lowpass.connect(hallSend);
    hallSend.connect(convolver);

    const delayNode = ctx.createDelay(1.0);
    delayNode.delayTime.setValueAtTime(0.38, now);
    const feedbackGain = ctx.createGain();
    feedbackGain.gain.setValueAtTime(0.15, now);
    this.delayFeedbackGain = feedbackGain;
    const wetGain = ctx.createGain();
    wetGain.gain.setValueAtTime(0.32, now);
    lowpass.connect(delayNode);
    delayNode.connect(feedbackGain);
    feedbackGain.connect(delayNode);
    delayNode.connect(wetGain);
    wetGain.connect(highShelf);

    // 5空間ゲインノード
    this.zoneGains = [];
    for (let i = 0; i < 5; i++) {
      const zg = ctx.createGain();
      zg.gain.setValueAtTime(i === 0 ? 1.0 : 0.0, now);
      zg.connect(lowpass);
      this.zoneGains.push(zg);
    }

    // ===== Zone 0: 荘厳で静かな弦楽オーケストラ（白い広場：Am9 進行） =====
    const z0 = this.zoneGains[0];
    const bass = ctx.createOscillator();
    bass.type = 'triangle';
    bass.frequency.setValueAtTime(55.0, now); // A1 コントラバス
    const bassG = ctx.createGain();
    bassG.gain.setValueAtTime(0.24, now);
    bass.connect(bassG);
    bassG.connect(z0);
    bass.start(now);
    this.z0BassOsc = bass;
    this.allBgmOscs.push(bass);

    // チェロ・ヴィオラ・ヴァイオリン3声（初期: A2, E3, B3）
    this.z0VoiceOscs = [
      this.createStringVoice(ctx, 110.0, 0.085, z0, 720),
      this.createStringVoice(ctx, 164.81, 0.068, z0, 960),
      this.createStringVoice(ctx, 246.94, 0.048, z0, 1150),
    ];

    // ===== Zone 1: 冷徹な教会弦楽＋硝子チェレスタ倍音（水銀の部屋：Dm9） =====
    const z1 = this.zoneGains[1];
    this.createStringVoice(ctx, 73.42, 0.11, z1, 640);  // D2 チェロ
    this.createStringVoice(ctx, 146.83, 0.075, z1, 900); // D3 ヴィオラ
    this.createStringVoice(ctx, 220.0, 0.055, z1, 1200); // A3 ヴァイオリン

    // 神秘的ガラス倍音 FM
    const fmMod = ctx.createOscillator();
    fmMod.type = 'sine';
    fmMod.frequency.setValueAtTime(220.0 * 2.76, now);
    const fmGain = ctx.createGain();
    fmGain.gain.setValueAtTime(0.0, now);
    fmMod.connect(fmGain);
    fmMod.start(now);
    this.z1FmModGain = fmGain;

    const glassOsc = ctx.createOscillator();
    glassOsc.type = 'sine';
    glassOsc.frequency.setValueAtTime(440.0, now);
    fmGain.connect(glassOsc.frequency);
    const glassG = ctx.createGain();
    glassG.gain.setValueAtTime(0.045, now);
    glassOsc.connect(glassG);
    glassG.connect(z1);
    glassOsc.start(now);
    this.allBgmOscs.push(glassOsc);

    // ===== Zone 2: 印象派的弦楽四重奏（モノリス庭園：Cmaj9） =====
    const z2 = this.zoneGains[2];
    const z2Freqs = [130.81, 196.0, 246.94, 293.66];
    this.z2Oscs = [];
    z2Freqs.forEach((f, idx) => {
      const voice = this.createStringVoice(ctx, f, 0.07 - idx * 0.01, z2, 980);
      this.z2Oscs.push(voice.oscA, voice.oscB);
    });

    // ===== Zone 3: マジックアワー低弦・ホルン＆遠方の風（逃げ水ハイウェイ） =====
    const z3 = this.zoneGains[3];
    this.createStringVoice(ctx, 73.42, 0.11, z3, 560);   // D2 低弦・ホルン
    this.createStringVoice(ctx, 110.0, 0.08, z3, 760);   // A2 ホルン5度
    this.createStringVoice(ctx, 174.61, 0.055, z3, 960); // F3 哀愁の短3度

    // 穏やかな陽炎の風（Pink Noise -> Bandpass LFO）
    const noiseLen = ctx.sampleRate * 3;
    const pinkBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const pData = pinkBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < noiseLen; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      pData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.055;
      b6 = white * 0.115926;
    }
    const pinkSrc = ctx.createBufferSource();
    pinkSrc.buffer = pinkBuf;
    pinkSrc.loop = true;

    const bpf3 = ctx.createBiquadFilter();
    bpf3.type = 'bandpass';
    bpf3.frequency.setValueAtTime(680, now);
    bpf3.Q.setValueAtTime(2.6, now);

    const lfo3 = ctx.createOscillator();
    lfo3.type = 'sine';
    lfo3.frequency.setValueAtTime(0.28, now);
    const lfo3Gain = ctx.createGain();
    lfo3Gain.gain.setValueAtTime(280, now);
    lfo3.connect(lfo3Gain);
    lfo3Gain.connect(bpf3.frequency);
    lfo3.start(now);
    this.z3LfoOsc = lfo3;

    const nGain3 = ctx.createGain();
    nGain3.gain.setValueAtTime(0.14, now);
    pinkSrc.connect(bpf3);
    bpf3.connect(nGain3);
    nGain3.connect(z3);
    pinkSrc.start(now);

    // ===== Zone 4: 荘厳な大聖堂オーケストラ・コーラル（グリッド流体空間：Cmaj9/Lydian） =====
    const z4 = this.zoneGains[4];
    this.createStringVoice(ctx, 65.41, 0.12, z4, 620);   // C2 コントラバス
    this.createStringVoice(ctx, 130.81, 0.085, z4, 880); // C3 チェロ
    this.createStringVoice(ctx, 196.0, 0.07, z4, 1100);  // G3 ヴィオラ
    this.createStringVoice(ctx, 246.94, 0.05, z4, 1320); // B3 ヴァイオリン
    this.createStringVoice(ctx, 329.63, 0.045, z4, 1500);// E4 ヴァイオリン高域

    // 天上の微細な星輝倍音
    const shimmer = ctx.createOscillator();
    shimmer.type = 'sine';
    shimmer.frequency.setValueAtTime(1046.5, now); // C6
    const shimmerG = ctx.createGain();
    shimmerG.gain.setValueAtTime(0.012, now);
    shimmer.connect(shimmerG);
    shimmerG.connect(z4);
    shimmer.start(now);
    this.z4ShimmerGain = shimmerG;
  }

  public update(state: Readonly<TimeMeltSnapshot>, zone4Phase = 0): void {
    if (!this.isUnlocked || !this.ctx || this.ctx.state !== 'running') return;
    if (
      !this.masterGain ||
      !this.lowpass ||
      !this.freezeHighShelf ||
      !this.delayFeedbackGain ||
      this.zoneGains.length < 5
    ) {
      return;
    }

    const now = this.ctx.currentTime;
    const v = state.velocity;
    const meltTime = state.meltTimes[state.currentZone];
    const m = Math.max(0.0, Math.min(1.0, meltTime / 12.0));
    const f = state.flow;

    // 1. 荘厳な弦楽の立ち上がり（動くと呼吸し、止まると極小の凍った残響へ）
    const targetMasterGain = v > 0 ? 0.30 + 0.14 * v : 0.06;
    const gainTc = v > 0 ? 0.08 : 0.025;
    this.masterGain.gain.setTargetAtTime(targetMasterGain, now, gainTc);

    // 2. Zone 0 の緩やかな荘厳和声進行（activeTime 連動 → 静止で和音も凍結！）
    // Am9 -> Fmaj7 -> G6 -> Em7（約7秒ごとに静かに移ろう）
    const chordIdx = Math.floor(state.activeTime / 7.0) % 4;
    if (chordIdx !== this.z0ChordIdx && this.z0BassOsc && this.z0VoiceOscs.length === 3) {
      this.z0ChordIdx = chordIdx;
      const progressions: Array<[number, number, number, number]> = [
        [55.0, 110.0, 164.81, 246.94],  // Am9
        [43.65, 130.81, 164.81, 220.0], // Fmaj7
        [49.0, 123.47, 164.81, 196.0],  // G6
        [41.2, 123.47, 146.83, 196.0],  // Em7
      ];
      const [b, v1, v2, v3] = progressions[chordIdx];
      this.z0BassOsc.frequency.setTargetAtTime(b, now, 0.65);
      const voices = [v1, v2, v3];
      this.z0VoiceOscs.forEach((pair, idx) => {
        pair.oscA.frequency.setTargetAtTime(voices[idx], now, 0.65);
        pair.oscB.frequency.setTargetAtTime(voices[idx], now, 0.65);
      });
    }

    // 3. 融解ローパス＆フリーズハイシェルフ＆ピッチ垂れ
    const targetCutoff = 3200 * Math.pow(0.115, m) * (1.0 - 0.22 * f);
    const targetQ = 0.75 + 2.6 * m;
    this.lowpass.frequency.setTargetAtTime(Math.max(140, targetCutoff), now, 0.09);
    this.lowpass.Q.setTargetAtTime(targetQ, now, 0.09);

    this.freezeHighShelf.gain.setTargetAtTime(v > 0 ? 0.0 : -18.0, now, 0.025);

    const baseDetune = -28.0 * v * (0.4 + 0.6 * f);
    for (const osc of this.allBgmOscs) {
      osc.detune.setTargetAtTime(baseDetune, now, 0.12);
    }

    // Zone 2 微分音うねり
    const m2 = Math.max(0.0, Math.min(1.0, state.meltTimes[2] / 12.0));
    this.z2Oscs.forEach((osc, idx) => {
      const sign = this.z2DetuneSigns[Math.floor(idx / 2) % 4];
      const chorus = idx % 2 === 0 ? -5.5 : 5.5;
      osc.detune.setTargetAtTime(baseDetune + chorus + sign * 14.0 * m2, now, 0.12);
    });

    if (this.z1FmModGain) {
      const m1 = Math.max(0.0, Math.min(1.0, state.meltTimes[1] / 12.0));
      this.z1FmModGain.gain.setTargetAtTime(m1 * 140.0, now, 0.1);
    }

    if (this.z3LfoOsc) {
      this.z3LfoOsc.frequency.setTargetAtTime(v > 0 ? 0.28 + v * 0.45 : 0.0, now, 0.06);
    }

    if (this.z4ShimmerGain) {
      this.z4ShimmerGain.gain.setTargetAtTime(0.012 + zone4Phase * 0.028, now, 0.15);
    }

    const targetFeedback = Math.min(0.75, 0.15 + 0.45 * m + zone4Phase * 0.16 * state.zoneWeights[4]);
    this.delayFeedbackGain.gain.setTargetAtTime(targetFeedback, now, 0.1);

    // 全5空間シームレスクロスフェード
    for (let i = 0; i < 5; i++) {
      this.zoneGains[i].gain.setTargetAtTime(state.zoneWeights[i], now, 0.1);
    }
  }

  /**
   * 神秘的SE：再結晶化ワンショット（天上のグラスハープ＆クリスタル倍音アルペジオ）
   */
  public playResetCrystal(): void {
    if (!this.ctx || !this.sfxDryBus || !this.sfxReverbBus || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // 澄んだ高域クリスタル・アルペジオ（E6, B6, F#7）＋微細FM鐘倍音
    const notes = [1318.51, 1975.53, 2959.96];
    notes.forEach((freq, idx) => {
      const t0 = now + idx * 0.045;
      const osc = ctx.createOscillator();
      const mod = ctx.createOscillator();
      const modG = ctx.createGain();
      const g = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      mod.type = 'sine';
      mod.frequency.setValueAtTime(freq * 2.0, t0);
      modG.gain.setValueAtTime(freq * 0.18, t0);
      modG.gain.exponentialRampToValueAtTime(0.01, t0 + 0.35);

      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.16 - idx * 0.03, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 1.15);

      mod.connect(modG);
      modG.connect(osc.frequency);
      osc.connect(g);
      g.connect(this.sfxDryBus!);
      g.connect(this.sfxReverbBus!);

      osc.start(t0);
      mod.start(t0);
      osc.stop(t0 + 1.2);
      mod.stop(t0 + 1.2);
    });
  }

  /**
   * 神秘的SE：時間核解放（天上のハープアルペジオ＋聖堂ベル共鳴ブルーム）
   */
  public playCoreUnlock(): void {
    if (!this.ctx || !this.sfxDryBus || !this.sfxReverbBus || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // A Lydian / Add9 神秘的ハープ分散和音 (A3, E4, B4, C#5, E5, A5)
    const freqs = [220.0, 329.63, 493.88, 554.37, 659.25, 880.0];
    freqs.forEach((freq, idx) => {
      const t0 = now + idx * 0.085;
      const oscA = ctx.createOscillator();
      const oscB = ctx.createOscillator();
      const g = ctx.createGain();

      oscA.type = 'sine';
      oscB.type = 'triangle';
      oscA.frequency.setValueAtTime(freq, t0);
      oscB.frequency.setValueAtTime(freq * 2.0, t0);
      oscB.detune.setValueAtTime(4.0, t0);

      const overtoneG = ctx.createGain();
      overtoneG.gain.setValueAtTime(0.22, t0);

      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.16, t0 + 0.06);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 3.4);

      oscA.connect(g);
      oscB.connect(overtoneG);
      overtoneG.connect(g);
      g.connect(this.sfxDryBus!);
      g.connect(this.sfxReverbBus!);

      oscA.start(t0);
      oscB.start(t0);
      oscA.stop(t0 + 3.5);
      oscB.stop(t0 + 3.5);
    });
  }

  /**
   * 神秘的SE：北門封印解除（荘厳な聖堂オルガン低音ペダル＋天上の倍音昇華）
   */
  public playNorthGateUnseal(): void {
    if (!this.ctx || !this.sfxDryBus || !this.sfxReverbBus || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // 低音ペダル (C1 32.7Hz, G1 49.0Hz, C2 65.4Hz) + 神秘的高域倍音 (C5, G5)
    const tones: Array<{ freq: number; type: OscillatorType; peak: number; delay: number }> = [
      { freq: 32.7, type: 'sine', peak: 0.28, delay: 0.0 },
      { freq: 49.0, type: 'triangle', peak: 0.14, delay: 0.08 },
      { freq: 65.41, type: 'sine', peak: 0.18, delay: 0.12 },
      { freq: 523.25, type: 'sine', peak: 0.08, delay: 0.45 },
      { freq: 783.99, type: 'sine', peak: 0.06, delay: 0.7 },
    ];

    for (const t of tones) {
      const t0 = now + t.delay;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = t.type;
      osc.frequency.setValueAtTime(t.freq, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(t.peak, t0 + 0.65);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 3.6);
      osc.connect(g);
      g.connect(this.sfxDryBus);
      g.connect(this.sfxReverbBus);
      osc.start(t0);
      osc.stop(t0 + 3.7);
    }
  }

  /**
   * 神秘的SE：最終収束エンディング（荘厳なオーケストラ弦楽＋天上ハープの大調和 8秒）
   */
  public playEndingConvergence(): void {
    if (!this.ctx || !this.sfxDryBus || !this.sfxReverbBus || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const chord = [65.41, 130.81, 196.0, 246.94, 329.63, 392.0, 587.33, 1046.5];
    chord.forEach((freq, idx) => {
      const t0 = now + idx * 0.16;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = idx < 5 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, t0);

      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.11 - idx * 0.008, t0 + 1.8);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 7.8);

      osc.connect(g);
      g.connect(this.sfxDryBus!);
      g.connect(this.sfxReverbBus!);
      osc.start(t0);
      osc.stop(t0 + 7.9);
    });
  }

  public suspend(): void {
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend();
    }
  }
}
