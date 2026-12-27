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
    generateSampleAiStudioWav,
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

  // Sync trimmed playback URL whenever cachedAudio updates (including IndexedDB restore)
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

  // Sync original file URL
  $effect(() => {
    if (selectedFile) {
      const url = URL.createObjectURL(selectedFile);
      originalAudioUrl = url;
      return () => URL.revokeObjectURL(url);
    } else {
      originalAudioUrl = null;
    }
  });

  function formatSec(sec: number): string {
    return `${sec.toFixed(2)}s`;
  }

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
        `Audio siap! ${result.originalDuration.toFixed(1)}s → ${result.trimmedDuration.toFixed(1)}s`
      );
    } catch (err) {
      errorMsg =
        err instanceof Error
          ? err.message
          : 'Gagal memproses file audio. Pastikan format .wav, .mp3, atau .m4a valid.';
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
    if (file) {
      await handleFileSelected(file);
    }
    input.value = '';
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault();
    dragActive = false;
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      await handleFileSelected(file);
    }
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

  async function handleTrySample() {
    const sample = generateSampleAiStudioWav();
    selectedFile = sample;
    await runProcess(sample, settings);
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
    notify('vo-ready.zip berhasil diunduh — siap unggah ke Antigravity Mobile');
  }

  function handleReset() {
    selectedFile = null;
    latestZipBytes = null;
    errorMsg = null;
    onClearAudio();
  }
</script>

<div class="mx-auto w-full max-w-[820px] px-4 sm:px-10 py-8 sm:py-12 pb-28 lg:pb-16">
  <!-- Notion Page Header -->
  <div class="mb-6">
    <div class="mb-2 flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
      <span class="notion-pill pill-gray">Tahap 1 / 3</span>
      <span>Google AI Studio → Antigravity Mobile</span>
    </div>
    <h1 class="text-[28px] sm:text-[34px] font-bold tracking-[-0.025em] leading-tight text-[var(--text-primary)]">
      Audio Prep
    </h1>
    <p class="mt-1.5 text-[14.5px] text-[var(--text-secondary)]">
      Rapikan file <code class="font-mono-notion rounded bg-[var(--pill-gray-bg)] px-1.5 py-0.5 text-[12.5px]">.wav</code> dari Google AI Studio dalam 1 klik: pangkas jeda panjang, hitung timing segmen, lalu bungkus jadi <code class="font-mono-notion rounded bg-[var(--pill-gray-bg)] px-1.5 py-0.5 text-[12.5px]">vo-ready.zip</code>.
    </p>
  </div>

  <!-- Notion Page Properties Block -->
  <div class="mb-6 border-y border-[var(--border-hairline)] py-3">
    <div class="notion-prop-row">
      <div class="flex items-center gap-2 text-[var(--text-secondary)]">
        <Icon name="audio" size={14} />
        <span>Status Audio</span>
      </div>
      <div>
        {#if processing}
          <span class="notion-pill pill-blue">Memproses RMS 10ms...</span>
        {:else if cachedAudio}
          <span class="notion-pill pill-green">Siap · Tersimpan di Memori App</span>
        {:else}
          <span class="notion-pill pill-gray">Menunggu file VO</span>
        {/if}
      </div>
    </div>

    <div class="notion-prop-row">
      <div class="flex items-center gap-2 text-[var(--text-secondary)]">
        <Icon name="scissors" size={14} />
        <span>Auto-Trim Jeda</span>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onclick={handleToggleAutoTrim}
          class="inline-flex items-center gap-2 rounded-md px-2 py-0.5 text-[13px] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        >
          <span
            class="relative inline-flex h-[18px] w-[32px] items-center rounded-full transition-colors {settings.autoTrim
              ? 'bg-[var(--accent)]'
              : 'bg-[var(--border-strong)]'}"
          >
            <span
              class="inline-block h-[14px] w-[14px] transform rounded-full bg-white shadow-xs transition-transform {settings.autoTrim
                ? 'translate-x-[16px]'
                : 'translate-x-[2px]'}"
            ></span>
          </span>
          <span class="text-[var(--text-primary)] font-medium">
            {settings.autoTrim ? 'Aktif' : 'Nonaktif'}
          </span>
        </button>
        <span class="text-[12.5px] text-[var(--text-muted)]">
          Jeda &gt; {settings.maxPauseSec}s → {settings.targetPauseSec}s (jaga 1 jeda dramatis {settings.dramaticPauseSec}s)
        </span>
      </div>
    </div>

    {#if cachedAudio}
      <div class="notion-prop-row">
        <div class="flex items-center gap-2 text-[var(--text-secondary)]">
          <Icon name="sparkles" size={14} />
          <span>Durasi &amp; Target</span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="notion-pill pill-gray font-mono-notion">
            {formatSec(cachedAudio.originalDuration)} → {formatSec(cachedAudio.trimmedDuration)}
          </span>
          {#if cachedAudio.savedSeconds > 0.05}
            <span class="notion-pill pill-green font-mono-notion">
              -{cachedAudio.savedSeconds.toFixed(2)}s dipangkas
            </span>
          {/if}
          <span class="notion-pill pill-blue font-mono-notion">
            TOTAL_DURATION ≈ {cachedAudio.recommendedTotalDuration}s
          </span>
        </div>
      </div>

      <div class="notion-prop-row">
        <div class="flex items-center gap-2 text-[var(--text-secondary)]">
          <Icon name="file-zip" size={14} />
          <span>Segmen Bicara</span>
        </div>
        <div class="flex items-center gap-2 text-[13px]">
          <span class="font-mono-notion font-medium">{cachedAudio.segments.length} segmen</span>
          <span class="text-[var(--text-muted)]">· {cachedAudio.fileName}</span>
        </div>
      </div>
    {/if}
  </div>

  <!-- File Dropzone / Picker -->
  <input
    bind:this={fileInputRef}
    id="audio-file-input"
    name="audioFile"
    type="file"
    accept=".wav,.mp3,.m4a,.ogg,.aac,audio/*"
    onchange={handleInputChange}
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
    ondrop={handleDrop}
    onclick={() => fileInputRef?.click()}
    onkeydown={(e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInputRef?.click();
      }
    }}
    class="mb-5 rounded-[8px] border border-dashed px-5 py-7 text-center transition-colors cursor-pointer {dragActive
      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
      : 'border-[var(--border-strong)] bg-[var(--bg-callout)] hover:bg-[var(--bg-hover)]'}"
  >
    <div class="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
      <Icon name="upload" size={18} />
    </div>
    <div class="text-[14.5px] font-medium text-[var(--text-primary)]">
      {processing ? 'Memproses audio di browser...' : 'Pilih atau seret file audio dari HP / Laptop'}
    </div>
    <p class="mt-1 text-[13px] text-[var(--text-secondary)]">
      Mendukung <span class="font-mono-notion">.wav</span>, <span class="font-mono-notion">.mp3</span>, <span class="font-mono-notion">.m4a</span> langsung dari Google AI Studio — 100% diproses lokal tanpa upload server.
    </p>
    <div class="mt-4 flex flex-wrap items-center justify-center gap-2">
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
        <span>Pilih File Audio</span>
      </button>
      <button
        type="button"
        class="notion-btn"
        disabled={processing}
        onclick={(e) => {
          e.stopPropagation();
          handleTrySample();
        }}
      >
        <Icon name="sparkles" size={14} />
        <span>Coba Sample AI Studio</span>
      </button>
    </div>
  </div>

  {#if errorMsg}
    <div class="notion-callout-red mb-5 flex items-start gap-2.5 text-[13.5px] text-[var(--pill-red-fg)]">
      <Icon name="alert" size={16} class="mt-0.5 shrink-0" />
      <span>{errorMsg}</span>
    </div>
  {/if}

  <!-- Processed Result Workspace Block -->
  {#if cachedAudio}
    <div class="mb-5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 sm:p-5">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="text-[14px] font-semibold text-[var(--text-primary)]">
            Preview Waveform &amp; Mini Player
          </span>
          <span class="notion-pill pill-green">Auto-Cached</span>
        </div>

        <div class="flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-0.5 text-[12px]">
          <button
            type="button"
            onclick={() => (playMode = 'trimmed')}
            class="rounded px-2.5 py-1 font-medium transition-colors cursor-pointer {playMode === 'trimmed'
              ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
          >
            Sesudah ({cachedAudio.trimmedDuration.toFixed(1)}s)
          </button>
          {#if originalAudioUrl}
            <button
              type="button"
              onclick={() => (playMode = 'original')}
              class="rounded px-2.5 py-1 font-medium transition-colors cursor-pointer {playMode === 'original'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
            >
              Asli ({cachedAudio.originalDuration.toFixed(1)}s)
            </button>
          {/if}
        </div>
      </div>

      <!-- Crisp Notion-style minimal bar waveform -->
      <div class="mb-3.5 flex h-16 items-center gap-[2px] rounded-md border border-[var(--border-hairline)] bg-[var(--bg-callout)] px-3 py-2">
        {#each (playMode === 'original' ? cachedAudio.originalPeaks : cachedAudio.trimmedPeaks) as peak, idx (idx)}
          <div
            class="flex-1 rounded-full transition-all duration-150"
            style="height: {Math.max(8, Math.round(peak * 100))}%; background: {playMode === 'trimmed'
              ? 'var(--accent)'
              : 'var(--text-muted)'}; opacity: {peak < 0.08 ? 0.3 : 0.85};"
          ></div>
        {/each}
      </div>

      <!-- Native lightweight audio player -->
      {#if playMode === 'trimmed' && trimmedAudioUrl}
        <audio controls src={trimmedAudioUrl} class="h-10 w-full"></audio>
      {:else if playMode === 'original' && originalAudioUrl}
        <audio controls src={originalAudioUrl} class="h-10 w-full"></audio>
      {/if}

      <!-- 1-Click Primary Actions -->
      <div class="mt-4 flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-hairline)] pt-4">
        <div class="flex flex-wrap items-center gap-2">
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
            <span>Lanjut ke Load &amp; Preview</span>
            <Icon name="arrow-right" size={14} />
          </button>
        </div>

        <button
          type="button"
          class="notion-btn notion-btn-ghost text-[var(--text-secondary)]"
          onclick={handleReset}
          title="Hapus audio dari memori app"
        >
          <Icon name="trash" size={14} />
          <span>Hapus</span>
        </button>
      </div>
    </div>

    <!-- Notion Toggle: Speech Segments Table -->
    <div class="mb-3">
      <button
        type="button"
        onclick={() => (showSegments = !showSegments)}
        class="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[13.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
      >
        <Icon name={showSegments ? 'chevron-down' : 'chevron-right'} size={15} class="text-[var(--text-muted)]" />
        <span>Tabel Segmen Waktu (isi segments.json)</span>
        <span class="notion-pill pill-gray ml-1">{cachedAudio.segments.length} baris</span>
      </button>

      {#if showSegments}
        <div class="mt-1.5 overflow-x-auto rounded-[6px] border border-[var(--border-hairline)]">
          <table class="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr class="border-b border-[var(--border-hairline)] bg-[var(--bg-callout)] text-[var(--text-secondary)]">
                <th class="px-3 py-2 font-medium">#</th>
                <th class="px-3 py-2 font-medium">Mulai</th>
                <th class="px-3 py-2 font-medium">Selesai</th>
                <th class="px-3 py-2 font-medium">Durasi</th>
                <th class="px-3 py-2 font-medium">Jeda Setelah</th>
                <th class="px-3 py-2 font-medium">Catatan</th>
              </tr>
            </thead>
            <tbody>
              {#each cachedAudio.segments as seg (seg.index)}
                <tr class="border-b border-[var(--border-hairline)] last:border-b-0 hover:bg-[var(--bg-hover)]">
                  <td class="px-3 py-1.5 font-mono-notion text-[var(--text-muted)]">{seg.index}</td>
                  <td class="px-3 py-1.5 font-mono-notion">{seg.start.toFixed(2)}s</td>
                  <td class="px-3 py-1.5 font-mono-notion">{seg.end.toFixed(2)}s</td>
                  <td class="px-3 py-1.5 font-mono-notion">{seg.duration.toFixed(2)}s</td>
                  <td class="px-3 py-1.5 font-mono-notion">{seg.pauseAfter.toFixed(2)}s</td>
                  <td class="px-3 py-1.5">
                    {#if seg.isDramaticPause}
                      <span class="notion-pill pill-amber">Jeda Dramatis</span>
                    {:else}
                      <span class="notion-pill pill-gray">Normal</span>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </div>
  {/if}

  <!-- Notion Toggle: Optional Advanced Settings (Zero clutter by default) -->
  <div class="mb-6">
    <button
      type="button"
      onclick={() => (showAdvanced = !showAdvanced)}
      class="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[13.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
    >
      <Icon name={showAdvanced ? 'chevron-down' : 'chevron-right'} size={15} class="text-[var(--text-muted)]" />
      <span>Pengaturan Deteksi Jeda (Opsional)</span>
    </button>

    {#if showAdvanced}
      <div class="mt-2 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-4">
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <label class="block text-[12.5px]">
            <span class="text-[var(--text-secondary)]">Ambang Sunyi (dB): <strong class="font-mono-notion text-[var(--text-primary)]">{settings.silenceThresholdDb} dB</strong></span>
            <input
              type="range"
              min="-55"
              max="-20"
              step="1"
              bind:value={settings.silenceThresholdDb}
              class="notion-range mt-2 w-full"
            />
          </label>
          <label class="block text-[12.5px]">
            <span class="text-[var(--text-secondary)]">Pangkas jeda &gt; <strong class="font-mono-notion text-[var(--text-primary)]">{settings.maxPauseSec.toFixed(2)}s</strong></span>
            <input
              type="range"
              min="0.2"
              max="1.0"
              step="0.05"
              bind:value={settings.maxPauseSec}
              class="notion-range mt-2 w-full"
            />
          </label>
          <label class="block text-[12.5px]">
            <span class="text-[var(--text-secondary)]">Target jeda rapi: <strong class="font-mono-notion text-[var(--text-primary)]">{settings.targetPauseSec.toFixed(2)}s</strong></span>
            <input
              type="range"
              min="0.1"
              max="0.4"
              step="0.02"
              bind:value={settings.targetPauseSec}
              class="notion-range mt-2 w-full"
            />
          </label>
        </div>

        <div class="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3">
          <label class="inline-flex items-center gap-2 text-[13px] text-[var(--text-primary)] cursor-pointer">
            <input
              type="checkbox"
              bind:checked={settings.preserveDramaticPause}
              class="accent-[var(--accent)]"
            />
            <span>Pertahankan 1 jeda dramatis ({settings.dramaticPauseSec}s)</span>
          </label>
          {#if selectedFile}
            <button
              type="button"
              class="notion-btn"
              disabled={processing}
              onclick={handleReprocess}
            >
              <Icon name="refresh" size={13} />
              <span>Terapkan &amp; Proses Ulang</span>
            </button>
          {/if}
        </div>
      </div>
    {/if}
  </div>

  <!-- Notion Callout Tip -->
  <div class="notion-callout flex items-start gap-3 text-[13.5px] text-[var(--text-secondary)]">
    <Icon name="sparkles" size={16} class="mt-0.5 shrink-0 text-[var(--accent)]" />
    <div>
      <strong class="font-medium text-[var(--text-primary)]">Alur Kilat:</strong>
      Unduh <code class="font-mono-notion text-[12.5px]">vo-ready.zip</code> lalu unggah langsung ke <strong>Antigravity Mobile</strong>. Audio rapi ini juga otomatis disimpan di IndexedDB browser sehingga langsung siap dipakai di <strong>Tab 3: Render MP4</strong>.
    </div>
  </div>
</div>
