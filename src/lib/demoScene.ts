import type { LoadedScene } from '../types/stage';
import { finalizeVirtualScene } from './sceneLoader';

const DEMO_CAPTION = `Kenapa animasi 2D-in-3D bisa dirender dalam 30 detik langsung dari HP?

Karena seluruh frame digambar oleh GPU perangkat sendiri pakai WebCodecs — tanpa antre server cloud, tanpa Blender, dan tanpa edit manual!

Simpan video ini kalau kamu lagi bikin konten storytelling pakai AI Prompt.

#AlvvaneStage #AlvvaneStudio #AIAnimation #WebCodecs`;

const DEMO_HTML = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Alvvane Stage — Demo 2D-in-3D Diorama</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: #14171f; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  #stage-wrap { position: relative; width: 100%; height: 100%; }
  canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  #hud {
    position: absolute; top: 14px; left: 14px; right: 14px;
    display: flex; justify-content: space-between; align-items: center;
    pointer-events: none; z-index: 10;
  }
  .hud-pill {
    background: rgba(20, 23, 31, 0.72); color: #f7f7f5;
    border: 1px solid rgba(255,255,255,0.14); border-radius: 999px;
    padding: 5px 11px; font-size: 11px; font-weight: 600; letter-spacing: 0.02em;
    backdrop-filter: blur(8px);
  }
</style>
</head>
<body>
<div id="stage-wrap">
  <canvas id="webgl-canvas" width="1080" height="1920"></canvas>
  <canvas id="caption-canvas" width="1080" height="1920"></canvas>
  <div id="hud">
    <span class="hud-pill">DEMO SCENE · 9:16</span>
    <span class="hud-pill" id="hud-time">0.00s / 8.00s</span>
  </div>
</div>
<script>
(function(){
  const TOTAL_DURATION = 8.0;
  const W = 1080, H = 1920;
  const bgCanvas = document.getElementById('webgl-canvas');
  const capCanvas = document.getElementById('caption-canvas');
  const hud = document.getElementById('hud');
  const hudTime = document.getElementById('hud-time');
  const ctx = bgCanvas.getContext('2d');
  const cctx = capCanvas.getContext('2d');

  const CAPTIONS = [
    { start: 0.1, end: 1.5, text: 'TANPA BLENDER!', accent: '#FBBF24' },
    { start: 1.6, end: 3.2, text: '100% AI PROMPT', accent: '#60A5FA' },
    { start: 3.3, end: 5.0, text: 'DIORAMA 3D + 2D', accent: '#34D399' },
    { start: 5.1, end: 6.6, text: 'RENDER GPU KILAT', accent: '#F472B6' },
    { start: 6.7, end: 7.9, text: 'ALVVANE STAGE', accent: '#FBBF24' },
  ];

  let currentTime = 0;
  let playing = false;
  let rafId = 0;
  let lastPerf = 0;

  function drawIsoBlock(cx, cy, w, d, h, topCol, leftCol, rightCol) {
    // Top face
    ctx.beginPath();
    ctx.moveTo(cx, cy - h);
    ctx.lineTo(cx + w, cy - h + d * 0.5);
    ctx.lineTo(cx, cy - h + d);
    ctx.lineTo(cx - w, cy - h + d * 0.5);
    ctx.closePath();
    ctx.fillStyle = topCol;
    ctx.fill();

    // Left face
    ctx.beginPath();
    ctx.moveTo(cx - w, cy - h + d * 0.5);
    ctx.lineTo(cx, cy - h + d);
    ctx.lineTo(cx, cy + d);
    ctx.lineTo(cx - w, cy + d * 0.5);
    ctx.closePath();
    ctx.fillStyle = leftCol;
    ctx.fill();

    // Right face
    ctx.beginPath();
    ctx.moveTo(cx + w, cy - h + d * 0.5);
    ctx.lineTo(cx, cy - h + d);
    ctx.lineTo(cx, cy + d);
    ctx.lineTo(cx + w, cy + d * 0.5);
    ctx.closePath();
    ctx.fillStyle = rightCol;
    ctx.fill();
  }

  function drawStickman(x, y, t, scale) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    const bounce = Math.abs(Math.sin(t * 7)) * 12;
    const armWave = Math.sin(t * 6) * 0.45;
    ctx.translate(0, -bounce);

    // Shadow on diorama floor
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath();
    ctx.ellipse(0, 128 + bounce, 44, 14, 0, 0, Math.PI * 2);
    ctx.fill();

    // Flat 2D crisp stickman (zero 3D shading, Paper-Mario style)
    ctx.strokeStyle = '#18181B';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 14;

    // Legs
    const stride = Math.sin(t * 7) * 26;
    ctx.beginPath();
    ctx.moveTo(0, 56);
    ctx.lineTo(-22 + stride * 0.4, 122);
    ctx.moveTo(0, 56);
    ctx.lineTo(22 - stride * 0.4, 122);
    ctx.stroke();

    // Body
    ctx.beginPath();
    ctx.moveTo(0, -14);
    ctx.lineTo(0, 58);
    ctx.stroke();

    // Arms
    ctx.beginPath();
    ctx.moveTo(0, 6);
    ctx.lineTo(-48, 34 - Math.sin(t * 6) * 18);
    ctx.moveTo(0, 6);
    ctx.lineTo(54, -22 - armWave * 45);
    ctx.stroke();

    // Head
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(0, -50, 38, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 12;
    ctx.stroke();

    // Expressive eyes + smile
    ctx.fillStyle = '#18181B';
    ctx.beginPath();
    ctx.arc(-12, -55, 5, 0, Math.PI * 2);
    ctx.arc(14, -55, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(2, -43, 13, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();

    ctx.restore();
  }

  function renderFrame(sec) {
    currentTime = Math.max(0, Math.min(TOTAL_DURATION, sec));
    const p = currentTime / TOTAL_DURATION;

    // Animated sky gradient (warm sunrise -> golden dusk)
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    if (p < 0.5) {
      sky.addColorStop(0, '#1E3A5F');
      sky.addColorStop(0.55, '#3B6E9C');
      sky.addColorStop(1, '#E8C59E');
    } else {
      sky.addColorStop(0, '#18243E');
      sky.addColorStop(0.55, '#5B4E7A');
      sky.addColorStop(1, '#E59A6C');
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Subtle sun / moon orb
    const sunX = 220 + p * 640;
    const sunY = 390 - Math.sin(p * Math.PI) * 140;
    ctx.fillStyle = 'rgba(255, 244, 214, 0.92)';
    ctx.beginPath();
    ctx.arc(sunX, sunY, 92, 0, Math.PI * 2);
    ctx.fill();

    // Camera kinetic orbit + zoom sway
    const zoom = 1.0 + Math.sin(p * Math.PI) * 0.12;
    const panX = Math.sin(p * Math.PI * 2) * 58;
    const panY = Math.cos(p * Math.PI) * 24;

    ctx.save();
    ctx.translate(W / 2 + panX, H * 0.56 + panY);
    ctx.scale(zoom, zoom);

    // Floating 3D diorama island slab
    drawIsoBlock(0, 210, 410, 310, 88, '#D7D2C5', '#8C8476', '#696257');
    drawIsoBlock(0, 122, 390, 290, 22, '#6BA368', '#4F7D4C', '#3F663D');

    // Architectural studio tower & cozy block buildings
    drawIsoBlock(-160, 40, 110, 90, 250, '#F5EFE6', '#C8BFB1', '#A69C8E');
    drawIsoBlock(-160, -210, 118, 96, 26, '#D95D39', '#B24526', '#8E351C');

    drawIsoBlock(150, 75, 105, 86, 175, '#EAE4D8', '#C2B9AA', '#9E9587');
    drawIsoBlock(150, -100, 112, 92, 24, '#2383E2', '#1B68B5', '#15518E');

    // Warm glowing windows on studio tower
    ctx.fillStyle = '#FDE68A';
    for (let row = 0; row < 3; row++) {
      ctx.fillRect(-130, -140 + row * 54, 28, 30);
      ctx.fillRect(-90, -120 + row * 54, 28, 30);
    }

    // Center hero stage pedestal
    drawIsoBlock(0, 118, 120, 92, 36, '#F7F7F5', '#D6D4CE', '#B8B5AE');

    // Flat 2D stickman character standing right on the 3D diorama!
    drawStickman(0, -15, currentTime, 1.38);

    ctx.restore();

    // Render crisp kinetic captions on #caption-canvas
    cctx.clearRect(0, 0, W, H);

    // Top opening hook badge (0 - 2.6s)
    if (currentTime < 2.6) {
      const alpha = currentTime > 2.2 ? (2.6 - currentTime) / 0.4 : 1;
      cctx.save();
      cctx.globalAlpha = Math.max(0, alpha);
      cctx.fillStyle = 'rgba(24, 24, 27, 0.85)';
      cctx.beginPath();
      cctx.roundRect(140, 150, 800, 108, 22);
      cctx.fill();
      cctx.fillStyle = '#FFFFFF';
      cctx.font = '800 44px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      cctx.textAlign = 'center';
      cctx.textBaseline = 'middle';
      cctx.fillText('ALVVANE STAGE · DEMO 2D-IN-3D', W / 2, 204);
      cctx.restore();
    }

    const active = CAPTIONS.find((c) => currentTime >= c.start && currentTime <= c.end);
    if (active) {
      const localT = currentTime - active.start;
      const pop = localT < 0.12 ? 0.86 + (localT / 0.12) * 0.14 : 1;
      cctx.save();
      cctx.translate(W / 2, H * 0.78);
      cctx.scale(pop, pop);
      cctx.font = '900 88px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      cctx.textAlign = 'center';
      cctx.textBaseline = 'middle';
      cctx.lineJoin = 'round';
      cctx.lineWidth = 22;
      cctx.strokeStyle = '#111827';
      cctx.strokeText(active.text, 0, 0);
      cctx.fillStyle = active.accent;
      cctx.fillText(active.text, 0, 0);
      cctx.restore();
    }

    hudTime.textContent = currentTime.toFixed(2) + 's / ' + TOTAL_DURATION.toFixed(2) + 's';
  }

  function loop(now) {
    if (!playing) return;
    if (!lastPerf) lastPerf = now;
    const dt = (now - lastPerf) / 1000;
    lastPerf = now;
    let next = currentTime + dt;
    if (next >= TOTAL_DURATION) next = 0;
    renderFrame(next);
    rafId = requestAnimationFrame(loop);
  }

  // Synthesize gentle ambient BGM + beat click as base64 WAV for renderAudioMixWav()
  async function renderAudioMixWav() {
    const sr = 48000;
    const len = Math.floor(sr * TOTAL_DURATION);
    const left = new Float32Array(len);
    const right = new Float32Array(len);
    const notes = [261.63, 329.63, 392.0, 523.25];
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const chordIdx = Math.floor(t / 2) % notes.length;
      const f = notes[chordIdx];
      const env = Math.min(1, t / 0.3, (TOTAL_DURATION - t) / 0.4);
      const pad = (Math.sin(2 * Math.PI * f * t) * 0.12 + Math.sin(2 * Math.PI * (f * 1.5) * t) * 0.06) * env;
      const beatFrac = t % 0.5;
      const click = beatFrac < 0.03 ? Math.sin(2 * Math.PI * 140 * beatFrac) * (1 - beatFrac / 0.03) * 0.16 : 0;
      left[i] = pad + click;
      right[i] = pad * 0.96 + click;
    }
    const dataSize = len * 4;
    const buf = new ArrayBuffer(44 + dataSize);
    const dv = new DataView(buf);
    const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); dv.setUint32(4, 36 + dataSize, true); ws(8, 'WAVE');
    ws(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
    dv.setUint16(22, 2, true); dv.setUint32(24, sr, true); dv.setUint32(28, sr * 4, true);
    dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
    ws(36, 'data'); dv.setUint32(40, dataSize, true);
    let off = 44;
    for (let i = 0; i < len; i++) {
      dv.setInt16(off, Math.max(-1, Math.min(1, left[i])) * 32767, true); off += 2;
      dv.setInt16(off, Math.max(-1, Math.min(1, right[i])) * 32767, true); off += 2;
    }
    const bytes = new Uint8Array(buf);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  const controller = {
    seek(sec) {
      playing = false;
      cancelAnimationFrame(rafId);
      renderFrame(sec);
    },
    play() {
      if (playing) return;
      playing = true;
      lastPerf = 0;
      rafId = requestAnimationFrame(loop);
    },
    pause() {
      playing = false;
      cancelAnimationFrame(rafId);
    },
    hideHud() {
      hud.style.display = 'none';
    },
    showHud() {
      hud.style.display = 'flex';
    },
    getDuration() {
      return TOTAL_DURATION;
    },
    renderAudioMixWav,
  };

  window.__stage = controller;
  window.__director = controller;
  renderFrame(0.6);
})();
</script>
</body>
</html>`;

export async function createDemoScene(): Promise<LoadedScene> {
  return finalizeVirtualScene({
    name: 'demo-2d-in-3d-studio',
    sourceType: 'demo',
    sourceLabel: 'Built-in Demo Scene (9:16)',
    entries: [
      { path: 'index.html', data: DEMO_HTML, mimeType: 'text/html; charset=utf-8' },
      { path: 'caption.txt', data: DEMO_CAPTION, mimeType: 'text/plain; charset=utf-8' },
    ],
  });
}
