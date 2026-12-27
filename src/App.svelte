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
    RepoRecord,
    SceneRuntimeError,
  } from './types/stage';
  import {
    clearCachedAudio,
    deleteRepoRecord,
    getPref,
    listRepoRecords,
    loadCachedAudio,
    saveCachedAudio,
    saveRepoRecord,
    setPref,
  } from './lib/storage';
  import { ensureVirtualStageServiceWorker } from './lib/virtualStage';
  import {
    checkWebCodecsSupport,
    inspectSceneIframe,
    type StageInspection,
  } from './lib/gpuRenderer';

  let activeTab = $state<ActiveTab>('audio');
  let darkMode = $state(false);
  let sidebarOpen = $state(true);
  let mobileDrawerOpen = $state(false);
  let showContractToggle = $state(false);

  let cachedAudio = $state<CachedAudioEntry | null>(null);
  let recentRepos = $state<RepoRecord[]>([]);
  let loadedScene = $state<LoadedScene | null>(null);
  let aspectPreset = $state<AspectPreset>('auto');
  let stageInspection = $state<StageInspection | null>(null);
  let runtimeErrors = $state<SceneRuntimeError[]>([]);
  let renderOutput = $state<RenderOutput | null>(null);
  let swActive = $state(false);

  let iframeEl = $state<HTMLIFrameElement | null>(null);
  let previewTabRef = $state<{ selectSavedRepo: (r: RepoRecord) => void } | null>(null);

  let toastMsg = $state<string | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  const hwSupport = checkWebCodecsSupport();

  const effectiveAspect: ConcreteAspect = $derived(
    aspectPreset === 'auto'
      ? (stageInspection?.detectedAspect ?? '9:16')
      : aspectPreset
  );

  const tabMeta: Record<ActiveTab, { num: string; title: string; short: string }> = {
    audio: { num: '1', title: 'Audio Prep', short: 'Audio' },
    preview: { num: '2', title: 'Load & Preview', short: 'Preview' },
    render: { num: '3', title: 'Render MP4', short: 'Render' },
  };

  function notify(msg: string) {
    toastMsg = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMsg = null;
    }, 3200);
  }

  function applyTheme(isDark: boolean) {
    darkMode = isDark;
    document.documentElement.classList.toggle('dark', isDark);
    setPref('theme', isDark ? 'dark' : 'light');
  }

  function handleIframeLoad() {
    // Give inline ES modules / Three.js a short tick to attach window.__stage
    const runInspect = () => {
      const info = inspectSceneIframe(
        iframeEl,
        cachedAudio?.trimmedDuration
      );
      stageInspection = info;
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
    notify('Cache audio dibersihkan');
  }

  async function handleRepoUsed(record: RepoRecord) {
    await saveRepoRecord(record);
    recentRepos = await listRepoRecords();
  }

  async function handleDeleteRepo(id: string) {
    await deleteRepoRecord(id);
    recentRepos = await listRepoRecords();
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
    mobileDrawerOpen = false;
  }

  onMount(() => {
    // Hydrate IndexedDB & Service Worker in parallel
    (async () => {
      const [savedTheme, savedAudio, savedRepos, swOk] = await Promise.all([
        getPref<'light' | 'dark' | null>('theme', null),
        loadCachedAudio(),
        listRepoRecords(),
        ensureVirtualStageServiceWorker(),
      ]);

      if (savedTheme === 'dark') {
        applyTheme(true);
      } else {
        // Default selalu Putih Paper (Light Mode ala Notion)
        applyTheme(false);
      }

      cachedAudio = savedAudio;
      recentRepos = savedRepos;
      swActive = swOk;
    })();

    // Listen for uncaught errors forwarded from the Virtual Stage iframe bridge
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

<div class="flex min-h-dvh w-full bg-transparent text-[var(--text-primary)]">
  <!-- Desktop Notion Sidebar -->
  {#if sidebarOpen}
    <aside class="hidden lg:flex lg:sticky lg:top-0 lg:h-dvh w-[244px] shrink-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] select-none">
      <!-- Workspace Header -->
      <div class="flex h-[45px] items-center justify-between px-3">
        <div class="flex items-center gap-2 min-w-0">
          <div class="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] bg-[#37352F] text-[12px] font-bold text-white dark:bg-[#E5E5E3] dark:text-[#191919]">
            A
          </div>
          <div class="truncate">
            <span class="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
              Alvvane Stage
            </span>
          </div>
        </div>
        <button
          type="button"
          class="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          onclick={() => (sidebarOpen = false)}
          title="Tutup sidebar"
        >
          <Icon name="sidebar" size={15} />
        </button>
      </div>

      <!-- Navigation Body -->
      <div class="flex-1 overflow-y-auto px-2 py-2 space-y-5">
        <!-- Workflow Pages -->
        <div>
          <div class="px-2 pb-1 text-[11px] font-semibold tracking-[0.04em] uppercase text-[var(--text-muted)]">
            Workflow
          </div>
          <nav class="space-y-0.5">
            <button
              type="button"
              onclick={() => switchTab('audio')}
              class="flex w-full items-center justify-between rounded-[6px] px-2 py-1.5 text-[13.5px] transition-colors cursor-pointer {activeTab === 'audio'
                ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'}"
            >
              <span class="flex items-center gap-2">
                <Icon name="audio" size={15} />
                <span>1. Audio Prep</span>
              </span>
              {#if cachedAudio}
                <span class="h-2 w-2 rounded-full bg-[#4CAF50]" title="Audio siap"></span>
              {/if}
            </button>

            <button
              type="button"
              onclick={() => switchTab('preview')}
              class="flex w-full items-center justify-between rounded-[6px] px-2 py-1.5 text-[13.5px] transition-colors cursor-pointer {activeTab === 'preview'
                ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'}"
            >
              <span class="flex items-center gap-2">
                <Icon name="play" size={14} />
                <span>2. Load &amp; Preview</span>
              </span>
              {#if loadedScene}
                <span class="h-2 w-2 rounded-full bg-[#4CAF50]" title="Scene dimuat"></span>
              {/if}
            </button>

            <button
              type="button"
              onclick={() => switchTab('render')}
              class="flex w-full items-center justify-between rounded-[6px] px-2 py-1.5 text-[13.5px] transition-colors cursor-pointer {activeTab === 'render'
                ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'}"
            >
              <span class="flex items-center gap-2">
                <Icon name="film" size={15} />
                <span>3. Render MP4</span>
              </span>
              {#if renderOutput}
                <span class="h-2 w-2 rounded-full bg-[var(--accent)]" title="MP4 selesai"></span>
              {/if}
            </button>
          </nav>
        </div>

        <!-- Recent GitHub Repos -->
        <div>
          <div class="px-2 pb-1 text-[11px] font-semibold tracking-[0.04em] uppercase text-[var(--text-muted)]">
            Recent Repos
          </div>
          {#if recentRepos.length === 0}
            <div class="px-2 py-1 text-[12.5px] text-[var(--text-muted)]">
              Belum ada repo tersimpan
            </div>
          {:else}
            <div class="space-y-0.5">
              {#each recentRepos as rec (rec.id)}
                <div class="group flex items-center justify-between rounded-[6px] px-2 py-1 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                  <button
                    type="button"
                    class="flex flex-1 items-center gap-1.5 truncate text-left hover:text-[var(--text-primary)] cursor-pointer"
                    onclick={() => {
                      switchTab('preview');
                      previewTabRef?.selectSavedRepo(rec);
                    }}
                  >
                    <Icon name="github" size={13} class="shrink-0" />
                    <span class="truncate">{rec.owner}/{rec.repo}</span>
                  </button>
                  <button
                    type="button"
                    class="opacity-0 group-hover:opacity-100 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--pill-red-fg)] cursor-pointer"
                    onclick={() => handleDeleteRepo(rec.id)}
                    title="Hapus dari riwayat"
                  >
                    <Icon name="x" size={12} />
                  </button>
                </div>
              {/each}
            </div>
          {/if}
        </div>

        <!-- Stage Contract Reference Toggle -->
        <div>
          <button
            type="button"
            onclick={() => (showContractToggle = !showContractToggle)}
            class="flex w-full items-center gap-1.5 rounded-[6px] px-2 py-1 text-left text-[11px] font-semibold tracking-[0.04em] uppercase text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Icon name={showContractToggle ? 'chevron-down' : 'chevron-right'} size={12} />
            <span>Stage Contract</span>
          </button>

          {#if showContractToggle}
            <div class="mt-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-page)] p-2.5 font-mono-notion text-[11px] leading-relaxed text-[var(--text-secondary)]">
              <div class="font-semibold text-[var(--text-primary)]">window.__stage / __director</div>
              <div>· seek(sec)</div>
              <div>· play() / hideHud()</div>
              <div>· getDuration?()</div>
              <div>· renderAudioMixWav?()</div>
              <div class="mt-1.5 font-semibold text-[var(--text-primary)]">Canvas Layers</div>
              <div>· #webgl-canvas</div>
              <div>· #caption-canvas</div>
            </div>
          {/if}
        </div>
      </div>

      <!-- Sidebar Footer -->
      <div class="border-t border-[var(--border-hairline)] p-2.5 space-y-2">
        <div class="flex items-center justify-between px-1 text-[11.5px] text-[var(--text-muted)]">
          <span class="flex items-center gap-1.5">
            <span class="h-1.5 w-1.5 rounded-full {hwSupport.videoEncoder ? 'bg-[#4CAF50]' : 'bg-[#E5A00D]'}"></span>
            <span>{hwSupport.videoEncoder ? 'WebCodecs GPU' : 'MediaRecorder'}</span>
          </span>
          <span>{swActive ? 'SW Ready' : 'SW Init'}</span>
        </div>

        <button
          type="button"
          onclick={() => applyTheme(!darkMode)}
          class="flex w-full items-center justify-between rounded-[6px] px-2 py-1.5 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <span class="flex items-center gap-2">
            <Icon name={darkMode ? 'sun' : 'moon'} size={14} />
            <span>{darkMode ? 'Light Mode' : 'Dark Mode'}</span>
          </span>
          <span class="text-[11px] text-[var(--text-muted)]">v3.0</span>
        </button>
      </div>
    </aside>
  {/if}

  <!-- Mobile Drawer Overlay -->
  {#if mobileDrawerOpen}
    <div class="fixed inset-0 z-40 flex lg:hidden">
      <button
        type="button"
        class="fixed inset-0 bg-black/35"
        onclick={() => (mobileDrawerOpen = false)}
        aria-label="Tutup menu"
      ></button>
      <div class="relative z-10 flex w-[264px] max-w-[82vw] flex-col bg-[var(--bg-sidebar)] border-r border-[var(--border-hairline)] shadow-lg">
        <div class="flex h-[48px] items-center justify-between border-b border-[var(--border-hairline)] px-3.5">
          <div class="flex items-center gap-2">
            <div class="flex h-6 w-6 items-center justify-center rounded-[5px] bg-[#37352F] text-[12px] font-bold text-white dark:bg-[#E5E5E3] dark:text-[#191919]">
              A
            </div>
            <span class="text-[14px] font-semibold">Alvvane Stage</span>
          </div>
          <button
            type="button"
            class="rounded p-1 text-[var(--text-secondary)]"
            onclick={() => (mobileDrawerOpen = false)}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div class="flex-1 overflow-y-auto p-3 space-y-4">
          <div class="space-y-1">
            <div class="px-2 pb-1 text-[11px] font-semibold uppercase text-[var(--text-muted)]">Workflow</div>
            {#each (['audio', 'preview', 'render'] as ActiveTab[]) as tab (tab)}
              <button
                type="button"
                onclick={() => switchTab(tab)}
                class="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-[14px] {activeTab === tab
                  ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)]'}"
              >
                <span>{tabMeta[tab].num}. {tabMeta[tab].title}</span>
              </button>
            {/each}
          </div>

          {#if recentRepos.length > 0}
            <div class="space-y-1">
              <div class="px-2 pb-1 text-[11px] font-semibold uppercase text-[var(--text-muted)]">Recent Repos</div>
              {#each recentRepos as rec (rec.id)}
                <button
                  type="button"
                  onclick={() => {
                    switchTab('preview');
                    previewTabRef?.selectSavedRepo(rec);
                  }}
                  class="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] text-[var(--text-secondary)]"
                >
                  <Icon name="github" size={13} />
                  <span class="truncate">{rec.owner}/{rec.repo}</span>
                </button>
              {/each}
            </div>
          {/if}
        </div>

        <div class="border-t border-[var(--border-hairline)] p-3">
          <button
            type="button"
            onclick={() => applyTheme(!darkMode)}
            class="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-[13.5px] text-[var(--text-secondary)]"
          >
            <Icon name={darkMode ? 'sun' : 'moon'} size={15} />
            <span>{darkMode ? 'Ganti ke Light Mode' : 'Ganti ke Dark Mode'}</span>
          </button>
        </div>
      </div>
    </div>
  {/if}

  <!-- Main Notion Document Area -->
  <div class="flex min-w-0 flex-1 flex-col">
    <!-- Top Notion Breadcrumb Bar -->
    <header class="sticky top-0 z-20 flex h-[45px] items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-page)]/95 px-3 sm:px-4 backdrop-blur-xs">
      <div class="flex items-center gap-1.5 min-w-0 text-[13.5px]">
        <!-- Desktop sidebar opener when collapsed -->
        {#if !sidebarOpen}
          <button
            type="button"
            class="hidden lg:inline-flex rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            onclick={() => (sidebarOpen = true)}
            title="Buka sidebar"
          >
            <Icon name="sidebar" size={15} />
          </button>
        {/if}

        <!-- Mobile drawer trigger -->
        <button
          type="button"
          class="inline-flex lg:hidden rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          onclick={() => (mobileDrawerOpen = true)}
          aria-label="Menu workspace"
        >
          <Icon name="sidebar" size={16} />
        </button>

        <span class="truncate text-[var(--text-secondary)] hidden sm:inline">Alvvane Stage</span>
        <span class="text-[var(--text-muted)] hidden sm:inline">/</span>
        <span class="truncate font-medium text-[var(--text-primary)]">
          {tabMeta[activeTab].num}. {tabMeta[activeTab].title}
        </span>
      </div>

      <!-- Compact Notion Header Status Pills -->
      <div class="flex items-center gap-1.5">
        {#if cachedAudio}
          <button
            type="button"
            onclick={() => switchTab('audio')}
            class="notion-pill pill-green hidden sm:inline-flex cursor-pointer"
          >
            VO {cachedAudio.trimmedDuration.toFixed(1)}s
          </button>
        {/if}
        {#if loadedScene}
          <button
            type="button"
            onclick={() => switchTab('preview')}
            class="notion-pill pill-blue max-w-[140px] truncate cursor-pointer"
          >
            {loadedScene.name}
          </button>
        {/if}
        <button
          type="button"
          onclick={() => applyTheme(!darkMode)}
          class="inline-flex rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          title={darkMode ? 'Light Mode' : 'Dark Mode'}
        >
          <Icon name={darkMode ? 'sun' : 'moon'} size={15} />
        </button>
      </div>
    </header>

    <!-- Main Scrollable Content -->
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
        when moving between Tab 2 (Preview) and Tab 3 (Render MP4).
      -->
      <div
        class={activeTab === 'preview'
          ? 'block'
          : 'fixed left-0 top-0 h-[640px] w-[360px] overflow-hidden opacity-[0.001] pointer-events-none -z-10'}
        aria-hidden={activeTab !== 'preview'}
      >
        <PreviewTab
          bind:this={previewTabRef}
          bind:iframeEl
          {loadedScene}
          {recentRepos}
          {stageInspection}
          {runtimeErrors}
          {aspectPreset}
          {effectiveAspect}
          onSceneLoaded={handleSceneLoaded}
          onRepoUsed={handleRepoUsed}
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
</div>

<!-- Mobile Bottom 3-Tab Linear Bar (Notion clean mobile chrome) -->
<nav
  aria-label="Navigasi Alvvane Stage"
  class="fixed bottom-0 inset-x-0 z-30 flex lg:hidden items-center justify-around border-t border-[var(--border-hairline)] bg-[var(--bg-page)]/95 px-2 pt-1.5 pb-safe backdrop-blur-md"
>
  <button
    type="button"
    onclick={() => switchTab('audio')}
    class="flex flex-1 flex-col items-center gap-0.5 rounded-[6px] py-1.5 text-[11.5px] transition-colors {activeTab === 'audio'
      ? 'bg-[var(--bg-active)] font-semibold text-[var(--text-primary)]'
      : 'text-[var(--text-secondary)]'}"
  >
    <div class="relative">
      <Icon name="audio" size={17} />
      {#if cachedAudio}
        <span class="absolute -right-1.5 -top-0.5 h-2 w-2 rounded-full bg-[#4CAF50]"></span>
      {/if}
    </div>
    <span>1. Audio</span>
  </button>

  <button
    type="button"
    onclick={() => switchTab('preview')}
    class="flex flex-1 flex-col items-center gap-0.5 rounded-[6px] py-1.5 text-[11.5px] transition-colors {activeTab === 'preview'
      ? 'bg-[var(--bg-active)] font-semibold text-[var(--text-primary)]'
      : 'text-[var(--text-secondary)]'}"
  >
    <div class="relative">
      <Icon name="play" size={17} />
      {#if loadedScene}
        <span class="absolute -right-1.5 -top-0.5 h-2 w-2 rounded-full bg-[#4CAF50]"></span>
      {/if}
    </div>
    <span>2. Preview</span>
  </button>

  <button
    type="button"
    onclick={() => switchTab('render')}
    class="flex flex-1 flex-col items-center gap-0.5 rounded-[6px] py-1.5 text-[11.5px] transition-colors {activeTab === 'render'
      ? 'bg-[var(--bg-active)] font-semibold text-[var(--text-primary)]'
      : 'text-[var(--text-secondary)]'}"
  >
    <div class="relative">
      <Icon name="film" size={17} />
      {#if renderOutput}
        <span class="absolute -right-1.5 -top-0.5 h-2 w-2 rounded-full bg-[var(--accent)]"></span>
      {/if}
    </div>
    <span>3. Render</span>
  </button>
</nav>

<!-- Subtle Notion Toast Notification -->
{#if toastMsg}
  <div class="fixed bottom-20 lg:bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-[6px] bg-[#2F2F2F] px-3.5 py-2 text-[13px] font-medium text-white shadow-md dark:bg-[#E5E5E3] dark:text-[#191919] whitespace-nowrap max-w-[92vw] truncate">
    {toastMsg}
  </div>
{/if}
