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

/**
 * Mixes Voiceover + optional scene BGM/SFX (renderAudioMixWav) into a single
 * 48 kHz stereo AudioBuffer using OfflineAudioContext.
 */
async function buildMixedAudioBuffer(params: {
  durationSec: number;
  voWavBuffer: ArrayBuffer | null;
  bgmBase64Wav: string | null;
}): Promise<AudioBuffer | null> {
  const { durationSec, voWavBuffer, bgmBase64Wav } = params;
  if (!voWavBuffer && !bgmBase64Wav) return null;

  const sampleRate = 48000;
  const totalSamples = Math.max(1, Math.ceil(durationSec * sampleRate));

  const decodedSources: Array<{ buffer: AudioBuffer; gain: number }> = [];

  if (voWavBuffer) {
    try {
      const voBuf = await decodeAudioArrayBuffer(voWavBuffer);
      decodedSources.push({ buffer: voBuf, gain: 1.0 });
    } catch (err) {
      console.warn('[Renderer] Failed to decode VO audio:', err);
    }
  }

  if (bgmBase64Wav) {
    try {
      const bgmRaw = base64ToArrayBuffer(bgmBase64Wav);
      const bgmBuf = await decodeAudioArrayBuffer(bgmRaw);
      // Slight headroom if VO is also mixed
      decodedSources.push({
        buffer: bgmBuf,
        gain: decodedSources.length > 0 ? 0.55 : 0.9,
      });
    } catch (err) {
      console.warn('[Renderer] Failed to decode scene renderAudioMixWav:', err);
    }
  }

  if (decodedSources.length === 0) return null;

  const OfflineCtx =
    window.OfflineAudioContext ||
    (
      window as unknown as {
        webkitOfflineAudioContext: typeof OfflineAudioContext;
      }
    ).webkitOfflineAudioContext;

  const offline = new OfflineCtx(2, totalSamples, sampleRate);

  for (const src of decodedSources) {
    const node = offline.createBufferSource();
    node.buffer = src.buffer;
    const gain = offline.createGain();
    gain.gain.value = src.gain;
    node.connect(gain);
    gain.connect(offline.destination);
    node.start(0);
  }

  return await offline.startRendering();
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
  signal: AbortSignal;
  onProgress: (p: RenderProgress) => void;
}

/**
 * Deterministic GPU MP4 Renderer using WebCodecs + mp4-muxer (with automatic MediaRecorder fallback).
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

    // Prepare mixed audio (VO + BGM/SFX from renderAudioMixWav)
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

    emitProgress('audio', 0, 'Menggabungkan track audio 48 kHz stereo...');
    const mixedAudio = await buildMixedAudioBuffer({
      durationSec,
      voWavBuffer,
      bgmBase64Wav: bgmBase64,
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
      const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');

      // Check AAC AudioEncoder support
      let canEncodeAac = false;
      if (mixedAudio && support.audioEncoder) {
        try {
          const aacSupport = await AudioEncoder.isConfigSupported({
            codec: 'mp4a.40.2',
            sampleRate: 48000,
            numberOfChannels: 2,
            bitrate: 160_000,
          });
          canEncodeAac = Boolean(aacSupport.supported);
        } catch {
          canEncodeAac = false;
        }
      }

      const target = new ArrayBufferTarget();
      const muxer = new Muxer({
        target,
        video: {
          codec: 'avc',
          width,
          height,
          frameRate: fps,
        },
        audio: canEncodeAac
          ? {
              codec: 'aac',
              sampleRate: 48000,
              numberOfChannels: 2,
            }
          : undefined,
        fastStart: 'in-memory',
        firstTimestampBehavior: 'offset',
      });

      let encoderError: Error | null = null;

      const videoEncoder = new VideoEncoder({
        output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        error: (err) => {
          encoderError = err instanceof Error ? err : new Error(String(err));
        },
      });
      videoEncoder.configure(h264Config);

      let audioEncoder: AudioEncoder | null = null;
      if (canEncodeAac && mixedAudio) {
        audioEncoder = new AudioEncoder({
          output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
          error: (err) => {
            console.warn('[Renderer] AudioEncoder error:', err);
          },
        });
        audioEncoder.configure({
          codec: 'mp4a.40.2',
          sampleRate: 48000,
          numberOfChannels: 2,
          bitrate: 160_000,
        });

        // Encode 48 kHz stereo planar PCM in 1024-sample AAC frames
        const ch0 = mixedAudio.getChannelData(0);
        const ch1 =
          mixedAudio.numberOfChannels > 1
            ? mixedAudio.getChannelData(1)
            : ch0;
        const frameChunkSize = 4096;
        for (let offset = 0; offset < mixedAudio.length; offset += frameChunkSize) {
          if (signal.aborted) {
            throw new DOMException('Render dibatalkan.', 'AbortError');
          }
          const len = Math.min(frameChunkSize, mixedAudio.length - offset);
          const planar = new Float32Array(len * 2);
          planar.set(ch0.subarray(offset, offset + len), 0);
          planar.set(ch1.subarray(offset, offset + len), len);

          const audioData = new AudioData({
            format: 'f32-planar',
            sampleRate: 48000,
            numberOfFrames: len,
            numberOfChannels: 2,
            timestamp: Math.round((offset / 48000) * 1_000_000),
            data: planar,
          });
          audioEncoder.encode(audioData);
          audioData.close();
        }
      }

      const frameDurationUs = Math.round(1_000_000 / fps);
      const keyFrameInterval = fps * 2;

      for (let f = 0; f < totalFrames; f++) {
        if (signal.aborted) {
          videoEncoder.close();
          audioEncoder?.close();
          throw new DOMException('Render dibatalkan.', 'AbortError');
        }
        if (encoderError) throw encoderError;

        const sec = f / fps;
        await ctrl.seek(sec);
        // Let WebGL/2D canvas flush drawing commands
        await nextFrameTick();

        compositeLayersOnto(doc, compositeCtx, width, height);

        // Apply backpressure so mobile GPU queue stays small (prevents Safari OOM)
        while (videoEncoder.encodeQueueSize > 6) {
          await new Promise((r) => setTimeout(r, 8));
        }

        const frame = new VideoFrame(compositeCanvas, {
          timestamp: f * frameDurationUs,
          duration: frameDurationUs,
        });
        videoEncoder.encode(frame, { keyFrame: f % keyFrameInterval === 0 });
        frame.close();

        if (f % 3 === 0 || f === totalFrames - 1) {
          emitProgress(
            'encoding',
            f + 1,
            `Encoding GPU H.264 (${width}×${height} @ ${fps} fps)`
          );
        }
      }

      emitProgress('muxing', totalFrames, 'Menyusun container MP4 (fastStart)...');
      await videoEncoder.flush();
      videoEncoder.close();
      if (audioEncoder) {
        await audioEncoder.flush();
        audioEncoder.close();
      }
      muxer.finalize();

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
        hasAudio: canEncodeAac,
      };
    }

    // Fallback for browsers without WebCodecs VideoEncoder: canvas.captureStream + MediaRecorder
    emitProgress(
      'encoding',
      0,
      'WebCodecs tidak tersedia — memakai fallback MediaRecorder...'
    );

    const stream = compositeCanvas.captureStream(fps);
    const mimeCandidates = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm',
    ];
    const mimeType =
      mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ??
      'video/webm';

    const chunks: BlobPart[] = [];
    const recorder = new MediaRecorder(stream, {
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
    const frameIntervalMs = 1000 / fps;

    for (let f = 0; f < totalFrames; f++) {
      if (signal.aborted) {
        recorder.stop();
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
    recorder.stop();
    await stopped;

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
      hasAudio: false,
    };
  } finally {
    ctrl.showHud?.();
    if (wakeLock) {
      await wakeLock.release().catch(() => {});
    }
  }
}
