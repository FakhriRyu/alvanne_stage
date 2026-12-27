import type { EpisodeOption, LoadedScene } from '../types/stage';
import {
  mountVirtualStage,
  normalizeRelativePath,
  type VirtualFileEntry,
} from './virtualStage';

interface GitHubTreeItem {
  path: string;
  mode: string;
  type: 'blob' | 'tree';
  sha: string;
  size?: number;
}

export function parseGitHubRepoInput(raw: string): {
  owner: string;
  repo: string;
  branch?: string;
} | null {
  const trimmed = raw.trim().replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!trimmed) return null;

  // Match full URL: https://github.com/owner/repo(/tree/branch)
  const urlMatch = trimmed.match(
    /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)(?:\/tree\/([^/\s]+))?/i
  );
  if (urlMatch) {
    return {
      owner: urlMatch[1],
      repo: urlMatch[2],
      branch: urlMatch[3],
    };
  }

  // Match shorthand: owner/repo
  const shortMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (shortMatch) {
    return {
      owner: shortMatch[1],
      repo: shortMatch[2],
    };
  }

  return null;
}

function ghHeaders(token?: string): HeadersInit {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };
  if (token?.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

/**
 * Discovers default branch & all folders containing an index.html in a GitHub repository.
 */
export async function discoverGitHubEpisodes(
  owner: string,
  repo: string,
  branchInput?: string,
  token?: string
): Promise<{ branch: string; episodes: EpisodeOption[]; tree: GitHubTreeItem[] }> {
  let branch = branchInput?.trim();

  if (!branch) {
    const repoRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers: ghHeaders(token),
      cache: 'no-store',
    });
    if (!repoRes.ok) {
      if (repoRes.status === 404) {
        throw new Error(
          `Repo ${owner}/${repo} tidak ditemukan. Jika repo privat, isi Personal Access Token (opsional).`
        );
      }
      if (repoRes.status === 403) {
        throw new Error(
          'Rate limit GitHub API tercapai. Tambahkan GitHub Token (PAT) lokal agar batas meningkat.'
        );
      }
      throw new Error(`Gagal membuka repo GitHub (HTTP ${repoRes.status}).`);
    }
    const repoJson = (await repoRes.json()) as { default_branch?: string };
    branch = repoJson.default_branch || 'main';
  }

  const treeRes = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(
      branch
    )}?recursive=1`,
    {
      headers: ghHeaders(token),
      cache: 'no-store',
    }
  );
  if (!treeRes.ok) {
    throw new Error(
      `Gagal membaca struktur file branch "${branch}" (HTTP ${treeRes.status}).`
    );
  }

  const treeJson = (await treeRes.json()) as { tree?: GitHubTreeItem[] };
  const blobs = (treeJson.tree ?? []).filter((item) => item.type === 'blob');

  // Find every folder containing index.html
  const indexFiles = blobs.filter(
    (b) => b.path === 'index.html' || b.path.endsWith('/index.html')
  );

  const episodes: EpisodeOption[] = indexFiles.map((idxFile) => {
    const dir =
      idxFile.path === 'index.html'
        ? ''
        : idxFile.path.slice(0, -'/index.html'.length);
    const prefix = dir ? `${dir}/` : '';
    const folderBlobs = blobs.filter((b) =>
      dir ? b.path.startsWith(prefix) : true
    );
    const hasCaption = folderBlobs.some((b) =>
      b.path.toLowerCase().endsWith('caption.txt')
    );
    const hasAudio = folderBlobs.some((b) =>
      /\.(wav|mp3|m4a|ogg)$/i.test(b.path)
    );

    return {
      path: dir,
      label: dir || `${repo} (root)`,
      fileCount: folderBlobs.length,
      hasCaption,
      hasAudio,
    };
  });

  // Sort nested episode folders cleanly (deepest / latest-like alphabetical)
  episodes.sort((a, b) => {
    if (a.path === '' && b.path !== '') return 1;
    if (b.path === '' && a.path !== '') return -1;
    return a.label.localeCompare(b.label);
  });

  return { branch, episodes, tree: blobs };
}

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/\s/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/**
 * Fetches all files in a GitHub episode directory and mounts them on /virtual-stage/.
 */
export async function loadSceneFromGitHub(params: {
  owner: string;
  repo: string;
  branch: string;
  episodePath: string;
  token?: string;
  onProgress?: (loaded: number, total: number, currentFile: string) => void;
}): Promise<LoadedScene> {
  const { owner, repo, branch, episodePath, token, onProgress } = params;

  const { tree } = await discoverGitHubEpisodes(owner, repo, branch, token);
  const prefix = episodePath ? `${episodePath.replace(/\/+$/, '')}/` : '';
  const targetBlobs = tree.filter((b) => {
    if (b.type !== 'blob') return false;
    if (prefix) return b.path.startsWith(prefix);
    // For root projects, avoid pulling node_modules/.git/huge unrelated folders
    return !b.path.startsWith('.git/') && !b.path.startsWith('node_modules/');
  });

  if (!targetBlobs.some((b) => (prefix ? b.path === `${prefix}index.html` : b.path === 'index.html'))) {
    throw new Error('Folder yang dipilih tidak memiliki index.html.');
  }

  const entries: VirtualFileEntry[] = [];
  let loaded = 0;
  const total = targetBlobs.length;

  // Fetch with concurrency = 6 for snappy loading
  const queue = [...targetBlobs];
  const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) break;
      const relPath = prefix ? item.path.slice(prefix.length) : item.path;
      onProgress?.(loaded, total, relPath);

      let bytes: Uint8Array;
      if (token?.trim()) {
        // Use Git Blob API for private repos (CORS-safe with Bearer token)
        const blobRes = await fetch(
          `https://api.github.com/repos/${owner}/${repo}/git/blobs/${item.sha}`,
          { headers: ghHeaders(token), cache: 'no-store' }
        );
        if (!blobRes.ok) {
          throw new Error(`Gagal mengunduh ${relPath} (HTTP ${blobRes.status})`);
        }
        const blobJson = (await blobRes.json()) as { content?: string; encoding?: string };
        bytes = base64ToUint8Array(blobJson.content ?? '');
      } else {
        // Public repo: raw.githubusercontent.com directly
        const encodedPath = item.path
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/');
        const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(
          branch
        )}/${encodedPath}?cb=${Date.now()}`;
        const rawRes = await fetch(rawUrl, { cache: 'no-store' });
        if (!rawRes.ok) {
          throw new Error(`Gagal mengunduh ${relPath} (HTTP ${rawRes.status})`);
        }
        bytes = new Uint8Array(await rawRes.arrayBuffer());
      }

      entries.push({ path: relPath, data: bytes });
      loaded += 1;
      onProgress?.(loaded, total, relPath);
    }
  });

  await Promise.all(workers);

  const name = episodePath ? episodePath.split('/').pop() || episodePath : repo;
  return finalizeVirtualScene({
    name,
    sourceType: 'github',
    sourceLabel: `${owner}/${repo}${episodePath ? `/${episodePath}` : ''} (${branch})`,
    entries,
    githubMeta: { owner, repo, branch, episodePath, token },
  });
}

/**
 * Loads a scene from a .zip file (extracted client-side via lazy-loaded fflate).
 */
export async function loadSceneFromZipFile(file: File): Promise<LoadedScene> {
  const { unzipSync } = await import('fflate');
  const buf = new Uint8Array(await file.arrayBuffer());
  const unzipped = unzipSync(buf);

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
 * Loads a scene from local selected files (index.html + companion files or folder).
 */
export async function loadSceneFromLocalFiles(
  fileList: FileList | File[]
): Promise<LoadedScene> {
  const files = Array.from(fileList);
  if (files.length === 0) {
    throw new Error('Belum ada file yang dipilih.');
  }

  // If user selected a single .zip file, delegate to ZIP loader
  if (files.length === 1 && files[0].name.toLowerCase().endsWith('.zip')) {
    return loadSceneFromZipFile(files[0]);
  }

  // Normalize paths (use webkitRelativePath if folder upload)
  const withPaths = files.map((f) => {
    const rel =
      (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    return { file: f, path: normalizeRelativePath(rel) };
  });

  const indexEntry = withPaths
    .filter((x) => x.path === 'index.html' || x.path.endsWith('/index.html'))
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length)[0];

  if (!indexEntry) {
    throw new Error(
      'Tidak ditemukan index.html. Pilih index.html (bisa bersama aset/audio) atau file .zip.'
    );
  }

  const basePrefix =
    indexEntry.path === 'index.html'
      ? ''
      : indexEntry.path.slice(0, -'index.html'.length);

  const entries: VirtualFileEntry[] = [];
  for (const item of withPaths) {
    if (basePrefix && !item.path.startsWith(basePrefix)) continue;
    const relPath = basePrefix ? item.path.slice(basePrefix.length) : item.path;
    if (!relPath) continue;
    entries.push({
      path: relPath,
      data: await item.file.arrayBuffer(),
    });
  }

  const folderName = basePrefix
    ? basePrefix.replace(/\/+$/, '').split('/').pop() || 'local-scene'
    : 'local-scene';

  return finalizeVirtualScene({
    name: folderName,
    sourceType: 'local',
    sourceLabel: `${files.length} file lokal`,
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
  githubMeta?: LoadedScene['githubMeta'];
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
    githubMeta: params.githubMeta,
  };
}
