import type {
  AudioPrepResult,
  AudioPrepSettings,
  SpeechSegment,
} from '../types/stage';

export const DEFAULT_AUDIO_SETTINGS: AudioPrepSettings = {
  autoTrim: true,
  silenceThresholdDb: -38,
  maxPauseSec: 0.35,
  targetPauseSec: 0.2,
  preserveDramaticPause: true,
  dramaticPauseSec: 0.6,
};

interface RawInterval {
  startSample: number;
  endSample: number;
}

function getAudioContextClass(): typeof AudioContext {
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext
  );
}

export async function decodeAudioArrayBuffer(
  arrayBuffer: ArrayBuffer
): Promise<AudioBuffer> {
  // Slice so caller buffer stays intact (Safari detaches buffer on decode)
  const copy = arrayBuffer.slice(0);

  // OfflineAudioContext decodes cleanly on Safari iOS even outside a direct user gesture
  const OfflineCtx =
    window.OfflineAudioContext ||
    (
      window as unknown as {
        webkitOfflineAudioContext?: typeof OfflineAudioContext;
      }
    ).webkitOfflineAudioContext;

  if (OfflineCtx) {
    try {
      const offline = new OfflineCtx(2, 1, 48000);
      return await offline.decodeAudioData(copy);
    } catch {
      // Fall through to standard AudioContext below
    }
  }

  const Ctx = getAudioContextClass();
  const ctx = new Ctx();
  try {
    return await ctx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * Computes normalized peak array (0..1) for crisp waveform visualization.
 */
export function computeWaveformPeaks(
  samples: Float32Array,
  buckets = 96
): number[] {
  if (samples.length === 0) return new Array(buckets).fill(0);
  const blockSize = Math.max(1, Math.floor(samples.length / buckets));
  const peaks: number[] = [];
  let globalMax = 0.001;

  for (let i = 0; i < buckets; i++) {
    const start = i * blockSize;
    const end = Math.min(samples.length, start + blockSize);
    let maxVal = 0;
    for (let j = start; j < end; j++) {
      const v = Math.abs(samples[j]);
      if (v > maxVal) maxVal = v;
    }
    if (maxVal > globalMax) globalMax = maxVal;
    peaks.push(maxVal);
  }

  return peaks.map((p) => Math.min(1, p / globalMax));
}

/**
 * Mix multi-channel AudioBuffer into a mono Float32Array for RMS analysis.
 */
function downmixToMono(buffer: AudioBuffer): Float32Array {
  const length = buffer.length;
  const mono = new Float32Array(length);
  const numChannels = buffer.numberOfChannels;
  if (numChannels === 1) {
    mono.set(buffer.getChannelData(0));
    return mono;
  }
  for (let c = 0; c < numChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < length; i++) {
      mono[i] += data[i] / numChannels;
    }
  }
  return mono;
}

/**
 * 10ms RMS silence detection with speech interval merging & padding.
 */
function detectSpeechIntervals(
  mono: Float32Array,
  sampleRate: number,
  thresholdDb: number
): RawInterval[] {
  const winSamples = Math.max(1, Math.round(sampleRate * 0.01)); // 10ms window
  const totalWindows = Math.ceil(mono.length / winSamples);
  const thresholdAmp = Math.pow(10, thresholdDb / 20);

  const isActive = new Uint8Array(totalWindows);
  for (let w = 0; w < totalWindows; w++) {
    const start = w * winSamples;
    const end = Math.min(mono.length, start + winSamples);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = mono[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    if (rms >= thresholdAmp) {
      isActive[w] = 1;
    }
  }

  // Extract raw active intervals
  const raw: RawInterval[] = [];
  let inSpeech = false;
  let startWin = 0;
  for (let w = 0; w < totalWindows; w++) {
    if (isActive[w] && !inSpeech) {
      inSpeech = true;
      startWin = w;
    } else if (!isActive[w] && inSpeech) {
      inSpeech = false;
      raw.push({
        startSample: startWin * winSamples,
        endSample: Math.min(mono.length, w * winSamples),
      });
    }
  }
  if (inSpeech) {
    raw.push({
      startSample: startWin * winSamples,
      endSample: mono.length,
    });
  }

  if (raw.length === 0) {
    return [{ startSample: 0, endSample: mono.length }];
  }

  // Merge tiny internal silence dips (< 120ms) & filter micro-clicks (< 30ms)
  const minSpeechSamples = Math.round(sampleRate * 0.03);
  const mergeGapSamples = Math.round(sampleRate * 0.12);
  const padSamples = Math.round(sampleRate * 0.025);

  const merged: RawInterval[] = [];
  for (const iv of raw) {
    if (iv.endSample - iv.startSample < minSpeechSamples && raw.length > 1) {
      continue;
    }
    const padded: RawInterval = {
      startSample: Math.max(0, iv.startSample - padSamples),
      endSample: Math.min(mono.length, iv.endSample + padSamples),
    };
    const prev = merged[merged.length - 1];
    if (prev && padded.startSample - prev.endSample <= mergeGapSamples) {
      prev.endSample = Math.max(prev.endSample, padded.endSample);
    } else {
      merged.push(padded);
    }
  }

  return merged.length > 0
    ? merged
    : [{ startSample: 0, endSample: mono.length }];
}

/**
 * Encodes Float32 PCM channel arrays to standard 16-bit PCM WAV ArrayBuffer.
 */
export function encodePcmWav(
  channels: Float32Array[],
  sampleRate: number
): ArrayBuffer {
  const numChannels = channels.length;
  const numFrames = channels[0]?.length ?? 0;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // 16-bit
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]));
      const int16 = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(offset, int16, true);
      offset += 2;
    }
  }

  return buffer;
}

/**
 * Packages processed WAV + segments.json into vo-ready.zip using fflate.
 */
export async function buildVoReadyZip(
  wavBuffer: ArrayBuffer,
  meta: {
    fileName: string;
    sampleRate: number;
    channels: number;
    originalDuration: number;
    trimmedDuration: number;
    recommendedTotalDuration: number;
    segments: SpeechSegment[];
  }
): Promise<Uint8Array> {
  const { strToU8, zipSync } = await import('fflate');
  const segmentsPayload = {
    source: meta.fileName,
    audioFile: 'vo.wav',
    sampleRate: meta.sampleRate,
    channels: meta.channels,
    originalDuration: Number(meta.originalDuration.toFixed(3)),
    duration: Number(meta.trimmedDuration.toFixed(3)),
    recommendedTotalDuration: meta.recommendedTotalDuration,
    segmentCount: meta.segments.length,
    segments: meta.segments.map((s) => ({
      index: s.index,
      start: Number(s.start.toFixed(3)),
      end: Number(s.end.toFixed(3)),
      duration: Number(s.duration.toFixed(3)),
      pauseAfter: Number(s.pauseAfter.toFixed(3)),
      isDramaticPause: s.isDramaticPause,
    })),
  };

  const readme = [
    'Alvvane Stage — vo-ready.zip',
    '============================',
    `Source Audio      : ${meta.fileName}`,
    `Original Duration : ${meta.originalDuration.toFixed(2)}s`,
    `Trimmed Duration  : ${meta.trimmedDuration.toFixed(2)}s`,
    `Recommended TOTAL : ${meta.recommendedTotalDuration.toFixed(1)}s`,
    `Speech Segments   : ${meta.segments.length}`,
    '',
    'Unggah file zip ini langsung ke Antigravity Mobile + Alvvane Stage Skill.',
  ].join('\n');

  return zipSync(
    {
      'vo.wav': [new Uint8Array(wavBuffer), { level: 0 }],
      'segments.json': [strToU8(JSON.stringify(segmentsPayload, null, 2)), { level: 6 }],
      'README.txt': [strToU8(readme), { level: 6 }],
    },
    { level: 0 }
  );
}

/**
 * Main Audio Prep processor: decodes file, runs 10ms RMS silence detection,
 * compacts pauses (> 0.35s -> 0.20s, preserves 1 dramatic pause 0.60s),
 * encodes clean WAV, and zips vo-ready.zip.
 */
export async function processVoiceoverFile(
  file: File,
  settings: AudioPrepSettings = DEFAULT_AUDIO_SETTINGS
): Promise<AudioPrepResult> {
  const rawBuffer = await file.arrayBuffer();
  const audioBuffer = await decodeAudioArrayBuffer(rawBuffer);
  return await processDecodedAudioBuffer(audioBuffer, file.name, settings);
}

export async function processDecodedAudioBuffer(
  audioBuffer: AudioBuffer,
  fileName: string,
  settings: AudioPrepSettings = DEFAULT_AUDIO_SETTINGS
): Promise<AudioPrepResult> {
  const sampleRate = audioBuffer.sampleRate;
  const numChannels = Math.min(2, audioBuffer.numberOfChannels);
  const originalChannels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    originalChannels.push(audioBuffer.getChannelData(c));
  }
  const mono = downmixToMono(audioBuffer);
  const originalDuration = audioBuffer.duration;
  const originalPeaks = computeWaveformPeaks(mono, 96);

  const intervals = detectSpeechIntervals(
    mono,
    sampleRate,
    settings.silenceThresholdDb
  );

  // Pick 1 dramatic pause candidate (the longest mid-speech gap > maxPauseSec)
  let dramaticGapIndex = -1;
  if (settings.autoTrim && settings.preserveDramaticPause && intervals.length >= 3) {
    let maxGap = 0;
    for (let i = 0; i < intervals.length - 1; i++) {
      const gapSec =
        (intervals[i + 1].startSample - intervals[i].endSample) / sampleRate;
      if (gapSec > settings.maxPauseSec && gapSec > maxGap) {
        maxGap = gapSec;
        dramaticGapIndex = i;
      }
    }
  }

  let outChannels: Float32Array[];
  const segments: SpeechSegment[] = [];

  if (!settings.autoTrim) {
    outChannels = originalChannels.map((ch) => new Float32Array(ch));
    for (let i = 0; i < intervals.length; i++) {
      const start = intervals[i].startSample / sampleRate;
      const end = intervals[i].endSample / sampleRate;
      const nextStart =
        i < intervals.length - 1
          ? intervals[i + 1].startSample / sampleRate
          : originalDuration;
      segments.push({
        index: i + 1,
        start,
        end,
        duration: end - start,
        pauseAfter: Math.max(0, nextStart - end),
        isDramaticPause: false,
      });
    }
  } else {
    const leadPad = Math.round(sampleRate * 0.08);
    const tailPad = Math.round(sampleRate * 0.12);
    const fadeSamples = Math.min(
      Math.round(sampleRate * 0.005), // 5ms de-click ramp
      256
    );

    const gapSamplesList: number[] = [];
    for (let i = 0; i < intervals.length - 1; i++) {
      const origGapSec = Math.max(
        0,
        (intervals[i + 1].startSample - intervals[i].endSample) / sampleRate
      );
      let keptGapSec = origGapSec;
      if (origGapSec > settings.maxPauseSec) {
        keptGapSec =
          i === dramaticGapIndex
            ? settings.dramaticPauseSec
            : settings.targetPauseSec;
      }
      gapSamplesList.push(Math.round(keptGapSec * sampleRate));
    }

    let totalOutSamples = leadPad + tailPad;
    for (let i = 0; i < intervals.length; i++) {
      totalOutSamples += intervals[i].endSample - intervals[i].startSample;
      if (i < gapSamplesList.length) {
        totalOutSamples += gapSamplesList[i];
      }
    }

    outChannels = Array.from(
      { length: numChannels },
      () => new Float32Array(totalOutSamples)
    );

    let writeCursor = leadPad;
    for (let i = 0; i < intervals.length; i++) {
      const iv = intervals[i];
      const len = iv.endSample - iv.startSample;
      const segStartSec = writeCursor / sampleRate;

      for (let c = 0; c < numChannels; c++) {
        const src = originalChannels[c];
        const dst = outChannels[c];
        for (let s = 0; s < len; s++) {
          let gain = 1;
          if (s < fadeSamples) {
            gain = s / fadeSamples;
          } else if (s >= len - fadeSamples) {
            gain = (len - 1 - s) / fadeSamples;
          }
          dst[writeCursor + s] = src[iv.startSample + s] * gain;
        }
      }

      writeCursor += len;
      const segEndSec = writeCursor / sampleRate;
      const gapSamples = i < gapSamplesList.length ? gapSamplesList[i] : tailPad;
      const pauseAfterSec = gapSamples / sampleRate;

      segments.push({
        index: i + 1,
        start: segStartSec,
        end: segEndSec,
        duration: segEndSec - segStartSec,
        pauseAfter: pauseAfterSec,
        isDramaticPause: i === dramaticGapIndex,
      });

      if (i < gapSamplesList.length) {
        writeCursor += gapSamples;
      }
    }
  }

  const trimmedDuration = outChannels[0].length / sampleRate;
  const savedSeconds = Math.max(0, originalDuration - trimmedDuration);
  const recommendedTotalDuration = Number(
    Math.min(59.5, Math.ceil((trimmedDuration + 1.5) * 10) / 10).toFixed(1)
  );

  // Compute trimmed peaks from mono mix
  const trimmedMono =
    numChannels === 1
      ? outChannels[0]
      : outChannels[0].map((v, idx) => (v + outChannels[1][idx]) * 0.5);
  const trimmedPeaks = computeWaveformPeaks(trimmedMono, 96);

  const wavBuffer = encodePcmWav(outChannels, sampleRate);
  const zipBytes = await buildVoReadyZip(wavBuffer, {
    fileName,
    sampleRate,
    channels: numChannels,
    originalDuration,
    trimmedDuration,
    recommendedTotalDuration,
    segments,
  });

  return {
    id: `vo-${Date.now()}`,
    fileName,
    createdAt: Date.now(),
    sampleRate,
    channels: numChannels,
    originalDuration,
    trimmedDuration,
    savedSeconds,
    recommendedTotalDuration,
    segments,
    originalPeaks,
    trimmedPeaks,
    wavBuffer,
    zipBytes,
    settings,
  };
}

/**
 * Generates a realistic synthetic speech-cadence test WAV (with long pauses > 0.8s)
 * so users can test Tab 1 Audio Prep immediately with 1 click!
 */
export function generateSampleAiStudioWav(): File {
  const sampleRate = 44100;
  const durationSec = 10.5;
  const totalSamples = Math.round(sampleRate * durationSec);
  const mono = new Float32Array(totalSamples);

  // 4 speech bursts separated by long AI Studio pauses (0.9s, 1.45s dramatic, 0.85s)
  const phrases: Array<[number, number, number]> = [
    [0.65, 2.35, 195],
    [3.25, 4.85, 215],
    [6.3, 7.75, 185],
    [8.6, 9.75, 230],
  ];

  for (const [startSec, endSec, baseFreq] of phrases) {
    const startIdx = Math.round(startSec * sampleRate);
    const endIdx = Math.round(endSec * sampleRate);
    for (let i = startIdx; i < endIdx; i++) {
      const t = (i - startIdx) / sampleRate;
      const localLen = (endIdx - startIdx) / sampleRate;
      // Syllable-like amplitude envelope
      const syllable = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4.5 * t);
      const edgeFade = Math.min(1, t / 0.04, (localLen - t) / 0.04);
      const pitch = baseFreq + 22 * Math.sin(2 * Math.PI * 1.8 * t);
      const voice =
        0.5 * Math.sin(2 * Math.PI * pitch * t) +
        0.28 * Math.sin(2 * Math.PI * pitch * 2 * t) +
        0.12 * Math.sin(2 * Math.PI * pitch * 3 * t);
      mono[i] = voice * syllable * edgeFade * 0.42;
    }
  }

  const wavBuf = encodePcmWav([mono], sampleRate);
  return new File([wavBuf], 'sample-ai-studio-vo.wav', { type: 'audio/wav' });
}
