<script lang="ts">
  import Icon from './Icon.svelte';
  import type {
    CachedAudioEntry,
    ConcreteAspect,
    LoadedScene,
    RenderFps,
    RenderOutput,
    RenderProgress,
    RenderQuality,
  } from '../types/stage';
  import {
    getTargetDimensions,
    inspectSceneBgmAudio,
    renderSceneToMp4,
    type BgmPreviewReport,
    type StageInspection,
  } from '../lib/gpuRenderer';

  interface Props {
    loadedScene: LoadedScene | null;
    stageInspection: StageInspection | null;
    cachedAudio: CachedAudioEntry | null;
    effectiveAspect: ConcreteAspect;
    iframeEl: HTMLIFrameElement | null;
    renderOutput: RenderOutput | null;
    onRenderComplete: (output: RenderOutput | null) => void;
    onGoToPreview: () => void;
    notify: (msg: string) => void;
  }

  let {
    loadedScene,
    stageInspection,
    cachedAudio,
    effectiveAspect,
    iframeEl,
    renderOutput,
    onRenderComplete,
    onGoToPreview,
    notify,
  }: Props = $props();

  let quality = $state<RenderQuality>('1080p');
  let fps = $state<RenderFps>(30);
  let includeVo = $state(true);
  let includeSceneAudioMix = $state(true);
  let bgmVolume = $state(0.35);
  let forceWasmAac = $state(false);
  let showAdvanced = $state(false);
  let bgmPreview = $state<BgmPreviewReport | null>(null);
  let checkingBgm = $state(false);
  let bgmPlaying = $state(false);

  let previewAudioCtx: AudioContext | null = null;
  let previewSource: AudioBufferSourceNode | null = null;
  let previewGain: GainNode | null = null;

  let isRendering = $state(false);
  let progress = $state<RenderProgress | null>(null);
  let renderError = $state<string | null>(null);
  let abortCtrl = $state<AbortController | null>(null);
  let copiedCaption = $state(false);

  function stopBgmPreview() {
    try {
      previewSource?.stop();
    } catch {
      // ignore
    }
    previewSource = null;
    bgmPlaying = false;
  }

  $effect(() => {
    loadedScene?.sessionId;
    stopBgmPreview();
    bgmPreview = null;
  });

  $effect(() => {
    if (previewGain && previewAudioCtx) {
      previewGain.gain.setTargetAtTime(bgmVolume, previewAudioCtx.currentTime, 0.02);
    }
  });

  async function handleCheckBgm() {
    if (!iframeEl) return;
    if (bgmPlaying) {
      stopBgmPreview();
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!previewAudioCtx || previewAudioCtx.state === 'closed') {
      previewAudioCtx = new AudioCtx();
    }
    if (previewAudioCtx.state === 'suspended') {
      previewAudioCtx.resume().catch(() => {});
    }

    checkingBgm = true;
    try {
      const report = bgmPreview ?? (await inspectSceneBgmAudio(iframeEl, durationSec));
      bgmPreview = report;

      if (previewAudioCtx.state === 'suspended') {
        await previewAudioCtx.resume();
      }
      stopBgmPreview();
      const src = previewAudioCtx.createBufferSource();
      src.buffer = report.audioBuffer;
      const gain = previewAudioCtx.createGain();
      gain.gain.setValueAtTime(Math.max(0.05, bgmVolume), previewAudioCtx.currentTime);
      src.connect(gain);
      gain.connect(previewAudioCtx.destination);
      src.onended = () => {
        bgmPlaying = false;
      };
      previewSource = src;
      previewGain = gain;
      src.start(0);
      bgmPlaying = true;
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal tes BGM.');
    } finally {
      checkingBgm = false;
    }
  }

  const dims = $derived(getTargetDimensions(effectiveAspect, quality));
  const durationSec = $derived(stageInspection?.durationSec ?? 10);

  const activeVoBuffer = $derived(
    includeVo
      ? (cachedAudio?.wavBuffer ?? loadedScene?.sceneAudioBuffer ?? null)
      : null
  );
  const voTag = $derived(
    cachedAudio
      ? `VO ${cachedAudio.trimmedDuration.toFixed(1)}s`
      : loadedScene?.sceneAudioPath
        ? 'VO ZIP'
        : 'Tanpa VO'
  );

  function formatBytes(bytes: number): string {
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatEta(sec: number | null): string {
    if (sec === null || !Number.isFinite(sec)) return '--';
    if (sec < 60) return `${Math.ceil(sec)}d`;
    return `${Math.floor(sec / 60)}m ${Math.ceil(sec % 60)}d`;
  }

  async function handleStartRender() {
    if (!loadedScene || !iframeEl) {
      notify('Upload .zip dulu di Preview.');
      return;
    }

    if (renderOutput?.url) {
      URL.revokeObjectURL(renderOutput.url);
    }
    onRenderComplete(null);

    renderError = null;
    isRendering = true;
    const ac = new AbortController();
    abortCtrl = ac;

    try {
      const output = await renderSceneToMp4({
        iframe: iframeEl,
        sceneName: loadedScene.name,
        aspect: effectiveAspect,
        quality,
        fps,
        durationSec,
        voWavBuffer: activeVoBuffer,
        includeSceneAudioMix,
        bgmVolume,
        forceWasmAac,
        signal: ac.signal,
        onProgress: (p) => {
          progress = p;
        },
      });
      onRenderComplete(output);
      notify(`Selesai (${output.renderElapsedSec.toFixed(1)}s)`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        notify('Dibatalkan');
      } else {
        renderError =
          err instanceof Error ? err.message : 'Gagal render. Coba 720p.';
      }
    } finally {
      isRendering = false;
      abortCtrl = null;
    }
  }

  function handleCancelRender() {
    abortCtrl?.abort();
  }

  async function handleSaveToGallery() {
    if (!renderOutput) return;
    const file = new File([renderOutput.blob], renderOutput.fileName, {
      type: renderOutput.mimeType,
    });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: loadedScene?.name ?? 'Alvvane Stage',
          text: loadedScene?.captionText ?? undefined,
        });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }

    handleDownloadMp4();
  }

  function handleDownloadMp4() {
    if (!renderOutput) return;
    const a = document.createElement('a');
    a.href = renderOutput.url;
    a.download = renderOutput.fileName;
    a.click();
    notify('Mengunduh MP4');
  }

  async function handleCopyCaption() {
    if (!loadedScene?.captionText) return;
    try {
      await navigator.clipboard.writeText(loadedScene.captionText);
      copiedCaption = true;
      notify('Caption disalin');
      setTimeout(() => (copiedCaption = false), 2000);
    } catch {
      notify('Gagal menyalin');
    }
  }
</script>

<div class="mx-auto w-full max-w-[680px] px-3 sm:px-5 py-5 space-y-3">
  {#if !loadedScene}
    <div class="notion-callout flex items-center justify-between gap-3">
      <span class="text-[13px] text-[var(--text-secondary)]">Belum ada scene .zip.</span>
      <button type="button" class="notion-btn notion-btn-primary shrink-0" onclick={onGoToPreview}>
        <Icon name="upload" size={13} />
        <span>Upload ZIP</span>
      </button>
    </div>
  {:else}
    <!-- Compact Info Strip -->
    <div class="flex flex-wrap items-center gap-1.5 text-[12px]">
      <span class="truncate text-[13.5px] font-semibold text-[var(--text-primary)] max-w-[200px]">
        {loadedScene.name}
      </span>
      <span class="notion-pill pill-blue font-mono-notion">{dims.width}×{dims.height}</span>
      <span class="notion-pill pill-gray font-mono-notion">{durationSec.toFixed(1)}s</span>
      <span class="notion-pill {activeVoBuffer ? 'pill-green' : 'pill-gray'}">{voTag}</span>
    </div>

    <!-- Settings Card -->
    {#if !isRendering}
      <div class="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5 space-y-3">
        <!-- Resolution & FPS Inline -->
        <div class="grid grid-cols-2 gap-2.5">
          <div>
            <div class="mb-1 text-[11.5px] text-[var(--text-muted)]">Resolusi</div>
            <div class="grid grid-cols-2 gap-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-0.5 text-[12.5px]">
              <button
                type="button"
                onclick={() => (quality = '1080p')}
                class="rounded-[4px] py-1 font-medium cursor-pointer {quality === '1080p'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs'
                  : 'text-[var(--text-secondary)]'}"
              >
                1080p
              </button>
              <button
                type="button"
                onclick={() => (quality = '720p')}
                class="rounded-[4px] py-1 font-medium cursor-pointer {quality === '720p'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs'
                  : 'text-[var(--text-secondary)]'}"
              >
                720p
              </button>
            </div>
          </div>

          <div>
            <div class="mb-1 text-[11.5px] text-[var(--text-muted)]">FPS</div>
            <div class="grid grid-cols-2 gap-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-0.5 text-[12.5px]">
              <button
                type="button"
                onclick={() => (fps = 30)}
                class="rounded-[4px] py-1 font-medium cursor-pointer {fps === 30
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs'
                  : 'text-[var(--text-secondary)]'}"
              >
                30 fps
              </button>
              <button
                type="button"
                onclick={() => (fps = 25)}
                class="rounded-[4px] py-1 font-medium cursor-pointer {fps === 25
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs'
                  : 'text-[var(--text-secondary)]'}"
              >
                25 fps
              </button>
            </div>
          </div>
        </div>

        <!-- Audio Toggles -->
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--border-hairline)] pt-2.5 text-[12.5px]">
          <label class="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" bind:checked={includeVo} class="accent-[var(--accent)]" />
            <span>VO</span>
          </label>

          {#if stageInspection?.hasAudioMix}
            <label class="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" bind:checked={includeSceneAudioMix} class="accent-[var(--accent)]" />
              <span>BGM</span>
            </label>

            {#if includeSceneAudioMix}
              <div class="flex flex-1 min-w-[160px] items-center gap-2">
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  bind:value={bgmVolume}
                  class="notion-range flex-1"
                  aria-label="Volume BGM"
                />
                <span class="font-mono-notion text-[11.5px] text-[var(--text-secondary)] w-8 text-right">
                  {Math.round(bgmVolume * 100)}%
                </span>
                <button
                  type="button"
                  class="notion-btn p-1 min-h-[26px] w-7"
                  disabled={checkingBgm}
                  onclick={handleCheckBgm}
                  title={bgmPlaying ? 'Stop BGM' : 'Tes BGM'}
                  aria-label={bgmPlaying ? 'Stop BGM' : 'Tes BGM'}
                >
                  <Icon name={bgmPlaying ? 'pause' : 'play'} size={11} />
                </button>
              </div>
            {/if}
          {/if}
        </div>

        <!-- Render CTA + Optional Advanced Toggle -->
        <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <button
            type="button"
            class="notion-btn notion-btn-primary flex-1 sm:flex-none px-5 py-2 text-[13.5px]"
            disabled={!stageInspection?.controller}
            onclick={handleStartRender}
          >
            <Icon name="film" size={14} />
            <span>Render MP4 ({quality} · {fps} fps)</span>
          </button>

          <button
            type="button"
            onclick={() => (showAdvanced = !showAdvanced)}
            class="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Icon name={showAdvanced ? 'chevron-down' : 'chevron-right'} size={12} />
            <span>Opsi</span>
          </button>
        </div>

        {#if showAdvanced}
          <div class="rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] px-2.5 py-2 text-[12px]">
            <label class="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" bind:checked={forceWasmAac} class="accent-[var(--accent)]" />
              <span>Paksa AAC WASM</span>
            </label>
          </div>
        {/if}
      </div>
    {/if}

    <!-- Compact Progress -->
    {#if isRendering && progress}
      <div class="rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 space-y-2.5">
        <div class="flex items-center justify-between text-[13px]">
          <span class="flex items-center gap-2 font-medium">
            <span class="h-2 w-2 rounded-full bg-[var(--accent)] animate-pulse"></span>
            <span>Merender...</span>
          </span>
          <span class="font-mono-notion font-semibold text-[var(--accent)]">{progress.percent}%</span>
        </div>

        <div class="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-callout)]">
          <div class="h-full rounded-full bg-[var(--accent)] transition-all duration-150" style="width: {progress.percent}%"></div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
          <span class="font-mono-notion">
            {progress.currentFrame}/{progress.totalFrames} · {progress.fpsActual > 0 ? `${progress.fpsActual.toFixed(1)} fps` : '...'} · sisa {formatEta(progress.etaSec)}
          </span>
          <button type="button" class="notion-btn notion-btn-danger py-0.5 min-h-[26px] text-[12px]" onclick={handleCancelRender}>
            Batal
          </button>
        </div>
      </div>
    {/if}

    {#if renderError}
      <div class="notion-callout-red flex items-center gap-2 text-[12.5px] text-[var(--pill-red-fg)]">
        <Icon name="alert" size={14} class="shrink-0" />
        <span>{renderError}</span>
      </div>
    {/if}

    <!-- Output Result -->
    {#if renderOutput && !isRendering}
      <div class="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--pill-green-fg)]">
            <Icon name="check" size={14} />
            <span>MP4 Siap</span>
          </span>
          <div class="flex items-center gap-1 font-mono-notion">
            <span class="notion-pill pill-gray">{renderOutput.width}×{renderOutput.height}</span>
            <span class="notion-pill pill-gray">{formatBytes(renderOutput.sizeBytes)}</span>
            <span class="notion-pill pill-green">{renderOutput.renderElapsedSec.toFixed(1)}s</span>
          </div>
        </div>

        <div class="mx-auto overflow-hidden rounded-[6px] border border-[var(--border-strong)] bg-black" style="max-width: {effectiveAspect === '9:16' ? '260px' : '100%'};">
          <!-- svelte-ignore a11y_media_has_caption -->
          <video src={renderOutput.url} controls playsinline class="w-full block max-h-[440px]"></video>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button type="button" class="notion-btn notion-btn-primary flex-1 sm:flex-none px-4" onclick={handleSaveToGallery}>
            <Icon name="share" size={14} />
            <span>Simpan ke Galeri</span>
          </button>
          <button type="button" class="notion-btn flex-1 sm:flex-none px-4" onclick={handleDownloadMp4}>
            <Icon name="download" size={14} />
            <span>Download</span>
          </button>
        </div>
      </div>
    {/if}

    <!-- Caption (only if caption.txt exists in ZIP) -->
    {#if loadedScene.captionText}
      <div class="notion-callout space-y-2">
        <div class="flex items-center justify-between">
          <span class="text-[12.5px] font-semibold text-[var(--text-primary)]">Caption</span>
          <button type="button" class="notion-btn py-0.5 min-h-[26px] text-[12px]" onclick={handleCopyCaption}>
            <Icon name={copiedCaption ? 'check' : 'copy'} size={12} />
            <span>{copiedCaption ? 'Tersalin' : 'Copy'}</span>
          </button>
        </div>
        <pre class="max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 text-[12.5px] text-[var(--text-primary)] font-sans">{loadedScene.captionText}</pre>
      </div>
    {/if}
  {/if}
</div>
