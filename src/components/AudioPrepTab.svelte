<script lang="ts">
  import Icon from './Icon.svelte';
  import type {
    AudioPrepResult,
    AudioPrepSettings,
    CachedAudioEntry,
  } from '../types/stage';
  import {
    buildVoReadyZip,
    DEFAULT_AUDIO_SETTINGS,
    processVoiceoverFile,
  } from '../lib/audioPrep';

  interface Props {
    cachedAudio: CachedAudioEntry | null;
    onAudioReady: (entry: CachedAudioEntry) => void;
    onClearAudio: () => void;
    onGoNext: () => void;
    notify: (msg: string) => void;
  }

  let { cachedAudio, onAudioReady, onClearAudio, onGoNext, notify }: Props =
    $props();

  let selectedFile = $state<File | null>(null);
  let settings = $state<AudioPrepSettings>({ ...DEFAULT_AUDIO_SETTINGS });
  let processing = $state(false);
  let errorMsg = $state<string | null>(null);
  let dragActive = $state(false);

  let latestZipBytes = $state<Uint8Array | null>(null);
  let originalAudioUrl = $state<string | null>(null);
  let trimmedAudioUrl = $state<string | null>(null);
  let playMode = $state<'trimmed' | 'original'>('trimmed');

  let showAdvanced = $state(false);
  let showSegments = $state(false);
  let fileInputRef = $state<HTMLInputElement | null>(null);

  $effect(() => {
    if (cachedAudio?.wavBuffer) {
      const blob = new Blob([cachedAudio.wavBuffer], { type: 'audio/wav' });
      const url = URL.createObjectURL(blob);
      trimmedAudioUrl = url;
      return () => URL.revokeObjectURL(url);
    } else {
      trimmedAudioUrl = null;
    }
  });

  $effect(() => {
    if (selectedFile) {
      const url = URL.createObjectURL(selectedFile);
      originalAudioUrl = url;
      return () => URL.revokeObjectURL(url);
    } else {
      originalAudioUrl = null;
    }
  });

  async function runProcess(file: File, customSettings = settings) {
    processing = true;
    errorMsg = null;
    try {
      const result: AudioPrepResult = await processVoiceoverFile(
        file,
        customSettings
      );
      latestZipBytes = result.zipBytes;
      const entry: CachedAudioEntry = {
        id: result.id,
        fileName: result.fileName,
        createdAt: result.createdAt,
        sampleRate: result.sampleRate,
        channels: result.channels,
        originalDuration: result.originalDuration,
        trimmedDuration: result.trimmedDuration,
        savedSeconds: result.savedSeconds,
        recommendedTotalDuration: result.recommendedTotalDuration,
        segments: result.segments,
        originalPeaks: result.originalPeaks,
        trimmedPeaks: result.trimmedPeaks,
        wavBuffer: result.wavBuffer,
        settings: { ...customSettings },
      };
      onAudioReady(entry);
      playMode = 'trimmed';
      notify(
        `${result.originalDuration.toFixed(1)}s → ${result.trimmedDuration.toFixed(1)}s`
      );
    } catch (err) {
      errorMsg =
        err instanceof Error ? err.message : 'Gagal memproses audio.';
    } finally {
      processing = false;
    }
  }

  async function handleFileSelected(file: File | undefined) {
    if (!file) return;
    selectedFile = file;
    await runProcess(file);
  }

  async function handleInputChange(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (file) await handleFileSelected(file);
    input.value = '';
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault();
    dragActive = false;
    const file = e.dataTransfer?.files?.[0];
    if (file) await handleFileSelected(file);
  }

  async function handleToggleAutoTrim() {
    settings.autoTrim = !settings.autoTrim;
    if (selectedFile) {
      await runProcess(selectedFile, settings);
    }
  }

  async function handleReprocess() {
    if (selectedFile) {
      await runProcess(selectedFile, settings);
    }
  }

  async function handleDownloadZip() {
    if (!cachedAudio) return;
    let bytes = latestZipBytes;
    if (!bytes) {
      bytes = await buildVoReadyZip(cachedAudio.wavBuffer, {
        fileName: cachedAudio.fileName,
        sampleRate: cachedAudio.sampleRate,
        channels: cachedAudio.channels,
        originalDuration: cachedAudio.originalDuration,
        trimmedDuration: cachedAudio.trimmedDuration,
        recommendedTotalDuration: cachedAudio.recommendedTotalDuration,
        segments: cachedAudio.segments,
      });
      latestZipBytes = bytes;
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vo-ready.zip';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify('vo-ready.zip diunduh');
  }

  function handleReset() {
    selectedFile = null;
    latestZipBytes = null;
    errorMsg = null;
    onClearAudio();
  }
</script>

<div class="mx-auto w-full max-w-[680px] px-3 sm:px-5 py-5 space-y-3">
  <input
    bind:this={fileInputRef}
    id="audio-file-input"
    name="audioFile"
    type="file"
    accept=".wav,.mp3,.m4a,.ogg,.aac,audio/*"
    onchange={handleInputChange}
    class="hidden"
  />

  {#if !cachedAudio}
    <!-- Compact Audio Dropzone -->
    <div
      role="button"
      tabindex="0"
      ondragover={(e) => {
        e.preventDefault();
        dragActive = true;
      }}
      ondragleave={() => (dragActive = false)}
      ondrop={handleDrop}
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
        <Icon name="audio" size={17} />
      </div>
      <div class="text-[14px] font-medium text-[var(--text-primary)]">
        {processing ? 'Memproses audio...' : 'Drop atau pilih file audio'}
      </div>
      <div class="mt-0.5 text-[12px] text-[var(--text-muted)]">
        .wav · .mp3 · .m4a
      </div>
      <div class="mt-3.5">
        <button
          type="button"
          class="notion-btn notion-btn-primary"
          disabled={processing}
          onclick={(e) => {
            e.stopPropagation();
            fileInputRef?.click();
          }}
        >
          <Icon name="upload" size={14} />
          <span>Pilih Audio</span>
        </button>
      </div>
    </div>
  {:else}
    <!-- Compact Ready Audio Card -->
    <div class="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5 space-y-3">
      <!-- Top info bar -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="truncate text-[13.5px] font-medium text-[var(--text-primary)] max-w-[200px] sm:max-w-[260px]">
            {cachedAudio.fileName}
          </span>
          <span class="notion-pill pill-green font-mono-notion">
            {cachedAudio.originalDuration.toFixed(1)}s → {cachedAudio.trimmedDuration.toFixed(1)}s
          </span>
        </div>

        <div class="flex items-center gap-1">
          {#if originalAudioUrl}
            <div class="flex items-center rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-0.5 text-[11.5px]">
              <button
                type="button"
                onclick={() => (playMode = 'trimmed')}
                class="rounded px-2 py-0.5 cursor-pointer {playMode === 'trimmed'
                  ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)]'}"
              >
                Hasil
              </button>
              <button
                type="button"
                onclick={() => (playMode = 'original')}
                class="rounded px-2 py-0.5 cursor-pointer {playMode === 'original'
                  ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)]'}"
              >
                Asli
              </button>
            </div>
          {/if}

          <button
            type="button"
            class="notion-btn py-1 min-h-[28px] px-2 text-[12px]"
            disabled={processing}
            onclick={() => fileInputRef?.click()}
          >
            Ganti
          </button>

          <button
            type="button"
            class="notion-btn notion-btn-ghost p-1 min-h-[28px] text-[var(--text-muted)] hover:text-[var(--pill-red-fg)]"
            onclick={handleReset}
            title="Hapus"
            aria-label="Hapus audio"
          >
            <Icon name="trash" size={14} />
          </button>
        </div>
      </div>

      <!-- Waveform -->
      <div class="flex h-11 items-center gap-[2px] rounded-md border border-[var(--border-hairline)] bg-[var(--bg-callout)] px-2.5 py-1.5">
        {#each (playMode === 'original' ? cachedAudio.originalPeaks : cachedAudio.trimmedPeaks) as peak, idx (idx)}
          <div
            class="flex-1 rounded-full"
            style="height: {Math.max(10, Math.round(peak * 100))}%; background: {playMode === 'trimmed'
              ? 'var(--accent)'
              : 'var(--text-muted)'}; opacity: {peak < 0.08 ? 0.28 : 0.85};"
          ></div>
        {/each}
      </div>

      <!-- Audio Player -->
      {#if playMode === 'trimmed' && trimmedAudioUrl}
        <audio controls src={trimmedAudioUrl} class="h-9 w-full"></audio>
      {:else if playMode === 'original' && originalAudioUrl}
        <audio controls src={originalAudioUrl} class="h-9 w-full"></audio>
      {/if}

      <!-- Actions -->
      <div class="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5">
        <button
          type="button"
          class="notion-btn notion-btn-primary"
          onclick={handleDownloadZip}
        >
          <Icon name="download" size={14} />
          <span>Download vo-ready.zip</span>
        </button>

        <button
          type="button"
          class="notion-btn"
          onclick={onGoNext}
        >
          <span>Preview</span>
          <Icon name="arrow-right" size={14} />
        </button>
      </div>
    </div>
  {/if}

  {#if errorMsg}
    <div class="notion-callout-red flex items-center gap-2 text-[12.5px] text-[var(--pill-red-fg)]">
      <Icon name="alert" size={14} class="shrink-0" />
      <span>{errorMsg}</span>
    </div>
  {/if}

  <!-- Compact Options Row -->
  <div class="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[12.5px] text-[var(--text-secondary)]">
    <button
      type="button"
      onclick={handleToggleAutoTrim}
      class="inline-flex items-center gap-2 cursor-pointer"
    >
      <span
        class="relative inline-flex h-[16px] w-[28px] items-center rounded-full transition-colors {settings.autoTrim
          ? 'bg-[var(--accent)]'
          : 'bg-[var(--border-strong)]'}"
      >
        <span
          class="inline-block h-[12px] w-[12px] transform rounded-full bg-white shadow-xs transition-transform {settings.autoTrim
            ? 'translate-x-[14px]'
            : 'translate-x-[2px]'}"
        ></span>
      </span>
      <span class="text-[var(--text-primary)]">Auto-Trim</span>
    </button>

    <div class="flex items-center gap-3">
      {#if cachedAudio}
        <button
          type="button"
          onclick={() => (showSegments = !showSegments)}
          class="inline-flex items-center gap-1 hover:text-[var(--text-primary)] cursor-pointer"
        >
          <Icon name={showSegments ? 'chevron-down' : 'chevron-right'} size={13} />
          <span>Segmen ({cachedAudio.segments.length})</span>
        </button>
      {/if}

      <button
        type="button"
        onclick={() => (showAdvanced = !showAdvanced)}
        class="inline-flex items-center gap-1 hover:text-[var(--text-primary)] cursor-pointer"
      >
        <Icon name={showAdvanced ? 'chevron-down' : 'chevron-right'} size={13} />
        <span>Opsi</span>
      </button>
    </div>
  </div>

  {#if showAdvanced}
    <div class="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-3 space-y-3">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-3 text-[12px]">
        <label class="block">
          <span class="text-[var(--text-secondary)]">Ambang: <strong class="font-mono-notion text-[var(--text-primary)]">{settings.silenceThresholdDb} dB</strong></span>
          <input type="range" min="-55" max="-20" step="1" bind:value={settings.silenceThresholdDb} class="notion-range mt-1.5 w-full" />
        </label>
        <label class="block">
          <span class="text-[var(--text-secondary)]">Jeda &gt; <strong class="font-mono-notion text-[var(--text-primary)]">{settings.maxPauseSec.toFixed(2)}s</strong></span>
          <input type="range" min="0.2" max="1.0" step="0.05" bind:value={settings.maxPauseSec} class="notion-range mt-1.5 w-full" />
        </label>
        <label class="block">
          <span class="text-[var(--text-secondary)]">Target: <strong class="font-mono-notion text-[var(--text-primary)]">{settings.targetPauseSec.toFixed(2)}s</strong></span>
          <input type="range" min="0.1" max="0.4" step="0.02" bind:value={settings.targetPauseSec} class="notion-range mt-1.5 w-full" />
        </label>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5 text-[12.5px]">
        <label class="inline-flex items-center gap-2 cursor-pointer">
          <input type="checkbox" bind:checked={settings.preserveDramaticPause} class="accent-[var(--accent)]" />
          <span>Jeda dramatis ({settings.dramaticPauseSec}s)</span>
        </label>
        {#if selectedFile}
          <button type="button" class="notion-btn py-1 min-h-[28px] text-[12px]" disabled={processing} onclick={handleReprocess}>
            <Icon name="refresh" size={12} />
            <span>Proses Ulang</span>
          </button>
        {/if}
      </div>
    </div>
  {/if}

  {#if showSegments && cachedAudio}
    <div class="overflow-x-auto rounded-[6px] border border-[var(--border-hairline)]">
      <table class="w-full border-collapse text-left text-[12px]">
        <thead>
          <tr class="border-b border-[var(--border-hairline)] bg-[var(--bg-callout)] text-[var(--text-secondary)]">
            <th class="px-2.5 py-1.5 font-medium">#</th>
            <th class="px-2.5 py-1.5 font-medium">Mulai</th>
            <th class="px-2.5 py-1.5 font-medium">Selesai</th>
            <th class="px-2.5 py-1.5 font-medium">Durasi</th>
            <th class="px-2.5 py-1.5 font-medium">Jeda</th>
          </tr>
        </thead>
        <tbody>
          {#each cachedAudio.segments as seg (seg.index)}
            <tr class="border-b border-[var(--border-hairline)] last:border-b-0">
              <td class="px-2.5 py-1 font-mono-notion text-[var(--text-muted)]">{seg.index}</td>
              <td class="px-2.5 py-1 font-mono-notion">{seg.start.toFixed(2)}s</td>
              <td class="px-2.5 py-1 font-mono-notion">{seg.end.toFixed(2)}s</td>
              <td class="px-2.5 py-1 font-mono-notion">{seg.duration.toFixed(2)}s</td>
              <td class="px-2.5 py-1 font-mono-notion">
                {seg.pauseAfter.toFixed(2)}s{#if seg.isDramaticPause} ★{/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>
