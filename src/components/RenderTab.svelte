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
    checkWebCodecsSupport,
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
  let showAudioDiag = $state(false);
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

  // Update preview volume live when user drags the BGM slider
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

    // Unlock AudioContext synchronously inside click/tap gesture for Safari iOS!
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
      notify(err instanceof Error ? err.message : 'Gagal cek audio BGM/SFX.');
    } finally {
      checkingBgm = false;
    }
  }

  const support = checkWebCodecsSupport();
  const dims = $derived(getTargetDimensions(effectiveAspect, quality));
  const durationSec = $derived(stageInspection?.durationSec ?? 10);

  // Choose best available VO: Tab 1 cached VO takes priority, else scene folder VO
  const activeVoBuffer = $derived(
    includeVo
      ? (cachedAudio?.wavBuffer ?? loadedScene?.sceneAudioBuffer ?? null)
      : null
  );
  const activeVoSourceLabel = $derived(
    !includeVo
      ? 'Dimatikan'
      : cachedAudio
        ? `VO Tab 1 (${cachedAudio.trimmedDuration.toFixed(1)}s)`
        : loadedScene?.sceneAudioPath
          ? `VO Folder (${loadedScene.sceneAudioPath})`
          : 'Tidak ada VO'
  );

  function formatBytes(bytes: number): string {
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatEta(sec: number | null): string {
    if (sec === null || !Number.isFinite(sec)) return '--';
    if (sec < 60) return `${Math.ceil(sec)} dtk`;
    const m = Math.floor(sec / 60);
    const s = Math.ceil(sec % 60);
    return `${m}m ${s}d`;
  }

  async function handleStartRender() {
    if (!loadedScene || !iframeEl) {
      notify('Muat scene terlebih dahulu di Tab 2 (Load & Preview).');
      return;
    }

    // Revoke previous video blob URL cleanly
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
      notify(
        `MP4 selesai dirender dalam ${output.renderElapsedSec.toFixed(1)} detik!`
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        notify('Render dibatalkan');
      } else {
        renderError =
          err instanceof Error
            ? err.message
            : 'Gagal merender video. Coba preset 720p Fast jika memori HP terbatas.';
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
          title: loadedScene?.name ?? 'Alvvane Stage Video',
          text: loadedScene?.captionText ?? undefined,
        });
        notify('Menu Simpan ke Galeri / Share terbuka');
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }

    // Fallback to direct download on desktop browsers
    handleDownloadMp4();
  }

  function handleDownloadMp4() {
    if (!renderOutput) return;
    const a = document.createElement('a');
    a.href = renderOutput.url;
    a.download = renderOutput.fileName;
    a.click();
    notify(`Mengunduh ${renderOutput.fileName}`);
  }

  async function handleCopyCaption() {
    if (!loadedScene?.captionText) return;
    try {
      await navigator.clipboard.writeText(loadedScene.captionText);
      copiedCaption = true;
      notify('Caption berhasil disalin!');
      setTimeout(() => (copiedCaption = false), 2200);
    } catch {
      notify('Gagal menyalin caption otomatis.');
    }
  }
</script>

<div class="mx-auto w-full max-w-[820px] px-4 sm:px-10 py-8 sm:py-12 pb-28 lg:pb-16">
  <!-- Notion Page Header -->
  <div class="mb-6">
    <div class="mb-2 flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
      <span class="notion-pill pill-gray">Tahap 3 / 3</span>
      <span>GPU Perangkat (WebCodecs) → Galeri HP</span>
    </div>
    <h1 class="text-[28px] sm:text-[34px] font-bold tracking-[-0.025em] leading-tight text-[var(--text-primary)]">
      Render MP4 &amp; Export
    </h1>
    <p class="mt-1.5 text-[14.5px] text-[var(--text-secondary)]">
      Render deterministik frame-by-frame langsung memakai GPU HP/Laptop (<code class="font-mono-notion rounded bg-[var(--pill-gray-bg)] px-1.5 py-0.5 text-[12.5px]">H.264 + AAC 48 kHz</code>) — tanpa antre server, siap simpan ke Galeri.
    </p>
  </div>

  {#if !loadedScene}
    <div class="notion-callout flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="text-[13.5px] text-[var(--text-secondary)]">
        <strong class="font-medium text-[var(--text-primary)]">Scene belum dimuat.</strong>
        Buka <strong>Tab 2: Load &amp; Preview</strong> dulu untuk memuat proyek dari GitHub, ZIP, atau Demo Scene.
      </div>
      <button
        type="button"
        class="notion-btn notion-btn-primary shrink-0"
        onclick={onGoToPreview}
      >
        <span>Ke Load &amp; Preview</span>
        <Icon name="arrow-right" size={14} />
      </button>
    </div>
  {:else}
    <!-- Notion Properties Summary -->
    <div class="mb-6 border-y border-[var(--border-hairline)] py-3">
      <div class="notion-prop-row">
        <div class="flex items-center gap-2 text-[var(--text-secondary)]">
          <Icon name="film" size={14} />
          <span>Scene Target</span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="font-medium text-[var(--text-primary)]">{loadedScene.name}</span>
          <span class="notion-pill pill-blue font-mono-notion">
            {dims.width}×{dims.height} ({effectiveAspect})
          </span>
          <span class="notion-pill pill-gray font-mono-notion">
            {durationSec.toFixed(1)}s · {Math.round(durationSec * fps)} frame
          </span>
        </div>
      </div>

      <div class="notion-prop-row">
        <div class="flex items-center gap-2 text-[var(--text-secondary)]">
          <Icon name="cpu" size={14} />
          <span>Render Engine</span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          {#if support.videoEncoder}
            <span class="notion-pill pill-green">WebCodecs GPU (H.264 + AAC{support.audioEncoder ? '' : ' Safari WASM'})</span>
          {:else}
            <span class="notion-pill pill-amber">Fallback MediaRecorder</span>
          {/if}
          {#if support.wakeLock}
            <span class="notion-pill pill-gray">Wake Lock Siap</span>
          {/if}
        </div>
      </div>

      <div class="notion-prop-row">
        <div class="flex items-center gap-2 text-[var(--text-secondary)]">
          <Icon name="audio" size={14} />
          <span>Audio Mix</span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="notion-pill {activeVoBuffer ? 'pill-green' : 'pill-gray'}">
            {activeVoSourceLabel}
          </span>
          {#if stageInspection?.hasAudioMix}
            <span class="notion-pill {includeSceneAudioMix ? 'pill-purple' : 'pill-gray'}">
              BGM/SFX: {includeSceneAudioMix ? 'Aktif' : 'Nonaktif'}
            </span>
          {/if}
        </div>
      </div>
    </div>

    <!-- Preset Selector Card (Notion Clean Controls) -->
    {#if !isRendering}
      <div class="mb-6 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 sm:p-5">
        <div class="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <!-- Quality Preset -->
          <div>
            <div class="mb-2 text-[12.5px] font-medium text-[var(--text-secondary)]">
              Resolusi Output
            </div>
            <div class="grid grid-cols-2 gap-2">
              <button
                type="button"
                onclick={() => (quality = '1080p')}
                class="rounded-[6px] border px-3 py-2.5 text-left transition cursor-pointer {quality === '1080p'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-callout)] hover:bg-[var(--bg-hover)]'}"
              >
                <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">1080p HD</div>
                <div class="text-[11.5px] text-[var(--text-secondary)]">Tajam · TikTok &amp; Reels</div>
              </button>
              <button
                type="button"
                onclick={() => (quality = '720p')}
                class="rounded-[6px] border px-3 py-2.5 text-left transition cursor-pointer {quality === '720p'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-callout)] hover:bg-[var(--bg-hover)]'}"
              >
                <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">720p Fast</div>
                <div class="text-[11.5px] text-[var(--text-secondary)]">Super cepat &amp; hemat RAM</div>
              </button>
            </div>
          </div>

          <!-- FPS Preset -->
          <div>
            <div class="mb-2 text-[12.5px] font-medium text-[var(--text-secondary)]">
              Frame Rate (FPS)
            </div>
            <div class="grid grid-cols-2 gap-2">
              <button
                type="button"
                onclick={() => (fps = 30)}
                class="rounded-[6px] border px-3 py-2.5 text-left transition cursor-pointer {fps === 30
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-callout)] hover:bg-[var(--bg-hover)]'}"
              >
                <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">30 fps</div>
                <div class="text-[11.5px] text-[var(--text-secondary)]">Standar mulus</div>
              </button>
              <button
                type="button"
                onclick={() => (fps = 25)}
                class="rounded-[6px] border px-3 py-2.5 text-left transition cursor-pointer {fps === 25
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-callout)] hover:bg-[var(--bg-hover)]'}"
              >
                <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">25 fps</div>
                <div class="text-[11.5px] text-[var(--text-secondary)]">20% lebih cepat</div>
              </button>
            </div>
          </div>
        </div>

        <!-- Audio Mix Checkboxes & BGM Volume Control -->
        <div class="mt-4 space-y-3 border-t border-[var(--border-hairline)] pt-3.5 text-[13px]">
          <div class="flex flex-wrap items-center gap-4">
            <label class="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                bind:checked={includeVo}
                class="accent-[var(--accent)]"
              />
              <span>Sertakan Voiceover (VO)</span>
            </label>

            {#if stageInspection?.hasAudioMix}
              <label class="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  bind:checked={includeSceneAudioMix}
                  class="accent-[var(--accent)]"
                />
                <span>Sertakan BGM/SFX otomatis (<code class="font-mono-notion text-[12px]">renderAudioMixWav</code>)</span>
              </label>
            {/if}
          </div>

          {#if stageInspection?.hasAudioMix && includeSceneAudioMix}
            <div class="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] px-3 py-2.5">
              <label class="flex flex-1 min-w-[200px] items-center gap-3 text-[12.5px]">
                <span class="text-[var(--text-secondary)] whitespace-nowrap">
                  Volume BGM/SFX: <strong class="font-mono-notion text-[var(--text-primary)]">{Math.round(bgmVolume * 100)}%</strong>
                </span>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  bind:value={bgmVolume}
                  class="notion-range flex-1"
                />
              </label>

              <button
                type="button"
                class="notion-btn text-[12px] py-1 min-h-[28px]"
                disabled={checkingBgm}
                onclick={handleCheckBgm}
              >
                <Icon name={bgmPlaying ? 'pause' : 'play'} size={12} />
                <span>{checkingBgm ? 'Memuat...' : bgmPlaying ? 'Stop BGM/SFX' : 'Putar Tes BGM/SFX'}</span>
              </button>
            </div>

            {#if bgmPreview}
              <div class="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2.5">
                <div class="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <span class="font-medium text-[var(--text-primary)]">
                    Diagnostik BGM/SFX ({bgmPreview.durationSec.toFixed(1)}s · {bgmPreview.sampleRate} Hz)
                  </span>
                  <div class="flex flex-wrap items-center gap-1.5 font-mono-notion">
                    <span class="notion-pill pill-gray">Peak {bgmPreview.rawPeakDb.toFixed(1)} dB</span>
                    <span class="notion-pill pill-gray">RMS {bgmPreview.rawRmsDb.toFixed(1)} dB</span>
                    <span class="notion-pill pill-green">Limiter -1.2 dBTP</span>
                    {#if bgmPreview.repairedGlitches > 0}
                      <span class="notion-pill pill-amber">{bgmPreview.repairedGlitches} glitch diperbaiki</span>
                    {/if}
                  </div>
                </div>
              </div>
            {/if}
          {/if}

          <div>
            <button
              type="button"
              onclick={() => (showAudioDiag = !showAudioDiag)}
              class="inline-flex items-center gap-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <Icon name={showAudioDiag ? 'chevron-down' : 'chevron-right'} size={12} />
              <span>Opsi Encoder Audio Lanjutan</span>
            </button>
            {#if showAudioDiag}
              <div class="mt-2 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] px-3 py-2 text-[12.5px]">
                <label class="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    bind:checked={forceWasmAac}
                    class="accent-[var(--accent)]"
                  />
                  <span>Paksa encoder AAC WASM (nonaktifkan AudioEncoder bawaan browser)</span>
                </label>
              </div>
            {/if}
          </div>
        </div>

        <!-- Primary 1-Click Render CTA -->
        <div class="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            class="notion-btn notion-btn-primary w-full sm:w-auto px-5 py-2.5 text-[14px]"
            disabled={!stageInspection?.controller}
            onclick={handleStartRender}
          >
            <Icon name="film" size={15} />
            <span>Render MP4 Sekarang ({quality} · {fps} fps)</span>
          </button>

          {#if !stageInspection?.controller}
            <span class="text-[12.5px] text-[var(--pill-amber-fg)]">
              Menunggu scene siap... cek Tab 2 bila scene error.
            </span>
          {/if}
        </div>
      </div>
    {/if}

    <!-- Live Progress Screen -->
    {#if isRendering && progress}
      <div class="mb-6 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="inline-block h-2.5 w-2.5 rounded-full bg-[var(--accent)] animate-pulse"></span>
            <span class="text-[15px] font-semibold text-[var(--text-primary)]">
              Merender Video di GPU...
            </span>
          </div>

          <div class="flex items-center gap-1.5">
            {#if progress.wakeLockActive}
              <span class="notion-pill pill-green">Wake Lock: ON</span>
            {/if}
            <span class="notion-pill pill-blue font-mono-notion">
              {progress.percent}%
            </span>
          </div>
        </div>

        <!-- Crisp Notion-style progress bar -->
        <div class="h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-callout)] border border-[var(--border-hairline)]">
          <div
            class="h-full rounded-full bg-[var(--accent)] transition-all duration-150"
            style="width: {progress.percent}%"
          ></div>
        </div>

        <div class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 text-[12.5px]">
          <div class="rounded-md bg-[var(--bg-callout)] px-3 py-2">
            <div class="text-[var(--text-muted)]">Frame</div>
            <div class="font-mono-notion font-semibold text-[var(--text-primary)]">
              {progress.currentFrame} / {progress.totalFrames}
            </div>
          </div>
          <div class="rounded-md bg-[var(--bg-callout)] px-3 py-2">
            <div class="text-[var(--text-muted)]">Estimasi Sisa</div>
            <div class="font-mono-notion font-semibold text-[var(--text-primary)]">
              {formatEta(progress.etaSec)}
            </div>
          </div>
          <div class="rounded-md bg-[var(--bg-callout)] px-3 py-2">
            <div class="text-[var(--text-muted)]">Kecepatan</div>
            <div class="font-mono-notion font-semibold text-[var(--text-primary)]">
              {progress.fpsActual > 0 ? `${progress.fpsActual.toFixed(1)} fps` : '...'}
            </div>
          </div>
          <div class="rounded-md bg-[var(--bg-callout)] px-3 py-2">
            <div class="text-[var(--text-muted)]">Berjalan</div>
            <div class="font-mono-notion font-semibold text-[var(--text-primary)]">
              {progress.elapsedSec.toFixed(1)}s
            </div>
          </div>
        </div>

        <div class="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3">
          <span class="text-[12.5px] text-[var(--text-secondary)]">
            {progress.detail}
          </span>
          <button
            type="button"
            class="notion-btn notion-btn-danger"
            onclick={handleCancelRender}
          >
            <Icon name="x" size={14} />
            <span>Batal Render</span>
          </button>
        </div>
      </div>
    {/if}

    {#if renderError}
      <div class="notion-callout-red mb-5 flex items-start gap-2.5 text-[13.5px] text-[var(--pill-red-fg)]">
        <Icon name="alert" size={16} class="mt-0.5 shrink-0" />
        <div>
          <div class="font-semibold">Render gagal</div>
          <div class="mt-0.5">{renderError}</div>
        </div>
      </div>
    {/if}

    <!-- Completion Screen -->
    {#if renderOutput && !isRendering}
      <div class="mb-6 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 sm:p-5">
        <div class="notion-callout-green mb-4 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-[14px] font-semibold text-[var(--pill-green-fg)]">
            <Icon name="check" size={16} />
            <span>Video MP4 Siap Dipublikasikan!</span>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 font-mono-notion text-[12px]">
            <span class="notion-pill pill-gray">{renderOutput.width}×{renderOutput.height}</span>
            <span class="notion-pill pill-gray">{formatBytes(renderOutput.sizeBytes)}</span>
            <span class="notion-pill {renderOutput.hasAudio ? 'pill-green' : 'pill-amber'}">
              {renderOutput.hasAudio
                ? `Audio AAC 48kHz${renderOutput.audioEncoderKind === 'wasm' ? ' (WASM)' : renderOutput.audioEncoderKind === 'native' ? ' (Native)' : ''}`
                : 'Tanpa Audio'}
            </span>
            <span class="notion-pill pill-green">Selesai {renderOutput.renderElapsedSec.toFixed(1)}s</span>
          </div>
        </div>

        <!-- Output Video Preview -->
        <div class="mx-auto mb-4 overflow-hidden rounded-[6px] border border-[var(--border-strong)] bg-black" style="max-width: {effectiveAspect === '9:16' ? '300px' : '100%'};">
          <!-- svelte-ignore a11y_media_has_caption -->
          <video
            src={renderOutput.url}
            controls
            playsinline
            class="w-full block max-h-[520px]"
          ></video>
        </div>

        <!-- Primary Save to Gallery + Download Buttons -->
        <div class="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            class="notion-btn notion-btn-primary flex-1 sm:flex-none px-5 py-2.5"
            onclick={handleSaveToGallery}
          >
            <Icon name="share" size={15} />
            <span>Simpan ke Galeri HP</span>
          </button>

          <button
            type="button"
            class="notion-btn flex-1 sm:flex-none px-4 py-2.5"
            onclick={handleDownloadMp4}
          >
            <Icon name="download" size={15} />
            <span>Download MP4</span>
          </button>
        </div>
      </div>
    {/if}

    <!-- Automatic Caption Block if folder contains caption.txt -->
    {#if loadedScene.captionText}
      <div class="notion-callout">
        <div class="mb-2 flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--text-primary)]">
            <Icon name="copy" size={14} class="text-[var(--text-secondary)]" />
            <span>Caption Siap Upload (<code class="font-mono-notion text-[12px] font-normal">caption.txt</code>)</span>
          </div>
          <button
            type="button"
            class="notion-btn text-[12.5px]"
            onclick={handleCopyCaption}
          >
            <Icon name={copiedCaption ? 'check' : 'copy'} size={13} />
            <span>{copiedCaption ? 'Tersalin!' : 'Copy Caption'}</span>
          </button>
        </div>
        <pre class="whitespace-pre-wrap break-words rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 text-[13px] leading-relaxed text-[var(--text-primary)] font-sans">{loadedScene.captionText}</pre>
      </div>
    {/if}
  {/if}
</div>
