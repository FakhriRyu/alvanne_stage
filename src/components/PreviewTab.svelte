<script lang="ts">
  import Icon from './Icon.svelte';
  import type {
    AspectPreset,
    ConcreteAspect,
    EpisodeOption,
    LoadedScene,
    QaFrame,
    RepoRecord,
    SceneRuntimeError,
  } from '../types/stage';
  import {
    discoverGitHubEpisodes,
    loadSceneFromGitHub,
    loadSceneFromLocalFiles,
    parseGitHubRepoInput,
  } from '../lib/sceneLoader';
  import { createDemoScene } from '../lib/demoScene';
  import {
    captureQuickQaGrid,
    inspectSceneIframe,
    type StageInspection,
  } from '../lib/gpuRenderer';

  interface Props {
    loadedScene: LoadedScene | null;
    recentRepos: RepoRecord[];
    stageInspection: StageInspection | null;
    runtimeErrors: SceneRuntimeError[];
    aspectPreset: AspectPreset;
    effectiveAspect: ConcreteAspect;
    iframeEl: HTMLIFrameElement | null;
    onSceneLoaded: (scene: LoadedScene) => void;
    onRepoUsed: (record: RepoRecord) => void;
    onAspectChange: (preset: AspectPreset) => void;
    onClearErrors: () => void;
    onIframeLoad: () => void;
    onGoNext: () => void;
    notify: (msg: string) => void;
  }

  let {
    loadedScene,
    recentRepos,
    stageInspection,
    runtimeErrors,
    aspectPreset,
    effectiveAspect,
    iframeEl = $bindable(),
    onSceneLoaded,
    onRepoUsed,
    onAspectChange,
    onClearErrors,
    onIframeLoad,
    onGoNext,
    notify,
  }: Props = $props();

  let sourceMode = $state<'github' | 'local'>('github');

  // GitHub form state
  let repoInput = $state('');
  let branchInput = $state('');
  let tokenInput = $state('');
  let showTokenField = $state(false);
  let discovering = $state(false);
  let discoveredMeta = $state<{
    owner: string;
    repo: string;
    branch: string;
    episodes: EpisodeOption[];
  } | null>(null);

  // Loading state
  let loadingScene = $state(false);
  let loadingDetail = $state('');
  let loaderError = $state<string | null>(null);
  let dragActive = $state(false);
  let fileInputRef = $state<HTMLInputElement | null>(null);

  // Playback & QA Grid state
  let isPlaying = $state(false);
  let currentTime = $state(0);
  let hudHidden = $state(false);
  let qaFrames = $state<QaFrame[]>([]);
  let qaCapturing = $state(false);
  let showFileList = $state(false);
  let copiedError = $state(false);

  const durationSec = $derived(stageInspection?.durationSec ?? 10);

  // Reset QA grid & play state when scene session changes
  $effect(() => {
    loadedScene?.sessionId;
    qaFrames = [];
    isPlaying = false;
    currentTime = 0;
    hudHidden = false;
  });

  // Allow external quick repo selection from sidebar via custom event
  export function selectSavedRepo(rec: RepoRecord) {
    sourceMode = 'github';
    repoInput = `${rec.owner}/${rec.repo}`;
    branchInput = rec.branch;
    tokenInput = rec.token ?? '';
    if (rec.token) showTokenField = true;
    handleDiscoverRepo(rec.lastEpisodePath);
  }

  async function handleDiscoverRepo(autoOpenEpisode?: string) {
    const parsed = parseGitHubRepoInput(repoInput);
    if (!parsed) {
      loaderError =
        'Format repo tidak valid. Contoh: username/nama-repo atau link GitHub lengkap.';
      return;
    }

    discovering = true;
    loaderError = null;
    try {
      const { branch, episodes } = await discoverGitHubEpisodes(
        parsed.owner,
        parsed.repo,
        branchInput || parsed.branch,
        tokenInput || undefined
      );
      branchInput = branch;
      discoveredMeta = {
        owner: parsed.owner,
        repo: parsed.repo,
        branch,
        episodes,
      };

      onRepoUsed({
        id: `${parsed.owner}/${parsed.repo}`,
        owner: parsed.owner,
        repo: parsed.repo,
        branch,
        lastEpisodePath: autoOpenEpisode ?? episodes[0]?.path,
        token: tokenInput.trim() || undefined,
        updatedAt: Date.now(),
      });

      if (episodes.length === 0) {
        loaderError =
          'Tidak ditemukan file index.html di repo ini. Pastikan hasil dari Antigravity Mobile sudah di-push.';
      } else if (episodes.length === 1) {
        await handleLoadGitHubEpisode(episodes[0].path);
      } else if (
        autoOpenEpisode !== undefined &&
        episodes.some((e) => e.path === autoOpenEpisode)
      ) {
        await handleLoadGitHubEpisode(autoOpenEpisode);
      } else {
        notify(`Ditemukan ${episodes.length} folder episode di ${parsed.owner}/${parsed.repo}`);
      }
    } catch (err) {
      loaderError =
        err instanceof Error ? err.message : 'Gagal mengakses repositori GitHub.';
    } finally {
      discovering = false;
    }
  }

  async function handleLoadGitHubEpisode(episodePath: string) {
    if (!discoveredMeta) return;
    loadingScene = true;
    loadingDetail = 'Menghubungkan ke GitHub...';
    loaderError = null;
    onClearErrors();
    try {
      const scene = await loadSceneFromGitHub({
        owner: discoveredMeta.owner,
        repo: discoveredMeta.repo,
        branch: discoveredMeta.branch,
        episodePath,
        token: tokenInput.trim() || undefined,
        onProgress: (loaded, total, file) => {
          loadingDetail = `Mengunduh aset (${loaded}/${total}): ${file}`;
        },
      });
      onRepoUsed({
        id: `${discoveredMeta.owner}/${discoveredMeta.repo}`,
        owner: discoveredMeta.owner,
        repo: discoveredMeta.repo,
        branch: discoveredMeta.branch,
        lastEpisodePath: episodePath,
        token: tokenInput.trim() || undefined,
        updatedAt: Date.now(),
      });
      onSceneLoaded(scene);
      notify(`Scene "${scene.name}" dimuat via Virtual SW`);
    } catch (err) {
      loaderError =
        err instanceof Error ? err.message : 'Gagal memuat episode dari GitHub.';
    } finally {
      loadingScene = false;
      loadingDetail = '';
    }
  }

  async function handleReloadScene() {
    if (!loadedScene) return;
    if (loadedScene.githubMeta) {
      const meta = loadedScene.githubMeta;
      loadingScene = true;
      loadingDetail = 'Memuat ulang revisi terbaru dari GitHub...';
      loaderError = null;
      onClearErrors();
      try {
        const fresh = await loadSceneFromGitHub({
          ...meta,
          onProgress: (loaded, total, file) => {
            loadingDetail = `Reload (${loaded}/${total}): ${file}`;
          },
        });
        onSceneLoaded(fresh);
        notify('Revisi terbaru dari GitHub berhasil dimuat ulang!');
      } catch (err) {
        loaderError =
          err instanceof Error ? err.message : 'Gagal memuat ulang dari GitHub.';
      } finally {
        loadingScene = false;
        loadingDetail = '';
      }
      return;
    }

    // For local/demo scenes, reload iframe cleanly
    if (iframeEl) {
      onClearErrors();
      const base = loadedScene.entryUrl.split('?')[0];
      iframeEl.src = `${base}?t=${Date.now()}`;
      notify('Stage dimuat ulang');
    }
  }

  async function handleLocalFiles(files: FileList | File[] | null) {
    if (!files || files.length === 0) return;
    loadingScene = true;
    loadingDetail = 'Mengekstrak & mendaftarkan aset ke Virtual SW...';
    loaderError = null;
    onClearErrors();
    try {
      const scene = await loadSceneFromLocalFiles(files);
      onSceneLoaded(scene);
      notify(`Scene lokal "${scene.name}" siap di-preview`);
    } catch (err) {
      loaderError =
        err instanceof Error ? err.message : 'Gagal memuat file lokal / .zip.';
    } finally {
      loadingScene = false;
      loadingDetail = '';
    }
  }

  async function handleLoadDemo() {
    loadingScene = true;
    loadingDetail = 'Memuat Demo Scene 2D-in-3D...';
    loaderError = null;
    onClearErrors();
    try {
      const demo = await createDemoScene();
      onSceneLoaded(demo);
      notify('Demo Scene 2D-in-3D siap — coba Quick QA Grid atau Render MP4!');
    } catch (err) {
      loaderError =
        err instanceof Error ? err.message : 'Gagal memuat Demo Scene.';
    } finally {
      loadingScene = false;
      loadingDetail = '';
    }
  }

  function getCtrl() {
    return inspectSceneIframe(iframeEl, durationSec).controller;
  }

  function togglePlay() {
    const ctrl = getCtrl();
    if (!ctrl) return;
    if (isPlaying) {
      ctrl.pause?.();
      isPlaying = false;
    } else {
      ctrl.play?.();
      isPlaying = true;
    }
  }

  async function handleSeek(sec: number) {
    currentTime = sec;
    isPlaying = false;
    const ctrl = getCtrl();
    if (!ctrl) return;
    await ctrl.seek(sec);
  }

  function toggleHud() {
    const ctrl = getCtrl();
    if (!ctrl) return;
    if (hudHidden) {
      ctrl.showHud?.();
      hudHidden = false;
    } else {
      ctrl.hideHud?.();
      hudHidden = true;
    }
  }

  async function handleRunQaGrid() {
    if (!iframeEl) return;
    qaCapturing = true;
    try {
      const frames = await captureQuickQaGrid(
        iframeEl,
        durationSec,
        effectiveAspect,
        6
      );
      qaFrames = frames;
      notify('Quick QA Grid selesai (6 titik waktu)');
    } catch (err) {
      notify(
        err instanceof Error ? err.message : 'Gagal mengambil Quick QA Grid.'
      );
    } finally {
      qaCapturing = false;
    }
  }

  async function copyErrorForAntigravity() {
    if (runtimeErrors.length === 0) return;
    const lines = [
      `Halo Antigravity, tolong perbaiki error runtime pada scene "${loadedScene?.name ?? 'episode'}" (${loadedScene?.sourceLabel ?? 'stage'}):`,
      '',
      ...runtimeErrors.slice(0, 6).map((e, i) => {
        const loc = e.source
          ? ` [${e.source.split('/').pop()}:${e.line ?? 0}:${e.col ?? 0}]`
          : '';
        return `${i + 1}. (${e.type})${loc} ${e.message}${e.stack ? `\n   Stack: ${e.stack.slice(0, 320)}` : ''}`;
      }),
      '',
      'Pastikan scene mengekspos window.__stage atau window.__director dengan seek(sec), play(), hideHud(), dan #webgl-canvas tanpa error, lalu push ulang ke GitHub.',
    ].join('\n');

    try {
      await navigator.clipboard.writeText(lines);
      copiedError = true;
      notify('Prompt error tersalin — tinggal paste ke Antigravity Mobile!');
      setTimeout(() => (copiedError = false), 2200);
    } catch {
      notify('Gagal menyalin otomatis. Silakan salin manual dari kotak error.');
    }
  }

  function isActiveEpisode(epPath: string): boolean {
    if (!discoveredMeta || !loadedScene?.githubMeta) return false;
    return (
      loadedScene.githubMeta.owner === discoveredMeta.owner &&
      loadedScene.githubMeta.repo === discoveredMeta.repo &&
      loadedScene.githubMeta.episodePath === epPath
    );
  }

  const stageAspectStyle = $derived(
    effectiveAspect === '16:9'
      ? 'aspect-ratio: 16 / 9; max-width: 100%;'
      : effectiveAspect === '1:1'
        ? 'aspect-ratio: 1 / 1; max-width: 440px;'
        : 'aspect-ratio: 9 / 16; max-width: 340px;'
  );
</script>

<div class="mx-auto w-full max-w-[920px] px-4 sm:px-10 py-8 sm:py-12 pb-28 lg:pb-16">
  <!-- Notion Page Header -->
  <div class="mb-6 flex flex-wrap items-start justify-between gap-3">
    <div>
      <div class="mb-2 flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
        <span class="notion-pill pill-gray">Tahap 2 / 3</span>
        <span>Antigravity Mobile → Cek GPU Perangkat</span>
      </div>
      <h1 class="text-[28px] sm:text-[34px] font-bold tracking-[-0.025em] leading-tight text-[var(--text-primary)]">
        Load &amp; Preview
      </h1>
      <p class="mt-1.5 text-[14.5px] text-[var(--text-secondary)]">
        Muat folder animasi dari <strong>GitHub Repo</strong> atau <strong>ZIP / Lokal</strong> via same-origin Service Worker, cek hasil 60 fps &amp; Quick QA Grid (~3 detik).
      </p>
    </div>

    <button
      type="button"
      class="notion-btn"
      disabled={loadingScene}
      onclick={handleLoadDemo}
    >
      <Icon name="sparkles" size={14} />
      <span>Coba Demo Scene</span>
    </button>
  </div>

  <!-- Notion Source Switcher Bar -->
  <div class="mb-5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 sm:p-5">
    <div class="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
      <div class="flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-0.5 text-[13px]">
        <button
          type="button"
          onclick={() => (sourceMode = 'github')}
          class="inline-flex items-center gap-1.5 rounded px-3 py-1 font-medium transition-colors cursor-pointer {sourceMode === 'github'
            ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        >
          <Icon name="github" size={14} />
          <span>GitHub Repo</span>
        </button>
        <button
          type="button"
          onclick={() => (sourceMode = 'local')}
          class="inline-flex items-center gap-1.5 rounded px-3 py-1 font-medium transition-colors cursor-pointer {sourceMode === 'local'
            ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        >
          <Icon name="upload" size={14} />
          <span>Upload ZIP / File</span>
        </button>
      </div>

      {#if loadedScene}
        <button
          type="button"
          class="notion-btn"
          disabled={loadingScene}
          onclick={handleReloadScene}
        >
          <Icon name="refresh" size={14} />
          <span>Reload Revisi</span>
        </button>
      {/if}
    </div>

    {#if sourceMode === 'github'}
      <form
        onsubmit={(e) => {
          e.preventDefault();
          handleDiscoverRepo();
        }}
        class="space-y-3"
      >
        <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_130px_auto]">
          <input
            id="github-repo-input"
            name="githubRepo"
            type="text"
            class="notion-input font-mono-notion"
            placeholder="owner/repo atau https://github.com/owner/repo"
            bind:value={repoInput}
          />
          <input
            id="github-branch-input"
            name="githubBranch"
            type="text"
            class="notion-input font-mono-notion"
            placeholder="branch (auto)"
            bind:value={branchInput}
          />
          <button
            type="submit"
            class="notion-btn notion-btn-primary whitespace-nowrap"
            disabled={discovering || loadingScene || !repoInput.trim()}
          >
            <Icon name="folder" size={14} />
            <span>{discovering ? 'Membaca...' : 'Buka Repo'}</span>
          </button>
        </div>

        <!-- Optional Private Repo PAT toggle -->
        <div>
          <button
            type="button"
            onclick={() => (showTokenField = !showTokenField)}
            class="inline-flex items-center gap-1 text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Icon name={showTokenField ? 'chevron-down' : 'chevron-right'} size={13} />
            <Icon name="lock" size={12} />
            <span>Repo Privat? Tambah GitHub PAT (tersimpan lokal di perangkat)</span>
          </button>

          {#if showTokenField}
            <div class="mt-2">
              <input
                id="github-pat-input"
                name="githubPat"
                type="password"
                class="notion-input font-mono-notion"
                placeholder="ghp_... atau github_pat_... (hanya disimpan di IndexedDB lokal)"
                bind:value={tokenInput}
              />
            </div>
          {/if}
        </div>

        <!-- Quick Recent Repos -->
        {#if recentRepos.length > 0 && !discoveredMeta}
          <div class="flex flex-wrap items-center gap-1.5 pt-1 text-[12.5px]">
            <span class="text-[var(--text-muted)]">Terakhir dibuka:</span>
            {#each recentRepos.slice(0, 4) as rec (rec.id)}
              <button
                type="button"
                onclick={() => selectSavedRepo(rec)}
                class="notion-pill pill-gray hover:brightness-95 transition cursor-pointer"
              >
                <Icon name="github" size={11} />
                <span>{rec.owner}/{rec.repo}</span>
              </button>
            {/each}
          </div>
        {/if}
      </form>

      <!-- Notion Database Table of Discovered Episode Folders -->
      {#if discoveredMeta && discoveredMeta.episodes.length > 0}
        <div class="mt-4 overflow-x-auto rounded-[6px] border border-[var(--border-hairline)]">
          <table class="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr class="border-b border-[var(--border-hairline)] bg-[var(--bg-callout)] text-[var(--text-secondary)]">
                <th class="px-3 py-2 font-medium">Folder Episode ({discoveredMeta.owner}/{discoveredMeta.repo})</th>
                <th class="px-3 py-2 font-medium">File</th>
                <th class="px-3 py-2 font-medium">Deteksi</th>
                <th class="px-3 py-2 font-medium text-right">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {#each discoveredMeta.episodes as ep (ep.path)}
                <tr class="border-b border-[var(--border-hairline)] last:border-b-0 hover:bg-[var(--bg-hover)]">
                  <td class="px-3 py-2 font-medium">
                    <div class="flex items-center gap-2">
                      <Icon name="folder" size={14} class="text-[var(--text-muted)]" />
                      <span class="font-mono-notion text-[12.5px]">{ep.label}</span>
                      {#if isActiveEpisode(ep.path)}
                        <span class="notion-pill pill-green">Aktif</span>
                      {/if}
                    </div>
                  </td>
                  <td class="px-3 py-2 font-mono-notion text-[12px] text-[var(--text-secondary)]">
                    {ep.fileCount}
                  </td>
                  <td class="px-3 py-2">
                    <div class="flex flex-wrap gap-1">
                      <span class="notion-pill pill-gray">index.html</span>
                      {#if ep.hasAudio}
                        <span class="notion-pill pill-blue">Audio</span>
                      {/if}
                      {#if ep.hasCaption}
                        <span class="notion-pill pill-purple">caption.txt</span>
                      {/if}
                    </div>
                  </td>
                  <td class="px-3 py-2 text-right">
                    <button
                      type="button"
                      class="notion-btn py-1 min-h-[28px] text-[12.5px]"
                      disabled={loadingScene}
                      onclick={() => handleLoadGitHubEpisode(ep.path)}
                    >
                      {isActiveEpisode(ep.path) ? 'Muat Ulang' : 'Muat'}
                    </button>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    {:else}
      <!-- Local / ZIP Upload Zone -->
      <input
        bind:this={fileInputRef}
        type="file"
        multiple
        accept=".zip,.html,.js,.mjs,.css,.json,.png,.jpg,.jpeg,.webp,.wav,.mp3,.m4a,.txt"
        onchange={(e) => {
          const input = e.currentTarget as HTMLInputElement;
          handleLocalFiles(input.files);
          input.value = '';
        }}
        class="hidden"
      />

      <div
        role="button"
        tabindex="0"
        ondragover={(e) => {
          e.preventDefault();
          dragActive = true;
        }}
        ondragleave={() => (dragActive = false)}
        ondrop={(e) => {
          e.preventDefault();
          dragActive = false;
          handleLocalFiles(e.dataTransfer?.files ?? null);
        }}
        onclick={() => fileInputRef?.click()}
        onkeydown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInputRef?.click();
          }
        }}
        class="rounded-[8px] border border-dashed px-5 py-7 text-center transition-colors cursor-pointer {dragActive
          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
          : 'border-[var(--border-strong)] bg-[var(--bg-callout)] hover:bg-[var(--bg-hover)]'}"
      >
        <div class="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
          <Icon name="file-zip" size={17} />
        </div>
        <div class="text-[14px] font-medium text-[var(--text-primary)]">
          Drop atau pilih file <span class="font-mono-notion">.zip</span> atau <span class="font-mono-notion">index.html</span> + aset
        </div>
        <p class="mt-1 text-[12.5px] text-[var(--text-secondary)]">
          Semua aset relatif (<code class="font-mono-notion">./kit.js</code>, tekstur, audio) langsung disajikan pada same-origin <code class="font-mono-notion">/virtual-stage/*</code>.
        </p>
      </div>
    {/if}

    {#if loadingScene}
      <div class="mt-3 flex items-center gap-2 text-[13px] text-[var(--accent)]">
        <span class="inline-block h-2 w-2 rounded-full bg-[var(--accent)] animate-pulse"></span>
        <span>{loadingDetail || 'Memuat scene...'}</span>
      </div>
    {/if}

    {#if loaderError}
      <div class="notion-callout-red mt-3 flex items-start gap-2.5 text-[13px] text-[var(--pill-red-fg)]">
        <Icon name="alert" size={15} class="mt-0.5 shrink-0" />
        <span>{loaderError}</span>
      </div>
    {/if}
  </div>

  <!-- Zero-Edit Error Helper Callout (when AI-generated scene throws runtime JS errors) -->
  {#if runtimeErrors.length > 0}
    <div class="notion-callout-red mb-5">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="flex items-start gap-2.5">
          <Icon name="alert" size={17} class="mt-0.5 shrink-0 text-[var(--pill-red-fg)]" />
          <div>
            <div class="text-[14px] font-semibold text-[var(--pill-red-fg)]">
              Terdeteksi {runtimeErrors.length} Error di Kode Scene AI
            </div>
            <p class="mt-0.5 text-[12.5px] text-[var(--pill-red-fg)] opacity-90">
              Tidak perlu edit kode manual — salin laporan ini lalu paste langsung ke <strong>Antigravity Mobile</strong>.
            </p>
          </div>
        </div>

        <div class="flex items-center gap-1.5">
          <button
            type="button"
            class="notion-btn notion-btn-primary text-[12.5px]"
            onclick={copyErrorForAntigravity}
          >
            <Icon name={copiedError ? 'check' : 'copy'} size={13} />
            <span>{copiedError ? 'Tersalin!' : 'Copy Error untuk Antigravity'}</span>
          </button>
          <button
            type="button"
            class="notion-btn notion-btn-ghost text-[var(--pill-red-fg)]"
            onclick={onClearErrors}
            title="Bersihkan log error"
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      </div>

      <div class="mt-3 max-h-40 overflow-y-auto rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 font-mono-notion text-[11.5px] text-[var(--text-primary)] space-y-1.5">
        {#each runtimeErrors.slice(0, 6) as err (err.id)}
          <div class="border-b border-[var(--border-hairline)] pb-1.5 last:border-b-0 last:pb-0">
            <span class="font-semibold text-[var(--pill-red-fg)]">[{err.type}]</span>
            {#if err.source}
              <span class="text-[var(--text-muted)]"> {err.source.split('/').pop()}:{err.line}</span>
            {/if}
            <div class="mt-0.5 break-words">{err.message}</div>
          </div>
        {/each}
      </div>
    </div>
  {/if}

  <!-- Live GPU Stage Viewport & Controls -->
  {#if loadedScene}
    <!-- Scene Properties Summary -->
    <div class="mb-5 border-y border-[var(--border-hairline)] py-3">
      <div class="notion-prop-row">
        <div class="flex items-center gap-2 text-[var(--text-secondary)]">
          <Icon name="film" size={14} />
          <span>Scene Aktif</span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="font-medium text-[var(--text-primary)]">{loadedScene.name}</span>
          <span class="notion-pill pill-gray">{loadedScene.sourceLabel}</span>
        </div>
      </div>

      <div class="notion-prop-row">
        <div class="flex items-center gap-2 text-[var(--text-secondary)]">
          <Icon name="cpu" size={14} />
          <span>Kontrak Stage</span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          {#if stageInspection?.controllerKey}
            <span class="notion-pill pill-green font-mono-notion">
              window.{stageInspection.controllerKey}
            </span>
          {:else}
            <span class="notion-pill pill-amber">Menunggu kontrak stage...</span>
          {/if}
          <span class="notion-pill pill-blue font-mono-notion">
            {durationSec.toFixed(1)}s
          </span>
          {#if stageInspection?.hasAudioMix}
            <span class="notion-pill pill-purple">BGM/SFX Ready</span>
          {/if}
          {#if loadedScene.captionText}
            <span class="notion-pill pill-gray">caption.txt</span>
          {/if}
        </div>
      </div>

      <div class="notion-prop-row">
        <div class="flex items-center gap-2 text-[var(--text-secondary)]">
          <Icon name="grid" size={14} />
          <span>Rasio Layar</span>
        </div>
        <div class="flex flex-wrap items-center gap-1">
          {#each (['auto', '9:16', '16:9', '1:1'] as AspectPreset[]) as preset (preset)}
            <button
              type="button"
              onclick={() => onAspectChange(preset)}
              class="rounded px-2 py-0.5 text-[12px] font-medium transition-colors cursor-pointer {aspectPreset === preset
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'}"
            >
              {preset === 'auto' ? `Auto (${stageInspection?.detectedAspect ?? '9:16'})` : preset}
            </button>
          {/each}
        </div>
      </div>
    </div>

    <!-- Live GPU Preview Frame -->
    <div class="mb-5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-4">
      <div class="mx-auto w-full overflow-hidden rounded-[6px] border border-[var(--border-strong)] bg-black shadow-xs" style={stageAspectStyle}>
        <iframe
          bind:this={iframeEl}
          src={loadedScene.entryUrl}
          title="Alvvane Stage Live Preview"
          onload={onIframeLoad}
          class="h-full w-full border-0 block"
          allow="autoplay"
        ></iframe>
      </div>

      <!-- Minimal Notion Playback & Action Toolbar -->
      <div class="mt-4 flex flex-col gap-3 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3">
        <div class="flex items-center gap-3">
          <button
            type="button"
            class="notion-btn notion-btn-primary px-3"
            onclick={togglePlay}
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            <Icon name={isPlaying ? 'pause' : 'play'} size={14} />
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <input
            type="range"
            min="0"
            max={durationSec}
            step="0.04"
            value={currentTime}
            oninput={(e) => handleSeek(Number((e.currentTarget as HTMLInputElement).value))}
            class="notion-range flex-1"
            aria-label="Timeline Scrubber"
          />

          <span class="font-mono-notion text-[12px] text-[var(--text-secondary)] shrink-0">
            {currentTime.toFixed(1)}s / {durationSec.toFixed(1)}s
          </span>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5">
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              class="notion-btn text-[12.5px]"
              disabled={qaCapturing || !stageInspection?.controller}
              onclick={handleRunQaGrid}
            >
              <Icon name="grid" size={14} />
              <span>{qaCapturing ? 'Mengambil 6 Frame...' : 'Cek QA Grid (~3s)'}</span>
            </button>

            <button
              type="button"
              class="notion-btn text-[12.5px]"
              onclick={toggleHud}
            >
              <Icon name={hudHidden ? 'eye' : 'eye-off'} size={14} />
              <span>{hudHidden ? 'Tampilkan HUD' : 'Sembunyikan HUD'}</span>
            </button>

            <button
              type="button"
              class="notion-btn text-[12.5px]"
              disabled={loadingScene}
              onclick={handleReloadScene}
            >
              <Icon name="refresh" size={14} />
              <span>Reload</span>
            </button>
          </div>

          <button
            type="button"
            class="notion-btn notion-btn-primary text-[13px]"
            onclick={onGoNext}
          >
            <span>Lanjut Render MP4</span>
            <Icon name="arrow-right" size={14} />
          </button>
        </div>
      </div>
    </div>

    <!-- Quick QA Grid Gallery View (Notion Gallery Style) -->
    {#if qaFrames.length > 0}
      <div class="mb-5">
        <div class="mb-2.5 flex items-center justify-between">
          <div class="flex items-center gap-2">
            <Icon name="grid" size={15} class="text-[var(--text-secondary)]" />
            <h2 class="text-[15px] font-semibold text-[var(--text-primary)]">
              Quick QA Grid
            </h2>
            <span class="notion-pill pill-gray">Klik frame untuk lompat ke detik tersebut</span>
          </div>
          <button
            type="button"
            class="notion-btn notion-btn-ghost text-[12px] text-[var(--text-secondary)]"
            onclick={() => (qaFrames = [])}
          >
            Tutup
          </button>
        </div>

        <div class="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {#each qaFrames as frame (frame.timeSec)}
            <button
              type="button"
              onclick={() => handleSeek(frame.timeSec)}
              class="group overflow-hidden rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-left transition hover:border-[var(--accent)] cursor-pointer"
            >
              <div class="overflow-hidden bg-black">
                <img
                  src={frame.dataUrl}
                  alt={`QA frame ${frame.timeSec}s`}
                  class="w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                />
              </div>
              <div class="flex items-center justify-between px-2.5 py-1.5 text-[12px]">
                <span class="font-mono-notion font-medium text-[var(--text-primary)]">
                  {frame.timeSec.toFixed(2)}s
                </span>
                <span class="text-[var(--text-muted)]">{frame.percent}%</span>
              </div>
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <!-- Notion Toggle: Scene File Tree -->
    <div class="mb-4">
      <button
        type="button"
        onclick={() => (showFileList = !showFileList)}
        class="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
      >
        <Icon name={showFileList ? 'chevron-down' : 'chevron-right'} size={14} />
        <span>Daftar File di Virtual Stage ({loadedScene.files.length} file)</span>
      </button>

      {#if showFileList}
        <div class="mt-1.5 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-3 font-mono-notion text-[12px] text-[var(--text-secondary)] space-y-1">
          {#each loadedScene.files as f (f)}
            <div>/virtual-stage/{loadedScene.sessionId}/{f}</div>
          {/each}
        </div>
      {/if}
    </div>
  {:else}
    <!-- Empty State Notion Callout -->
    <div class="notion-callout flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="text-[13.5px] text-[var(--text-secondary)]">
        <strong class="font-medium text-[var(--text-primary)]">Belum ada scene yang dimuat.</strong>
        Masukkan repo GitHub dari Antigravity Mobile, upload file <code class="font-mono-notion text-[12.5px]">.zip</code>, atau klik <strong>Coba Demo Scene</strong> untuk mengetes preview &amp; GPU render langsung.
      </div>
      <button
        type="button"
        class="notion-btn notion-btn-primary shrink-0"
        onclick={handleLoadDemo}
      >
        <Icon name="sparkles" size={14} />
        <span>Muat Demo Scene</span>
      </button>
    </div>
  {/if}
</div>
