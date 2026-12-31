<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from './components/Icon.svelte';
  import AudioPrepTab from './components/AudioPrepTab.svelte';
  import PreviewTab from './components/PreviewTab.svelte';
  import RenderTab from './components/RenderTab.svelte';
  import type {
    ActiveTab,
    AspectPreset,
    CachedAudioEntry,
    ConcreteAspect,
    LoadedScene,
    RenderOutput,
    SceneRuntimeError,
  } from './types/stage';
  import {
    clearCachedAudio,
    getPref,
    loadCachedAudio,
    saveCachedAudio,
    setPref,
  } from './lib/storage';
  import { ensureVirtualStageServiceWorker } from './lib/virtualStage';
  import {
    inspectSceneIframe,
    type StageInspection,
  } from './lib/gpuRenderer';

  let activeTab = $state<ActiveTab>('audio');
  let darkMode = $state(false);

  let cachedAudio = $state<CachedAudioEntry | null>(null);
  let loadedScene = $state<LoadedScene | null>(null);
  let aspectPreset = $state<AspectPreset>('auto');
  let stageInspection = $state<StageInspection | null>(null);
  let runtimeErrors = $state<SceneRuntimeError[]>([]);
  let renderOutput = $state<RenderOutput | null>(null);

  let iframeEl = $state<HTMLIFrameElement | null>(null);

  let toastMsg = $state<string | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  const effectiveAspect: ConcreteAspect = $derived(
    aspectPreset === 'auto'
      ? (stageInspection?.detectedAspect ?? '9:16')
      : aspectPreset
  );

  function notify(msg: string) {
    toastMsg = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMsg = null;
    }, 2600);
  }

  function applyTheme(isDark: boolean) {
    darkMode = isDark;
    document.documentElement.classList.toggle('dark', isDark);
    setPref('theme', isDark ? 'dark' : 'light');
  }

  function handleIframeLoad() {
    const runInspect = () => {
      stageInspection = inspectSceneIframe(
        iframeEl,
        cachedAudio?.trimmedDuration
      );
    };
    runInspect();
    setTimeout(runInspect, 250);
    setTimeout(runInspect, 900);
  }

  async function handleAudioReady(entry: CachedAudioEntry) {
    cachedAudio = entry;
    await saveCachedAudio(entry);
  }

  async function handleClearAudio() {
    cachedAudio = null;
    await clearCachedAudio();
    notify('Audio dihapus');
  }

  function handleSceneLoaded(scene: LoadedScene) {
    loadedScene = scene;
    stageInspection = null;
    runtimeErrors = [];
    if (renderOutput?.url) {
      URL.revokeObjectURL(renderOutput.url);
    }
    renderOutput = null;
  }

  function switchTab(tab: ActiveTab) {
    activeTab = tab;
  }

  onMount(() => {
    (async () => {
      const [savedTheme, savedAudio] = await Promise.all([
        getPref<'light' | 'dark' | null>('theme', null),
        loadCachedAudio(),
        ensureVirtualStageServiceWorker(),
      ]);

      applyTheme(savedTheme === 'dark');
      cachedAudio = savedAudio;
    })();

    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const d = ev.data;
      if (!d || !d.__alvvaneStageError) return;
      if (loadedScene && d.sessionId && d.sessionId !== loadedScene.sessionId) return;

      runtimeErrors = [
        ...runtimeErrors.slice(-14),
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          type: d.type || 'error',
          message: String(d.message || 'Unknown scene error'),
          source: d.source || undefined,
          line: d.line || undefined,
          col: d.col || undefined,
          stack: d.stack || undefined,
        },
      ];
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });
</script>

<div class="flex min-h-dvh w-full flex-col bg-transparent text-[var(--text-primary)]">
  <!-- Compact Single-Row Top Bar -->
  <header class="sticky top-0 z-20 border-b border-[var(--border-hairline)] bg-[var(--bg-page)]/95 backdrop-blur-xs">
    <div class="mx-auto flex h-12 w-full max-w-[680px] items-center justify-between gap-2 px-3 sm:px-5">
      <!-- Brand -->
      <div class="flex items-center gap-2 shrink-0">
        <div class="flex h-6 w-6 items-center justify-center rounded-[5px] bg-[#2F2E2A] text-[12px] font-bold text-white dark:bg-[#E5E5E3] dark:text-[#191919]">
          A
        </div>
        <span class="hidden sm:inline text-[13.5px] font-semibold tracking-[-0.01em]">
          Alvvane Stage
        </span>
      </div>

      <!-- 3-Step Segmented Tabs -->
      <nav aria-label="Tahap" class="flex items-center gap-0.5 rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-callout)] p-0.5 text-[12.5px]">
        <button
          type="button"
          onclick={() => switchTab('audio')}
          class="flex items-center gap-1.5 rounded-[5px] px-2.5 sm:px-3 py-1 transition-colors cursor-pointer {activeTab === 'audio'
            ? 'bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-2xs'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        >
          <span>1. Audio</span>
          {#if cachedAudio}
            <span class="h-1.5 w-1.5 rounded-full bg-[#4CAF50]"></span>
          {/if}
        </button>

        <button
          type="button"
          onclick={() => switchTab('preview')}
          class="flex items-center gap-1.5 rounded-[5px] px-2.5 sm:px-3 py-1 transition-colors cursor-pointer {activeTab === 'preview'
            ? 'bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-2xs'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        >
          <span>2. Preview</span>
          {#if loadedScene}
            <span class="h-1.5 w-1.5 rounded-full bg-[#4CAF50]"></span>
          {/if}
        </button>

        <button
          type="button"
          onclick={() => switchTab('render')}
          class="flex items-center gap-1.5 rounded-[5px] px-2.5 sm:px-3 py-1 transition-colors cursor-pointer {activeTab === 'render'
            ? 'bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-2xs'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        >
          <span>3. Render</span>
          {#if renderOutput}
            <span class="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"></span>
          {/if}
        </button>
      </nav>

      <!-- Theme Toggle -->
      <button
        type="button"
        onclick={() => applyTheme(!darkMode)}
        class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
        title={darkMode ? 'Light Mode' : 'Dark Mode'}
        aria-label={darkMode ? 'Light Mode' : 'Dark Mode'}
      >
        <Icon name={darkMode ? 'sun' : 'moon'} size={15} />
      </button>
    </div>
  </header>

  <!-- Main Content -->
  <main class="relative flex-1">
    {#if activeTab === 'audio'}
      <AudioPrepTab
        {cachedAudio}
        onAudioReady={handleAudioReady}
        onClearAudio={handleClearAudio}
        onGoNext={() => switchTab('preview')}
        {notify}
      />
    {/if}

    <!--
      Keep PreviewTab mounted continuously (off-opacity behind when inactive)
      so the same-origin WebGL stage <iframe> NEVER reloads or throttles
      when moving between Preview and Render.
    -->
    <div
      class={activeTab === 'preview'
        ? 'block'
        : 'fixed left-0 top-0 h-[640px] w-[360px] overflow-hidden opacity-[0.001] pointer-events-none -z-10'}
      aria-hidden={activeTab !== 'preview'}
    >
      <PreviewTab
        bind:iframeEl
        {loadedScene}
        {stageInspection}
        {runtimeErrors}
        {aspectPreset}
        {effectiveAspect}
        onSceneLoaded={handleSceneLoaded}
        onAspectChange={(p) => (aspectPreset = p)}
        onClearErrors={() => (runtimeErrors = [])}
        onIframeLoad={handleIframeLoad}
        onGoNext={() => switchTab('render')}
        {notify}
      />
    </div>

    {#if activeTab === 'render'}
      <RenderTab
        {loadedScene}
        {stageInspection}
        {cachedAudio}
        {effectiveAspect}
        {iframeEl}
        {renderOutput}
        onRenderComplete={(out) => (renderOutput = out)}
        onGoToPreview={() => switchTab('preview')}
        {notify}
      />
    {/if}
  </main>
</div>

{#if toastMsg}
  <div class="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-[6px] bg-[#2F2F2F] px-3 py-1.5 text-[12.5px] font-medium text-white shadow-md dark:bg-[#E5E5E3] dark:text-[#191919] whitespace-nowrap max-w-[92vw] truncate">
    {toastMsg}
  </div>
{/if}
