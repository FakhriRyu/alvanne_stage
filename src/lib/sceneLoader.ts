import type { LoadedScene } from '../types/stage';
import {
  mountVirtualStage,
  normalizeRelativePath,
  type VirtualFileEntry,
} from './virtualStage';

/**
 * Loads a scene strictly from a .zip file (extracted client-side via fflate).
 */
export async function loadSceneFromZipFile(file: File): Promise<LoadedScene> {
  if (!file.name.toLowerCase().endsWith('.zip')) {
    throw new Error('Hanya menerima file .zip.');
  }

  const { unzipSync } = await import('fflate');
  const buf = new Uint8Array(await file.arrayBuffer());
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(buf);
  } catch {
    throw new Error('File .zip tidak valid atau rusak.');
  }

  const rawPaths = Object.keys(unzipped).filter(
    (p) => !p.endsWith('/') && !p.startsWith('__MACOSX/') && !p.includes('/.DS_Store')
  );

  // Locate index.html (prefer shallowest path)
  const indexCandidates = rawPaths
    .filter((p) => p === 'index.html' || p.endsWith('/index.html'))
    .sort((a, b) => a.split('/').length - b.split('/').length);

  if (indexCandidates.length === 0) {
    throw new Error('File .zip tidak mengandung index.html.');
  }

  const indexPath = indexCandidates[0];
  const basePrefix =
    indexPath === 'index.html'
      ? ''
      : indexPath.slice(0, -'index.html'.length);

  const entries: VirtualFileEntry[] = [];
  for (const fullPath of rawPaths) {
    if (basePrefix && !fullPath.startsWith(basePrefix)) continue;
    const relPath = basePrefix ? fullPath.slice(basePrefix.length) : fullPath;
    if (!relPath) continue;
    entries.push({ path: relPath, data: unzipped[fullPath] });
  }

  return finalizeVirtualScene({
    name: file.name.replace(/\.zip$/i, ''),
    sourceType: 'zip',
    sourceLabel: file.name,
    entries,
  });
}

/**
 * Mounts VirtualFileEntry[] into the virtual SW stage and extracts caption.txt + scene VO audio.
 */
export async function finalizeVirtualScene(params: {
  name: string;
  sourceType: LoadedScene['sourceType'];
  sourceLabel: string;
  entries: VirtualFileEntry[];
}): Promise<LoadedScene> {
  const sessionId = `stg-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`;

  const entryUrl = await mountVirtualStage(sessionId, params.entries);

  let captionText: string | null = null;
  let sceneAudioPath: string | null = null;
  let sceneAudioBuffer: ArrayBuffer | null = null;

  const toArrayBuffer = (data: VirtualFileEntry['data']): ArrayBuffer | null => {
    if (data instanceof ArrayBuffer) return data.slice(0);
    if (data instanceof Uint8Array) {
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      return copy.buffer;
    }
    return null;
  };

  const audioCandidates: Array<{ entry: VirtualFileEntry; score: number; size: number }> = [];

  for (const e of params.entries) {
    const lower = normalizeRelativePath(e.path).toLowerCase();
    const fileName = lower.split('/').pop() || '';
    if (lower === 'caption.txt' || lower.endsWith('/caption.txt')) {
      captionText =
        typeof e.data === 'string'
          ? e.data
          : new TextDecoder().decode(
              e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data)
            );
    }
    if (/\.(wav|mp3|m4a|ogg|aac)$/i.test(fileName)) {
      const size =
        e.data instanceof ArrayBuffer
          ? e.data.byteLength
          : e.data instanceof Uint8Array
            ? e.data.byteLength
            : 0;
      let score = 1;
      if (/^(?:vo|voice|voiceover|narasi|narration|speech)/.test(fileName)) {
        score = 3;
      } else if (/(?:vo|voice|narasi|narration|audio|bgm|music)/.test(fileName)) {
        score = 2;
      }
      audioCandidates.push({ entry: e, score, size });
    }
  }

  if (audioCandidates.length > 0) {
    // Prefer explicit VO names, then largest audio file in the scene folder
    audioCandidates.sort((a, b) => b.score - a.score || b.size - a.size);
    const best = audioCandidates[0].entry;
    sceneAudioPath = best.path;
    sceneAudioBuffer = toArrayBuffer(best.data);
  }

  return {
    sessionId,
    name: params.name,
    sourceType: params.sourceType,
    sourceLabel: params.sourceLabel,
    entryUrl,
    files: params.entries.map((e) => normalizeRelativePath(e.path)).sort(),
    captionText: captionText?.trim() || null,
    sceneAudioPath,
    sceneAudioBuffer,
    loadedAt: Date.now(),
  };
}
