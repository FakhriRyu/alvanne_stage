import type {
  ConcreteAspect,
  QaFrame,
  RenderFps,
  RenderOutput,
  RenderProgress,
  RenderQuality,
  StageController,
} from '../types/stage';
import { decodeAudioArrayBuffer } from './audioPrep';

export interface StageInspection {
  controller: StageController | null;
  controllerKey: '__stage' | '__director' | null;
  durationSec: number;
  detectedAspect: ConcreteAspect;
  hasWebglCanvas: boolean;
  hasCaptionCanvas: boolean;
  hasAudioMix: boolean;
  canvasWidth: number;
  canvasHeight: number;
}

export function getTargetDimensions(
  aspect: ConcreteAspect,
  quality: RenderQuality
): { width: number; height: number } {
  if (quality === '1080p') {
    if (aspect === '16:9') return { width: 1920, height: 1080 };
    if (aspect === '1:1') return { width: 1080, height: 1080 };
    return { width: 1080, height: 1920 };
  }
  if (aspect === '16:9') return { width: 1280, height: 720 };
  if (aspect === '1:1') return { width: 720, height: 720 };
  return { width: 720, height: 1280 };
}

export function checkWebCodecsSupport(): {
  videoEncoder: boolean;
  audioEncoder: boolean;
  wakeLock: boolean;
  webShareFiles: boolean;
} {
  const hasVideo =
    typeof window !== 'undefined' &&
    typeof window.VideoEncoder === 'function' &&
    typeof window.VideoFrame === 'function';
  const hasAudio =
    typeof window !== 'undefined' &&
    typeof window.AudioEncoder === 'function' &&
    typeof window.AudioData === 'function';
  const hasWakeLock =
    typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  const hasWebShareFiles =
    typeof navigator !== 'undefined' && typeof navigator.canShare === 'function';
  return {
    videoEncoder: hasVideo,
    audioEncoder: hasAudio,
    wakeLock: hasWakeLock,
    webShareFiles: hasWebShareFiles,
  };
}

/**
 * Inspects a same-origin scene iframe to extract window.__stage / window.__director,
 * canvas layers (#webgl-canvas + #caption-canvas), aspect ratio, and duration.
 */
export function inspectSceneIframe(
  iframe: HTMLIFrameElement | null,
  fallbackAudioDurationSec?: number
): StageInspection {
  const empty: StageInspection = {
    controller: null,
    controllerKey: null,
    durationSec: fallbackAudioDurationSec ? fallbackAudioDurationSec + 1.5 : 10,
    detectedAspect: '9:16',
    hasWebglCanvas: false,
    hasCaptionCanvas: false,
    hasAudioMix: false,
    canvasWidth: 1080,
    canvasHeight: 1920,
  };

  if (!iframe?.contentWindow || !iframe.contentDocument) return empty;
  const win = iframe.contentWindow as unknown as {
    __stage?: StageController;
    __director?: StageController;
  };
  const doc = iframe.contentDocument;

  const controller = win.__stage ?? win.__director ?? null;
  const controllerKey = win.__stage
    ? '__stage'
    : win.__director
      ? '__director'
      : null;

  const webglCanvas = doc.getElementById('webgl-canvas') as HTMLCanvasElement | null;
  const captionCanvas = doc.getElementById('caption-canvas') as HTMLCanvasElement | null;
  const primaryCanvas = webglCanvas ?? doc.querySelector('canvas');

  let canvasWidth = 1080;
  let canvasHeight = 1920;
  let detectedAspect: ConcreteAspect = '9:16';

  if (primaryCanvas) {
    canvasWidth = primaryCanvas.width || primaryCanvas.clientWidth || 1080;
    canvasHeight = primaryCanvas.height || primaryCanvas.clientHeight || 1920;
    const ratio = canvasWidth / Math.max(1, canvasHeight);
    if (ratio > 1.2) detectedAspect = '16:9';
    else if (ratio >= 0.85 && ratio <= 1.2) detectedAspect = '1:1';
    else detectedAspect = '9:16';
  }

  let durationSec = 0;
  if (controller?.getDuration) {
    try {
      const d = Number(controller.getDuration());
      if (Number.isFinite(d) && d > 0) durationSec = d;
    } catch {
      // fallback below
    }
  }
  if (!durationSec) {
    const scrubber = doc.querySelector('input[type="range"]') as HTMLInputElement | null;
    if (scrubber?.max) {
      const m = Number(scrubber.max);
      if (Number.isFinite(m) && m > 0) durationSec = m;
    }
  }
  if (!durationSec) {
    durationSec = fallbackAudioDurationSec
      ? Number((fallbackAudioDurationSec + 1.5).toFixed(2))
      : 10;
  }

  return {
    controller,
    controllerKey,
    durationSec,
    detectedAspect,
    hasWebglCanvas: Boolean(primaryCanvas),
    hasCaptionCanvas: Boolean(captionCanvas),
    hasAudioMix: typeof controller?.renderAudioMixWav === 'function',
    canvasWidth,
    canvasHeight,
  };
}

function getStageCanvases(doc: Document): HTMLCanvasElement[] {
  const webgl = doc.getElementById('webgl-canvas') as HTMLCanvasElement | null;
  const caption = doc.getElementById('caption-canvas') as HTMLCanvasElement | null;
  const layers: HTMLCanvasElement[] = [];
  if (webgl) layers.push(webgl);
  if (caption && caption !== webgl) layers.push(caption);

  if (layers.length === 0) {
    doc.querySelectorAll('canvas').forEach((c) => layers.push(c));
  }
  return layers;
}

/**
 * Composites #webgl-canvas (bottom) + #caption-canvas (top) onto targetCtx
 * with aspect-preserving contain/cover alignment.
 */
function compositeLayersOnto(
  doc: Document,
  targetCtx: CanvasRenderingContext2D,
  width: number,
  height: number
): void {
  targetCtx.fillStyle = '#000000';
  targetCtx.fillRect(0, 0, width, height);

  const layers = getStageCanvases(doc);
  for (const canvas of layers) {
    if (!canvas.width || !canvas.height) continue;
    const srcRatio = canvas.width / canvas.height;
    const dstRatio = width / height;

    let drawW = width;
    let drawH = height;
    let dx = 0;
    let dy = 0;

    if (Math.abs(srcRatio - dstRatio) > 0.02) {
      // Aspect-preserving fit
      if (srcRatio > dstRatio) {
        drawW = width;
        drawH = Math.round(width / srcRatio);
        dy = Math.round((height - drawH) / 2);
      } else {
        drawH = height;
        drawW = Math.round(height * srcRatio);
        dx = Math.round((width - drawW) / 2);
      }
    }

    targetCtx.drawImage(canvas, dx, dy, drawW, drawH);
  }
}

function nextFrameTick(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Captures 6 evenly distributed frames in ~1-3 seconds for Quick QA Grid.
 */
export async function captureQuickQaGrid(
  iframe: HTMLIFrameElement,
  durationSec: number,
  aspect: ConcreteAspect,
  count = 6
): Promise<QaFrame[]> {
  const inspection = inspectSceneIframe(iframe, durationSec);
  if (!inspection.controller || !iframe.contentDocument) {
    throw new Error(
      'Kontroler window.__stage / window.__director belum ditemukan di scene ini.'
    );
  }

  const ctrl = inspection.controller;
  const doc = iframe.contentDocument;

  const thumbW = aspect === '16:9' ? 480 : aspect === '1:1' ? 360 : 320;
  const thumbH = aspect === '16:9' ? 270 : aspect === '1:1' ? 360 : 568;

  const canvas = document.createElement('canvas');
  canvas.width = thumbW;
  canvas.height = thumbH;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas 2D context tidak tersedia.');

  ctrl.pause?.();
  ctrl.hideHud?.();

  const frames: QaFrame[] = [];
  const percents =
    count === 6
      ? [0.04, 0.22, 0.4, 0.58, 0.76, 0.94]
      : Array.from({ length: count }, (_, i) => (i + 0.5) / count);

  for (const pct of percents) {
    const timeSec = Number((pct * durationSec).toFixed(2));
    await ctrl.seek(timeSec);
    await nextFrameTick();
    compositeLayersOnto(doc, ctx, thumbW, thumbH);
    frames.push({
      timeSec,
      percent: Math.round(pct * 100),
      dataUrl: canvas.toDataURL('image/jpeg', 0.82),
    });
  }

  ctrl.showHud?.();
  return frames;
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const clean = base64.replace(/^data:[^;]+;base64,/, '').replace(/\s/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

export interface DecodedPcm {
  sampleRate: number;
  channels: Float32Array[];
  durationSec: number;
  repairedGlitches: number;
  rawPeak: number;
  rawRms: number;
}

/**
 * Direct RIFF/WAVE PCM parser (16-bit, 24-bit, 32-bit PCM & 32-bit float).
 * Avoids Safari iOS decodeAudioData quirks on generated WAVs and lets us
 * detect & repair unclamped Int16 wrap-around crackles cleanly.
 */
function tryParsePcmWav(buffer: ArrayBuffer): DecodedPcm | null {
  if (buffer.byteLength < 44) return null;
  const view = new DataView(buffer);
  const readTag = (off: number) =>
    String.fromCharCode(
      view.getUint8(off),
      view.getUint8(off + 1),
      view.getUint8(off + 2),
      view.getUint8(off + 3)
    );

  if (readTag(0) !== 'RIFF' || readTag(8) !== 'WAVE') return null;

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.byteLength) {
    const id = readTag(offset);
    const size = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    if (id === 'fmt ' && size >= 16 && chunkStart + 16 <= buffer.byteLength) {
      audioFormat = view.getUint16(chunkStart, true);
      numChannels = view.getUint16(chunkStart + 2, true);
      sampleRate = view.getUint32(chunkStart + 4, true);
      bitsPerSample = view.getUint16(chunkStart + 14, true);
    } else if (id === 'data') {
      dataOffset = chunkStart;
      dataSize = Math.min(size, buffer.byteLength - chunkStart);
      break;
    }
    offset = chunkStart + size + (size % 2);
  }

  if (
    dataOffset < 0 ||
    numChannels < 1 ||
    numChannels > 2 ||
    sampleRate < 8000 ||
    (audioFormat !== 1 && audioFormat !== 3)
  ) {
    return null;
  }

  const bytesPerSample = bitsPerSample / 8;
  if (
    (audioFormat === 1 && bitsPerSample !== 16 && bitsPerSample !== 24) ||
    (audioFormat === 3 && bitsPerSample !== 32)
  ) {
    return null;
  }

  const frameBytes = numChannels * bytesPerSample;
  const numFrames = Math.floor(dataSize / frameBytes);
  if (numFrames <= 0) return null;

  const channels = Array.from(
    { length: numChannels },
    () => new Float32Array(numFrames)
  );

  let pos = dataOffset;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numChannels; c++) {
      let val = 0;
      if (audioFormat === 1 && bitsPerSample === 16) {
        val = view.getInt16(pos, true) / 32768;
      } else if (audioFormat === 1 && bitsPerSample === 24) {
        const b0 = view.getUint8(pos);
        const b1 = view.getUint8(pos + 1);
        const b2 = view.getUint8(pos + 2);
        let s24 = b0 | (b1 << 8) | (b2 << 16);
        if (s24 & 0x800000) s24 |= ~0xffffff;
        val = s24 / 8388608;
      } else if (audioFormat === 3 && bitsPerSample === 32) {
        val = view.getFloat32(pos, true);
      }
      channels[c][i] = Number.isFinite(val) ? val : 0;
      pos += bytesPerSample;
    }
  }

  const stats = sanitizeAndRepairChannels(channels);
  return {
    sampleRate,
    channels,
    durationSec: numFrames / sampleRate,
    ...stats,
  };
}

/**
 * Sanitizes NaN/Inf, removes DC offset, and repairs single-sample Int16
 * wrap-around sign flips (+0.98 -> -0.95) that cause harsh digital crackles.
 */
function sanitizeAndRepairChannels(channels: Float32Array[]): {
  repairedGlitches: number;
  rawPeak: number;
  rawRms: number;
} {
  let repairedGlitches = 0;
  let rawPeak = 0;
  let sumSq = 0;
  let totalCount = 0;

  for (const ch of channels) {
    let mean = 0;
    for (let i = 0; i < ch.length; i++) {
      let v = ch[i];
      if (!Number.isFinite(v)) {
        v = 0;
        repairedGlitches++;
      }
      ch[i] = v;
      mean += v;
    }
    mean /= Math.max(1, ch.length);
    const removeDc = Math.abs(mean) > 0.002;

    for (let i = 0; i < ch.length; i++) {
      if (removeDc) ch[i] -= mean;

      // Detect Int16 wrap-around sign flip (e.g., +0.92 -> -0.94 in 1 sample)
      if (i > 0) {
        const prev = ch[i - 1];
        const curr = ch[i];
        if (
          Math.abs(curr - prev) > 1.55 &&
          Math.abs(prev) > 0.72 &&
          Math.abs(curr) > 0.72 &&
          prev * curr < 0
        ) {
          ch[i] = prev > 0 ? 0.96 : -0.96;
          repairedGlitches++;
        }
      }

      const abs = Math.abs(ch[i]);
      if (abs > rawPeak) rawPeak = abs;
      sumSq += ch[i] * ch[i];
      totalCount++;
    }
  }

  return {
    repairedGlitches,
    rawPeak,
    rawRms: Math.sqrt(sumSq / Math.max(1, totalCount)),
  };
}

async function decodeToPcm(buffer: ArrayBuffer): Promise<DecodedPcm> {
  const wav = tryParsePcmWav(buffer);
  if (wav) return wav;

  const decoded = await decodeAudioArrayBuffer(buffer);
  const channels: Float32Array[] = [];
  const count = Math.min(2, decoded.numberOfChannels);
  for (let c = 0; c < count; c++) {
    channels.push(new Float32Array(decoded.getChannelData(c)));
  }
  const stats = sanitizeAndRepairChannels(channels);
  return {
    sampleRate: decoded.sampleRate,
    channels,
    durationSec: decoded.duration,
    ...stats,
  };
}

/**
 * Resamples mono/stereo Float32 PCM cleanly to targetRate (48 kHz) stereo.
 */
function resampleToStereo(
  pcm: DecodedPcm,
  targetRate: number,
  targetFrames: number
): [Float32Array, Float32Array] {
  const srcL = pcm.channels[0];
  const srcR = pcm.channels.length > 1 ? pcm.channels[1] : pcm.channels[0];
  const outL = new Float32Array(targetFrames);
  const outR = new Float32Array(targetFrames);
  const srcLen = srcL.length;
  if (srcLen === 0) return [outL, outR];

  if (pcm.sampleRate === targetRate) {
    const copyLen = Math.min(srcLen, targetFrames);
    outL.set(srcL.subarray(0, copyLen), 0);
    outR.set(srcR.subarray(0, copyLen), 0);
    return [outL, outR];
  }

  const ratio = pcm.sampleRate / targetRate;
  const maxCopy = Math.min(targetFrames, Math.floor(srcLen / ratio));
  for (let i = 0; i < maxCopy; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const nextIdx = Math.min(srcLen - 1, idx + 1);
    outL[i] = srcL[idx] + (srcL[nextIdx] - srcL[idx]) * frac;
    outR[i] = srcR[idx] + (srcR[nextIdx] - srcR[idx]) * frac;
  }
  return [outL, outR];
}

/**
 * Smooth soft-knee brickwall limiter (-1.2 dBTP = 0.87 ceiling) so mixed audio
 * NEVER clips or overloads AAC encoders on Safari iOS or Chrome.
 */
function applySoftLimiter(sample: number, knee = 0.72, ceiling = 0.87): number {
  const abs = Math.abs(sample);
  if (abs <= knee) return sample;
  const headroom = ceiling - knee;
  const excess = (abs - knee) / headroom;
  const limited = knee + headroom * Math.tanh(excess);
  return sample >= 0 ? limited : -limited;
}

/**
 * Tames harsh percussion/noise spikes on BGM/SFX using a gentle 1-pole envelope
 * compressor + soft ceiling, preventing clipping before mixing with Voiceover.
 */
function tameBgmTransients(left: Float32Array, right: Float32Array, sampleRate: number): void {
  const attackCoeff = Math.exp(-1 / (0.002 * sampleRate));
  const releaseCoeff = Math.exp(-1 / (0.08 * sampleRate));
  const threshold = 0.45;
  let env = 0;

  for (let i = 0; i < left.length; i++) {
    const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    env = peak > env
      ? attackCoeff * env + (1 - attackCoeff) * peak
      : releaseCoeff * env + (1 - releaseCoeff) * peak;

    if (env > threshold) {
      // Smooth 4:1 compression above threshold
      const target = threshold + (env - threshold) * 0.25;
      const gain = target / env;
      left[i] *= gain;
      right[i] *= gain;
    }
  }
}

export interface BgmPreviewReport {
  audioBuffer: AudioBuffer;
  durationSec: number;
  sampleRate: number;
  rawPeakDb: number;
  rawRmsDb: number;
  repairedGlitches: number;
}

/**
 * Extracts & inspects renderAudioMixWav() directly into a Web Audio AudioBuffer
 * so Safari iOS can play it reliably via AudioContext (without iOS blob:<audio> issues).
 */
export async function inspectSceneBgmAudio(
  iframe: HTMLIFrameElement,
  durationSec?: number
): Promise<BgmPreviewReport> {
  const inspection = inspectSceneIframe(iframe, durationSec);
  if (!inspection.controller?.renderAudioMixWav) {
    throw new Error('Scene ini tidak memiliki renderAudioMixWav().');
  }
  const b64 = await inspection.controller.renderAudioMixWav();
  const raw = base64ToArrayBuffer(b64);
  const pcm = await decodeToPcm(raw);
  const targetRate = 48000;
  const totalSamples = Math.max(1, Math.ceil(pcm.durationSec * targetRate));
  const [l, r] = resampleToStereo(pcm, targetRate, totalSamples);
  tameBgmTransients(l, r, targetRate);
  for (let i = 0; i < totalSamples; i++) {
    l[i] = applySoftLimiter(l[i], 0.72, 0.87);
    r[i] = applySoftLimiter(r[i], 0.72, 0.87);
  }
  const audioBuffer = createStereoAudioBuffer(l, r, targetRate);
  return {
    audioBuffer,
    durationSec: pcm.durationSec,
    sampleRate: pcm.sampleRate,
    rawPeakDb: pcm.rawPeak > 0 ? 20 * Math.log10(pcm.rawPeak) : -96,
    rawRmsDb: pcm.rawRms > 0 ? 20 * Math.log10(pcm.rawRms) : -96,
    repairedGlitches: pcm.repairedGlitches,
  };
}

function createStereoAudioBuffer(
  outL: Float32Array,
  outR: Float32Array,
  sampleRate: number
): AudioBuffer {
  let audioBuffer: AudioBuffer;
  try {
    audioBuffer = new AudioBuffer({
      numberOfChannels: 2,
      length: outL.length,
      sampleRate,
    });
  } catch {
    const OfflineCtx =
      window.OfflineAudioContext ||
      (
        window as unknown as {
          webkitOfflineAudioContext: typeof OfflineAudioContext;
        }
      ).webkitOfflineAudioContext;
    audioBuffer = new OfflineCtx(2, 1, sampleRate).createBuffer(
      2,
      outL.length,
      sampleRate
    );
  }
  audioBuffer.copyToChannel(outL as Float32Array<ArrayBuffer>, 0);
  audioBuffer.copyToChannel(outR as Float32Array<ArrayBuffer>, 1);
  return audioBuffer;
}

/**
 * Mixes Voiceover + optional scene BGM/SFX (renderAudioMixWav) into a clean
 * 48 kHz stereo AudioBuffer using pure-JS DSP mastering + -1.2 dBTP soft limiter
 * (completely immune to Safari iOS OfflineAudioContext clipping/resampling bugs).
 */
async function buildMixedAudioBuffer(params: {
  durationSec: number;
  voWavBuffer: ArrayBuffer | null;
  bgmBase64Wav: string | null;
  bgmVolume: number;
}): Promise<AudioBuffer | null> {
  const { durationSec, voWavBuffer, bgmBase64Wav, bgmVolume } = params;
  if (!voWavBuffer && !bgmBase64Wav) return null;

  const sampleRate = 48000;
  const totalSamples = Math.max(1, Math.ceil(durationSec * sampleRate));

  let voStereo: [Float32Array, Float32Array] | null = null;
  let bgmStereo: [Float32Array, Float32Array] | null = null;

  if (voWavBuffer) {
    try {
      const voPcm = await decodeToPcm(voWavBuffer);
      voStereo = resampleToStereo(voPcm, sampleRate, totalSamples);
    } catch (err) {
      console.warn('[Renderer] Failed to decode VO audio:', err);
    }
  }

  if (bgmBase64Wav && bgmVolume > 0.001) {
    try {
      const bgmRaw = base64ToArrayBuffer(bgmBase64Wav);
      const bgmPcm = await decodeToPcm(bgmRaw);
      bgmStereo = resampleToStereo(bgmPcm, sampleRate, totalSamples);
      // Tame spiky percussion/noise transients before mixing
      tameBgmTransients(bgmStereo[0], bgmStereo[1], sampleRate);
    } catch (err) {
      console.warn('[Renderer] Failed to decode scene renderAudioMixWav:', err);
    }
  }

  if (!voStereo && !bgmStereo) return null;

  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);

  const voGain = 1.0;
  // When VO is present, scale BGM cleanly with user's slider (default 0.35)
  const effectiveBgmGain = voStereo ? bgmVolume : Math.min(0.9, bgmVolume * 2.2);

  for (let i = 0; i < totalSamples; i++) {
    let l = 0;
    let r = 0;
    if (voStereo) {
      l += voStereo[0][i] * voGain;
      r += voStereo[1][i] * voGain;
    }
    if (bgmStereo) {
      l += bgmStereo[0][i] * effectiveBgmGain;
      r += bgmStereo[1][i] * effectiveBgmGain;
    }
    // Brickwall soft limiter at -1.2 dBTP (0.87) — zero AAC clipping!
    outL[i] = applySoftLimiter(l, 0.72, 0.87);
    outR[i] = applySoftLimiter(r, 0.72, 0.87);
  }

  return createStereoAudioBuffer(outL, outR, sampleRate);
}

async function pickSupportedH264Config(
  width: number,
  height: number,
  fps: RenderFps,
  bitrate: number
): Promise<VideoEncoderConfig | null> {
  const candidates = [
    'avc1.640028', // High Profile Level 4.0 (PRD primary)
    'avc1.4d002a', // Main Profile Level 4.2
    'avc1.420028', // Baseline Level 4.0
    'avc1.42001f', // Baseline Level 3.1
  ];

  for (const codec of candidates) {
    const config: VideoEncoderConfig = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
      hardwareAcceleration: 'prefer-hardware',
      avc: { format: 'avc' },
    };
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) return config;
    } catch {
      // try next codec
    }
  }

  return null;
}

export interface RenderJobOptions {
  iframe: HTMLIFrameElement;
  sceneName: string;
  aspect: ConcreteAspect;
  quality: RenderQuality;
  fps: RenderFps;
  durationSec: number;
  voWavBuffer: ArrayBuffer | null;
  includeSceneAudioMix: boolean;
  bgmVolume?: number;
  forceWasmAac?: boolean;
  signal: AbortSignal;
  onProgress: (p: RenderProgress) => void;
}

let aacFallbackRegistered = false;

/**
 * Extracts fallback audio buffer from any <audio> element present inside the scene iframe
 * (catches scenes whose preview plays audio via <audio src="..."> even if filename wasn't vo.wav).
 */
async function extractAudioFromIframeDom(doc: Document): Promise<ArrayBuffer | null> {
  const audioEls = Array.from(doc.querySelectorAll('audio'));
  for (const el of audioEls) {
    const src = el.currentSrc || el.getAttribute('src') || el.querySelector('source')?.getAttribute('src');
    if (!src) continue;
    try {
      const resolved = new URL(src, doc.baseURI).href;
      const res = await fetch(resolved);
      if (res.ok) {
        const buf = await res.arrayBuffer();
        if (buf.byteLength > 100) return buf;
      }
    } catch {
      // try next audio element
    }
  }
  return null;
}

/**
 * Deterministic GPU MP4 Renderer using Mediabunny (WebCodecs H.264 + Native/WASM AAC-LC)
 * so Safari iOS 16.4–18.x (which lacks WebCodecs AudioEncoder) STILL produces MP4 with full AAC audio!
 */
export async function renderSceneToMp4(
  options: RenderJobOptions
): Promise<RenderOutput> {
  const {
    iframe,
    sceneName,
    aspect,
    quality,
    fps,
    durationSec,
    voWavBuffer,
    includeSceneAudioMix,
    bgmVolume = 0.35,
    forceWasmAac = false,
    signal,
    onProgress,
  } = options;

  const inspection = inspectSceneIframe(iframe, durationSec);
  if (!inspection.controller || !iframe.contentDocument) {
    throw new Error(
      'Scene belum siap atau tidak mengekspos window.__stage / window.__director.'
    );
  }

  const ctrl = inspection.controller;
  const doc = iframe.contentDocument;
  const { width, height } = getTargetDimensions(aspect, quality);
  const totalFrames = Math.max(1, Math.round(durationSec * fps));
  const startWall = performance.now();

  // Acquire Screen Wake Lock to prevent mobile screen sleep during render
  let wakeLock: WakeLockSentinel | null = null;
  let wakeLockActive = false;
  try {
    if ('wakeLock' in navigator && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLockActive = true;
    }
  } catch {
    wakeLockActive = false;
  }

  const support = checkWebCodecsSupport();
  const targetBitrate = quality === '1080p' ? 8_000_000 : 4_200_000;
  const h264Config = support.videoEncoder
    ? await pickSupportedH264Config(width, height, fps, targetBitrate)
    : null;

  const useWebCodecs = Boolean(h264Config);
  const engine: 'webcodecs' | 'mediarecorder' = useWebCodecs
    ? 'webcodecs'
    : 'mediarecorder';

  const emitProgress = (
    phase: RenderProgress['phase'],
    currentFrame: number,
    detail: string
  ) => {
    const elapsedSec = (performance.now() - startWall) / 1000;
    const fpsActual =
      currentFrame > 0 && elapsedSec > 0.1 ? currentFrame / elapsedSec : 0;
    const remaining = Math.max(0, totalFrames - currentFrame);
    const etaSec = fpsActual > 0.5 ? remaining / fpsActual : null;
    onProgress({
      phase,
      currentFrame,
      totalFrames,
      percent: Math.min(100, Math.round((currentFrame / totalFrames) * 100)),
      elapsedSec,
      etaSec,
      fpsActual,
      wakeLockActive,
      engine,
      detail,
    });
  };

  try {
    emitProgress('preparing', 0, 'Menyiapkan canvas & mematikan HUD...');
    ctrl.pause?.();
    ctrl.hideHud?.();

    // Also pause any <audio> tags playing inside the scene during offline capture
    doc.querySelectorAll('audio').forEach((a) => {
      try {
        a.pause();
      } catch {
        // ignore
      }
    });

    // Prepare VO buffer (fallback to <audio> inside iframe DOM if no VO passed)
    let resolvedVoBuffer = voWavBuffer;
    if (!resolvedVoBuffer) {
      resolvedVoBuffer = await extractAudioFromIframeDom(doc);
    }

    // Prepare optional scene BGM/SFX from renderAudioMixWav()
    let bgmBase64: string | null = null;
    if (includeSceneAudioMix && ctrl.renderAudioMixWav) {
      emitProgress('audio', 0, 'Merender audio BGM/SFX dari scene...');
      try {
        bgmBase64 = await ctrl.renderAudioMixWav();
      } catch (err) {
        console.warn('[Renderer] renderAudioMixWav error:', err);
      }
    }

    if (signal.aborted) throw new DOMException('Render dibatalkan.', 'AbortError');

    emitProgress('audio', 0, 'Mastering & soft-limiter audio 48 kHz stereo...');
    const mixedAudio = await buildMixedAudioBuffer({
      durationSec,
      voWavBuffer: resolvedVoBuffer,
      bgmBase64Wav: bgmBase64,
      bgmVolume: includeSceneAudioMix ? bgmVolume : 0,
    });

    // Single reusable composite canvas (critical for Safari iOS memory safety)
    const compositeCanvas = document.createElement('canvas');
    compositeCanvas.width = width;
    compositeCanvas.height = height;
    const compositeCtx = compositeCanvas.getContext('2d', {
      alpha: false,
      willReadFrequently: false,
    });
    if (!compositeCtx) {
      throw new Error('Gagal membuat canvas komposit 2D.');
    }

    if (useWebCodecs && h264Config) {
      const {
        Output,
        Mp4OutputFormat,
        BufferTarget,
        CanvasSource,
        AudioBufferSource,
        canEncodeAudio,
      } = await import('mediabunny');

      // Check native WebCodecs AAC support; on Safari iOS 16.4–18.x where AudioEncoder
      // is unavailable (or when forceWasmAac is enabled), register WASM AAC-LC encoder!
      let hasAudioTrack = false;
      let usingWasmAac = false;
      if (mixedAudio) {
        const nativeAacOk = forceWasmAac
          ? false
          : await canEncodeAudio('aac', {
              sampleRate: 48000,
              numberOfChannels: 2,
              bitrate: 160_000,
            }).catch(() => false);

        if (nativeAacOk) {
          hasAudioTrack = true;
        } else {
          emitProgress(
            'audio',
            0,
            'Menyiapkan encoder AAC Safari iOS (WASM)...'
          );
          if (!aacFallbackRegistered) {
            const { registerAacEncoder } = await import(
              '@mediabunny/aac-encoder'
            );
            registerAacEncoder();
            aacFallbackRegistered = true;
          }
          const wasmAacOk = await canEncodeAudio('aac', {
            sampleRate: 48000,
            numberOfChannels: 2,
            bitrate: 160_000,
          }).catch(() => false);
          hasAudioTrack = wasmAacOk;
          usingWasmAac = wasmAacOk;
        }
      }

      const target = new BufferTarget();
      const output = new Output({
        format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
        target,
      });

      const videoSource = new CanvasSource(compositeCanvas, {
        codec: 'avc',
        bitrate: targetBitrate,
        keyFrameInterval: 2,
        hardwareAcceleration: 'prefer-hardware',
        fullCodecString: h264Config.codec,
      });
      output.addVideoTrack(videoSource, { frameRate: fps });

      let audioSource: InstanceType<typeof AudioBufferSource> | null = null;
      if (hasAudioTrack && mixedAudio) {
        audioSource = new AudioBufferSource({
          codec: 'aac',
          bitrate: 160_000,
        });
        output.addAudioTrack(audioSource);
      }

      await output.start();

      // Encode audio track first (fast offline encode) so Safari iOS finishes audio cleanly
      if (audioSource && mixedAudio) {
        emitProgress(
          'audio',
          0,
          usingWasmAac
            ? 'Encoding audio AAC 48 kHz (Safari iOS WASM)...'
            : 'Encoding audio AAC 48 kHz...'
        );
        await audioSource.add(mixedAudio);
        audioSource.close();
      }

      const frameDurationSec = 1 / fps;
      const keyFrameIntervalFrames = fps * 2;

      for (let f = 0; f < totalFrames; f++) {
        if (signal.aborted) {
          await output.cancel().catch(() => {});
          throw new DOMException('Render dibatalkan.', 'AbortError');
        }

        const sec = f / fps;
        await ctrl.seek(sec);
        // Let WebGL/2D canvas flush drawing commands
        await nextFrameTick();

        compositeLayersOnto(doc, compositeCtx, width, height);

        await videoSource.add(sec, frameDurationSec, {
          keyFrame: f % keyFrameIntervalFrames === 0,
        });

        if (f % 3 === 0 || f === totalFrames - 1) {
          emitProgress(
            'encoding',
            f + 1,
            `Encoding GPU H.264${hasAudioTrack ? ' + AAC' : ''} (${width}×${height} @ ${fps} fps)`
          );
        }
      }

      emitProgress('muxing', totalFrames, 'Menyusun container MP4 (fastStart)...');
      videoSource.close();
      await output.finalize();

      if (!target.buffer) {
        throw new Error('Buffer MP4 kosong setelah finalize.');
      }

      const blob = new Blob([target.buffer], { type: 'video/mp4' });
      const url = URL.createObjectURL(blob);
      const safeName =
        sceneName.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') ||
        'alvvane-stage';
      const renderElapsedSec = (performance.now() - startWall) / 1000;

      emitProgress('done', totalFrames, 'Render selesai!');

      return {
        blob,
        url,
        fileName: `${safeName}-${quality}.mp4`,
        mimeType: 'video/mp4',
        sizeBytes: blob.size,
        durationSec,
        renderElapsedSec,
        width,
        height,
        fps,
        engine: 'webcodecs',
        hasAudio: hasAudioTrack,
        audioEncoderKind: hasAudioTrack
          ? usingWasmAac
            ? 'wasm'
            : 'native'
          : 'none',
      };
    }

    // Fallback for browsers without WebCodecs VideoEncoder: canvas.captureStream + Audio + MediaRecorder
    emitProgress(
      'encoding',
      0,
      'WebCodecs tidak tersedia — memakai fallback MediaRecorder...'
    );

    const videoStream = compositeCanvas.captureStream(fps);
    const tracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];
    let mrAudioCtx: AudioContext | null = null;
    let mrAudioSource: AudioBufferSourceNode | null = null;
    let mrHasAudio = false;

    if (mixedAudio) {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        mrAudioCtx = new AudioCtx();
        if (mrAudioCtx.state === 'suspended') {
          await mrAudioCtx.resume().catch(() => {});
        }
        const dest = mrAudioCtx.createMediaStreamDestination();
        mrAudioSource = mrAudioCtx.createBufferSource();
        mrAudioSource.buffer = mixedAudio;
        mrAudioSource.connect(dest);
        tracks.push(...dest.stream.getAudioTracks());
        mrHasAudio = dest.stream.getAudioTracks().length > 0;
      } catch (err) {
        console.warn('[Renderer] MediaRecorder audio attach failed:', err);
      }
    }

    const combinedStream = new MediaStream(tracks);
    const mimeCandidates = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm',
    ];
    const mimeType =
      mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ??
      'video/webm';

    const chunks: BlobPart[] = [];
    const recorder = new MediaRecorder(combinedStream, {
      mimeType,
      videoBitsPerSecond: targetBitrate,
    });
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };

    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });

    recorder.start();
    mrAudioSource?.start(0);
    const frameIntervalMs = 1000 / fps;

    for (let f = 0; f < totalFrames; f++) {
      if (signal.aborted) {
        try {
          mrAudioSource?.stop();
        } catch {
          // ignore
        }
        recorder.stop();
        await mrAudioCtx?.close().catch(() => {});
        throw new DOMException('Render dibatalkan.', 'AbortError');
      }
      const frameStart = performance.now();
      await ctrl.seek(f / fps);
      await nextFrameTick();
      compositeLayersOnto(doc, compositeCtx, width, height);

      if (f % 3 === 0 || f === totalFrames - 1) {
        emitProgress(
          'encoding',
          f + 1,
          `Fallback MediaRecorder (${width}×${height} @ ${fps} fps)`
        );
      }
      const spent = performance.now() - frameStart;
      if (spent < frameIntervalMs) {
        await new Promise((r) => setTimeout(r, frameIntervalMs - spent));
      }
    }

    emitProgress('muxing', totalFrames, 'Menyelesaikan video...');
    try {
      mrAudioSource?.stop();
    } catch {
      // ignore
    }
    recorder.stop();
    await stopped;
    await mrAudioCtx?.close().catch(() => {});

    const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
    const blob = new Blob(chunks, { type: mimeType });
    const url = URL.createObjectURL(blob);
    const safeName =
      sceneName.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') ||
      'alvvane-stage';
    const renderElapsedSec = (performance.now() - startWall) / 1000;

    emitProgress('done', totalFrames, 'Render selesai!');

    return {
      blob,
      url,
      fileName: `${safeName}-${quality}.${ext}`,
      mimeType,
      sizeBytes: blob.size,
      durationSec,
      renderElapsedSec,
      width,
      height,
      fps,
      engine: 'mediarecorder',
      hasAudio: mrHasAudio,
    };
  } finally {
    ctrl.showHud?.();
    if (wakeLock) {
      await wakeLock.release().catch(() => {});
    }
  }
}
