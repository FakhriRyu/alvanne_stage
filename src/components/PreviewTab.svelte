<script lang="ts">
  import Icon from './Icon.svelte';
  import type {
    AspectPreset,
    ConcreteAspect,
    LoadedScene,
    QaFrame,
    SceneRuntimeError,
  } from '../types/stage';
  import { loadSceneFromZipFile } from '../lib/sceneLoader';
  import {
    captureQuickQaGrid,
    inspectSceneIframe,
    type StageInspection,
  } from '../lib/gpuRenderer';

  interface Props {
    loadedScene: LoadedScene | null;
    stageInspection: StageInspection | null;
    runtimeErrors: SceneRuntimeError[];
    aspectPreset: AspectPreset;
    effectiveAspect: ConcreteAspect;
    iframeEl: HTMLIFrameElement | null;
    onSceneLoaded: (scene: LoadedScene) => void;
    onAspectChange: (preset: AspectPreset) => void;
    onClearErrors: () => void;
    onIframeLoad: () => void;
    onGoNext: () => void;
    notify: (msg: string) => void;
  }

  let {
    loadedScene,
    stageInspection,
    runtimeErrors,
    aspectPreset,
    effectiveAspect,
    iframeEl = $bindable(),
    onSceneLoaded,
    onAspectChange,
    onClearErrors,
    onIframeLoad,
    onGoNext,
    notify,
  }: Props = $props();

  let loadingScene = $state(false);
  let loaderError = $state<string | null>(null);
  let dragActive = $state(false);
  let fileInputRef = $state<HTMLInputElement | null>(null);

  let isPlaying = $state(false);
  let currentTime = $state(0);
  let hudHidden = $state(false);
  let qaFrames = $state<QaFrame[]>([]);
  let qaCapturing = $state(false);
  let copiedError = $state(false);

  const durationSec = $derived(stageInspection?.durationSec ?? 10);

  $effect(() => {
    loadedScene?.sessionId;
    qaFrames = [];
    isPlaying = false;
    currentTime = 0;
    hudHidden = false;
  });

  async function handleZipFile(file: File | undefined) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      loaderError = 'Hanya menerima file .zip.';
      return;
    }

    loadingScene = true;
    loaderError = null;
    onClearErrors();
    try {
      const scene = await loadSceneFromZipFile(file);
      onSceneLoaded(scene);
      notify(`${scene.name} dimuat`);
    } catch (err) {
      loaderError =
        err instanceof Error ? err.message : 'Gagal membuka file .zip.';
    } finally {
      loadingScene = false;
    }
  }

  function handleReloadScene() {
    if (!loadedScene || !iframeEl) return;
    onClearErrors();
    const base = loadedScene.entryUrl.split('?')[0];
    iframeEl.src = `${base}?t=${Date.now()}`;
    notify('Dimuat ulang');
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
      qaFrames = await captureQuickQaGrid(
        iframeEl,
        durationSec,
        effectiveAspect,
        6
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal mengambil QA Grid.');
    } finally {
      qaCapturing = false;
    }
  }

  async function copyErrorText() {
    if (runtimeErrors.length === 0) return;
    const lines = [
      `Error scene "${loadedScene?.name ?? 'episode'}":`,
      ...runtimeErrors.slice(0, 6).map((e, i) => {
        const loc = e.source
          ? ` [${e.source.split('/').pop()}:${e.line ?? 0}:${e.col ?? 0}]`
          : '';
        return `${i + 1}. (${e.type})${loc} ${e.message}${e.stack ? `\n   ${e.stack.slice(0, 300)}` : ''}`;
      }),
    ].join('\n');

    try {
      await navigator.clipboard.writeText(lines);
      copiedError = true;
      notify('Error disalin');
      setTimeout(() => (copiedError = false), 2000);
    } catch {
      notify('Gagal menyalin');
    }
  }

  const stageAspectStyle = $derived(
    effectiveAspect === '16:9'
      ? 'aspect-ratio: 16 / 9; max-width: 100%;'
      : effectiveAspect === '1:1'
        ? 'aspect-ratio: 1 / 1; max-width: 380px;'
        : 'aspect-ratio: 9 / 16; max-width: 300px;'
  );
</script>

<div class="mx-auto w-full max-w-[680px] px-3 sm:px-5 py-5 space-y-3">
  <!-- Strict ZIP-only File Input -->
  <input
    bind:this={fileInputRef}
    type="file"
    accept=".zip,application/zip"
    onchange={(e) => {
      const input = e.currentTarget as HTMLInputElement;
      handleZipFile(input.files?.[0]);
      input.value = '';
    }}
    class="hidden"
  />

  {#if !loadedScene}
    <!-- Compact ZIP Dropzone -->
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
        handleZipFile(e.dataTransfer?.files?.[0]);
      }}
      onclick={() => fileInputRef?.click()}
      onkeydown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fileInputRef?.click();
        }
      }}
      class="rounded-[8px] border border-dashed px-4 py-8 text-center transition-colors cursor-pointer {dragActive
        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
        : 'border-[var(--border-strong)] bg-[var(--bg-callout)] hover:bg-[var(--bg-hover)]'}"
    >
      <div class="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
        <Icon name="file-zip" size={17} />
      </div>
      <div class="text-[14px] font-medium text-[var(--text-primary)]">
        {loadingScene ? 'Mengekstrak .zip...' : 'Drop atau pilih file .zip'}
      </div>
      <div class="mt-3.5">
        <button
          type="button"
          class="notion-btn notion-btn-primary"
          disabled={loadingScene}
          onclick={(e) => {
            e.stopPropagation();
            fileInputRef?.click();
          }}
        >
          <Icon name="upload" size={14} />
          <span>Pilih ZIP</span>
        </button>
      </div>
    </div>
  {:else}
    <!-- Compact Scene Header Strip -->
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-1.5 min-w-0">
        <span class="truncate text-[13.5px] font-semibold text-[var(--text-primary)] max-w-[180px] sm:max-w-[240px]">
          {loadedScene.name}
        </span>
        <span class="notion-pill pill-blue font-mono-notion">{durationSec.toFixed(1)}s</span>
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        <!-- Aspect Switcher -->
        <div class="flex items-center rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-0.5 text-[11.5px]">
          {#each (['auto', '9:16', '16:9', '1:1'] as AspectPreset[]) as preset (preset)}
            <button
              type="button"
              onclick={() => onAspectChange(preset)}
              class="rounded px-2 py-0.5 transition-colors cursor-pointer {aspectPreset === preset
                ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
            >
              {preset === 'auto' ? 'Auto' : preset}
            </button>
          {/each}
        </div>

        <button
          type="button"
          class="notion-btn py-1 min-h-[28px] px-2.5 text-[12px]"
          disabled={loadingScene}
          onclick={() => fileInputRef?.click()}
        >
          <Icon name="upload" size={12} />
          <span>Ganti ZIP</span>
        </button>

        <button
          type="button"
          class="notion-btn p-1 min-h-[28px] w-7"
          disabled={loadingScene}
          onclick={handleReloadScene}
          title="Reload"
          aria-label="Reload"
        >
          <Icon name="refresh" size={13} />
        </button>
      </div>
    </div>

    <!-- Runtime Error Alert (compact) -->
    {#if runtimeErrors.length > 0}
      <div class="notion-callout-red space-y-2">
        <div class="flex items-center justify-between gap-2">
          <span class="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--pill-red-fg)]">
            <Icon name="alert" size={14} />
            <span>{runtimeErrors.length} Error Scene</span>
          </span>
          <div class="flex items-center gap-1">
            <button type="button" class="notion-btn notion-btn-primary py-0.5 min-h-[26px] text-[11.5px]" onclick={copyErrorText}>
              <Icon name={copiedError ? 'check' : 'copy'} size={12} />
              <span>{copiedError ? 'Tersalin' : 'Copy Error'}</span>
            </button>
            <button type="button" class="notion-btn notion-btn-ghost p-1 min-h-[26px] text-[var(--pill-red-fg)]" onclick={onClearErrors} aria-label="Tutup">
              <Icon name="x" size={13} />
            </button>
          </div>
        </div>
        <div class="max-h-28 overflow-y-auto rounded bg-[var(--bg-surface)] p-2 font-mono-notion text-[11px] text-[var(--text-primary)] space-y-1">
          {#each runtimeErrors.slice(0, 4) as err (err.id)}
            <div class="break-words">[{err.type}] {err.message}</div>
          {/each}
        </div>
      </div>
    {/if}

    <!-- Live Stage Frame + Controls -->
    <div class="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-3 space-y-2.5">
      <div class="mx-auto w-full overflow-hidden rounded-[6px] border border-[var(--border-strong)] bg-black" style={stageAspectStyle}>
        <iframe
          bind:this={iframeEl}
          src={loadedScene.entryUrl}
          title="Alvvane Stage Preview"
          onload={onIframeLoad}
          class="h-full w-full border-0 block"
          allow="autoplay"
        ></iframe>
      </div>

      <!-- Compact Playback Bar -->
      <div class="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 space-y-2">
        <div class="flex items-center gap-2.5">
          <button
            type="button"
            class="notion-btn notion-btn-primary px-2.5 min-h-[30px]"
            onclick={togglePlay}
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            <Icon name={isPlaying ? 'pause' : 'play'} size={13} />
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
            aria-label="Timeline"
          />

          <span class="font-mono-notion text-[11.5px] text-[var(--text-secondary)] shrink-0">
            {currentTime.toFixed(1)}s / {durationSec.toFixed(1)}s
          </span>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-hairline)] pt-2">
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              class="notion-btn py-1 min-h-[28px] text-[12px]"
              disabled={qaCapturing || !stageInspection?.controller}
              onclick={handleRunQaGrid}
            >
              <Icon name="grid" size={13} />
              <span>{qaCapturing ? 'QA...' : 'QA Grid'}</span>
            </button>

            <button
              type="button"
              class="notion-btn py-1 min-h-[28px] text-[12px]"
              onclick={toggleHud}
            >
              <Icon name={hudHidden ? 'eye' : 'eye-off'} size={13} />
              <span>HUD</span>
            </button>
          </div>

          <button
            type="button"
            class="notion-btn notion-btn-primary py-1 min-h-[28px] text-[12.5px]"
            onclick={onGoNext}
          >
            <span>Render MP4</span>
            <Icon name="arrow-right" size={13} />
          </button>
        </div>
      </div>
    </div>

    <!-- Quick QA Grid -->
    {#if qaFrames.length > 0}
      <div class="space-y-2">
        <div class="flex items-center justify-between">
          <span class="text-[12.5px] font-semibold text-[var(--text-primary)]">QA Grid</span>
          <button
            type="button"
            class="text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            onclick={() => (qaFrames = [])}
          >
            Tutup
          </button>
        </div>

        <div class="grid grid-cols-3 gap-2">
          {#each qaFrames as frame (frame.timeSec)}
            <button
              type="button"
              onclick={() => handleSeek(frame.timeSec)}
              class="overflow-hidden rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-left hover:border-[var(--accent)] cursor-pointer"
            >
              <img src={frame.dataUrl} alt={`Frame ${frame.timeSec}s`} class="w-full block bg-black object-cover" />
              <div class="flex items-center justify-between px-2 py-1 text-[11px] font-mono-notion">
                <span>{frame.timeSec.toFixed(1)}s</span>
                <span class="text-[var(--text-muted)]">{frame.percent}%</span>
              </div>
            </button>
          {/each}
        </div>
      </div>
    {/if}
  {/if}

  {#if loaderError}
    <div class="notion-callout-red flex items-center gap-2 text-[12.5px] text-[var(--pill-red-fg)]">
      <Icon name="alert" size={14} class="shrink-0" />
      <span>{loaderError}</span>
    </div>
  {/if}
</div>
