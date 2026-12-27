export type ActiveTab = 'audio' | 'preview' | 'render';

export type AspectPreset = 'auto' | '9:16' | '16:9' | '1:1';
export type ConcreteAspect = '9:16' | '16:9' | '1:1';

export type RenderQuality = '1080p' | '720p';
export type RenderFps = 25 | 30;

export interface SpeechSegment {
  index: number;
  start: number;
  end: number;
  duration: number;
  pauseAfter: number;
  isDramaticPause: boolean;
}

export interface AudioPrepSettings {
  autoTrim: boolean;
  silenceThresholdDb: number;
  maxPauseSec: number;
  targetPauseSec: number;
  preserveDramaticPause: boolean;
  dramaticPauseSec: number;
}

export interface AudioPrepResult {
  id: string;
  fileName: string;
  createdAt: number;
  sampleRate: number;
  channels: number;
  originalDuration: number;
  trimmedDuration: number;
  savedSeconds: number;
  recommendedTotalDuration: number;
  segments: SpeechSegment[];
  originalPeaks: number[];
  trimmedPeaks: number[];
  wavBuffer: ArrayBuffer;
  zipBytes: Uint8Array;
  settings: AudioPrepSettings;
}

export interface CachedAudioEntry {
  id: string;
  fileName: string;
  createdAt: number;
  sampleRate: number;
  channels: number;
  originalDuration: number;
  trimmedDuration: number;
  savedSeconds: number;
  recommendedTotalDuration: number;
  segments: SpeechSegment[];
  originalPeaks: number[];
  trimmedPeaks: number[];
  wavBuffer: ArrayBuffer;
  settings: AudioPrepSettings;
}

export interface RepoRecord {
  id: string; // owner/repo
  owner: string;
  repo: string;
  branch: string;
  lastEpisodePath?: string;
  token?: string;
  updatedAt: number;
}

export interface EpisodeOption {
  path: string; // '' for root, or 'episodes/view-tower-bengkulu'
  label: string;
  fileCount: number;
  hasCaption: boolean;
  hasAudio: boolean;
}

export interface LoadedScene {
  sessionId: string;
  name: string;
  sourceType: 'github' | 'zip' | 'local' | 'demo';
  sourceLabel: string;
  entryUrl: string; // /virtual-stage/<sessionId>/index.html
  files: string[];
  captionText: string | null;
  sceneAudioPath: string | null;
  sceneAudioBuffer: ArrayBuffer | null;
  loadedAt: number;
  githubMeta?: {
    owner: string;
    repo: string;
    branch: string;
    episodePath: string;
    token?: string;
  };
}

export interface StageController {
  seek: (sec: number) => void | Promise<void>;
  play?: () => void;
  pause?: () => void;
  hideHud?: () => void;
  showHud?: () => void;
  getDuration?: () => number;
  renderAudioMixWav?: () => Promise<string>;
}

export interface SceneRuntimeError {
  id: string;
  timestamp: number;
  type: 'error' | 'unhandledrejection' | 'console' | 'contract';
  message: string;
  source?: string;
  line?: number;
  col?: number;
  stack?: string;
}

export interface QaFrame {
  timeSec: number;
  percent: number;
  dataUrl: string;
}

export interface RenderProgress {
  phase: 'preparing' | 'audio' | 'encoding' | 'muxing' | 'done' | 'error';
  currentFrame: number;
  totalFrames: number;
  percent: number;
  elapsedSec: number;
  etaSec: number | null;
  fpsActual: number;
  wakeLockActive: boolean;
  engine: 'webcodecs' | 'mediarecorder';
  detail: string;
}

export interface RenderOutput {
  blob: Blob;
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  renderElapsedSec: number;
  width: number;
  height: number;
  fps: RenderFps;
  engine: 'webcodecs' | 'mediarecorder';
  hasAudio: boolean;
  audioEncoderKind?: 'native' | 'wasm' | 'mediarecorder' | 'none';
}
