import {
  classifyCameraError,
  formatBytes,
  getCartridgeAccent,
  loadSavedCartridges,
  mapQrLocationToViewport,
  parseHtmlDataUri,
  persistSavedCartridges,
  removeSavedCartridge,
  touchSavedCartridge,
  upsertSavedCartridge,
} from './konsole-core.js';
import { createQrScannerEngine } from './qr-scanner.js';

// Matches the 60% central reticle crop sent to the Web Worker.
const DEFAULT_RETICLE = { x: 20, y: 20, width: 60, height: 60 };
const SVG_NS = 'http://www.w3.org/2000/svg';

// Register relative Service Worker so both root domains and GitHub Pages subpaths work offline.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  });
}

const el = {
  installBtn: document.getElementById('btn-install'),
  installModal: document.getElementById('install-modal'),
  installModalClose: document.getElementById('btn-install-close'),
  installModalTitle: document.getElementById('install-modal-title'),
  installModalBody: document.getElementById('install-modal-body'),
  viewCartridges: document.getElementById('view-cartridges'),
  viewScanner: document.getElementById('view-scanner'),
  tabCartridges: document.getElementById('tab-cartridges'),
  tabScanner: document.getElementById('tab-scanner'),
  viewport: document.getElementById('scanner-viewport'),
  video: document.getElementById('scanner-video'),
  overlayCanvas: document.getElementById('scanner-overlay'),
  torchBtn: document.getElementById('btn-torch'),
  zoomBtn: document.getElementById('btn-zoom'),
  scannerHint: document.getElementById('scanner-hint'),
  idleOverlay: document.getElementById('scanner-idle-overlay'),
  cameraFallback: document.getElementById('camera-fallback'),
  cameraMessage: document.getElementById('camera-message'),
  cameraRetry: document.getElementById('btn-camera-retry'),
  qrFileInput: document.getElementById('qr-file-input'),
  loadQrBtn: document.getElementById('btn-load-qr'),
  toast: document.getElementById('pixel-toast'),
  offlineBanner: document.getElementById('offline-banner'),
  playerOverlay: document.getElementById('player-overlay'),
  playerFrameHost: document.getElementById('player-frame-host'),
  ejectBtn: document.getElementById('btn-eject'),
};

let activeTab = 'cartridges';
let savedItems = loadSavedCartridges();
let holdTimerId = null;
let focusRingTimerId = null;
let toastTimerId = null;
let ejectFadeTimerId = null;
let isPlaying = false;
let lastInvalidScan = { value: '', time: 0 };
let deferredInstallPrompt = null;

function showToast(message, tone = 'error') {
  if (!el.toast) return;
  el.toast.textContent = message;
  el.toast.dataset.tone = tone;
  el.toast.classList.remove('hidden', 'k-toast-anim');
  void el.toast.offsetWidth;
  el.toast.classList.add('k-toast-anim');
  window.clearTimeout(toastTimerId);
  toastTimerId = window.setTimeout(() => {
    el.toast.classList.add('hidden');
  }, 3200);
}

function hideToast() {
  window.clearTimeout(toastTimerId);
  if (el.toast) {
    el.toast.classList.add('hidden');
  }
}

function setScannerHint(state, hint) {
  if (!el.scannerHint) return;
  if (!hint) {
    el.scannerHint.classList.add('hidden');
    el.scannerHint.textContent = '';
    delete el.scannerHint.dataset.state;
    return;
  }
  el.scannerHint.textContent = hint;
  el.scannerHint.dataset.state = state;
  el.scannerHint.classList.remove('hidden');
}

function updateOnlineBanner() {
  if (!el.offlineBanner) return;
  el.offlineBanner.classList.toggle('hidden', navigator.onLine);
}

function setupInstallUI() {
  if (!el.installBtn) return;

  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;

  if (isStandalone) {
    el.installBtn.classList.add('hidden');
    return;
  }

  const isIOS = /iphone|ipad|ipod/i.test(window.navigator.userAgent || '');

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    el.installBtn.classList.add('hidden');
    if (el.installModal) el.installModal.classList.add('hidden');
  });

  el.installBtn.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      await deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice && choice.outcome === 'accepted') {
        deferredInstallPrompt = null;
        el.installBtn.classList.add('hidden');
      }
      return;
    }

    if (el.installModal && el.installModalTitle && el.installModalBody) {
      if (isIOS) {
        el.installModalTitle.textContent = 'INSTALL ON IPHONE / IPAD';
        el.installModalBody.textContent =
          '1. Tap the Share button in Safari.\n2. Tap "Add to Home Screen", then Add.';
      } else {
        el.installModalTitle.textContent = 'INSTALL KONSOLE';
        el.installModalBody.textContent =
          'Open your browser menu and select "Install app" or "Add to Home Screen" for offline fullscreen play.';
      }
      el.installModal.classList.remove('hidden');
    }
  });

  if (el.installModalClose && el.installModal) {
    el.installModalClose.addEventListener('click', () => {
      el.installModal.classList.add('hidden');
    });
    el.installModal.addEventListener('click', (event) => {
      if (event.target === el.installModal) {
        el.installModal.classList.add('hidden');
      }
    });
  }
}

function createQrIconSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('aria-hidden', 'true');
  const paths = [
    'M3 3h6v6H3z',
    'M15 3h6v6h-6z',
    'M3 15h6v6H3z',
    'M15 15h2v2h-2z',
    'M19 15h2v2h-2z',
    'M15 19h2v2h-2z',
    'M19 19h2v2h-2z',
  ];
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

function renderCartridges() {
  if (!el.viewCartridges) return;
  el.viewCartridges.textContent = '';

  if (savedItems.length === 0) {
    el.viewCartridges.dataset.testid = 'saved-empty-state';
    const wrap = document.createElement('div');
    wrap.className = 'k-empty-wrap';

    const panel = document.createElement('div');
    panel.className = 'k-panel k-empty-panel';

    const slot = document.createElement('div');
    slot.className = 'k-empty-slot';

    const iconBox = document.createElement('div');
    iconBox.className = 'k-empty-icon';
    iconBox.appendChild(createQrIconSvg());

    const label = document.createElement('p');
    label.className = 'k-empty-label';
    label.textContent = 'SLOT EMPTY';

    slot.append(iconBox, label);

    const scanBtn = document.createElement('button');
    scanBtn.type = 'button';
    scanBtn.className = 'k-btn k-btn-teal k-full';
    scanBtn.textContent = 'SCAN CARTRIDGE';
    scanBtn.addEventListener('click', () => setActiveTab('scanner'));

    panel.append(slot, scanBtn);
    wrap.appendChild(panel);
    el.viewCartridges.appendChild(wrap);
    return;
  }

  delete el.viewCartridges.dataset.testid;
  const grid = document.createElement('div');
  grid.className = 'k-grid';
  grid.dataset.testid = 'saved-list';

  for (const item of savedItems) {
    const accent = getCartridgeAccent(item.title);
    const article = document.createElement('article');
    article.className = 'k-cart';
    article.dataset.testid = 'cartridge-card';
    article.dataset.accent = accent;

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'k-btn-sm k-cart-del';
    deleteBtn.setAttribute('aria-label', `Delete ${item.title}`);
    deleteBtn.textContent = '×';
    deleteBtn.addEventListener('click', () => {
      savedItems = removeSavedCartridge(savedItems, item.id);
      persistSavedCartridges(savedItems);
      renderCartridges();
    });

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'k-cart-play';
    playBtn.setAttribute('aria-label', `Play ${item.title}`);
    playBtn.addEventListener('click', () => {
      savedItems = touchSavedCartridge(savedItems, item.id);
      persistSavedCartridges(savedItems);
      renderCartridges();
      launchPlayer(item.html, item.title);
    });

    const grip = document.createElement('div');
    grip.className = 'k-cart-grip';
    grip.setAttribute('aria-hidden', 'true');
    const ridge1 = document.createElement('span');
    ridge1.className = 'k-grip-ridge';
    const ridge2 = document.createElement('span');
    ridge2.className = 'k-grip-ridge k-grip-short';
    grip.append(ridge1, ridge2);

    const body = document.createElement('div');
    body.className = 'k-cart-body';

    const sticker = document.createElement('div');
    sticker.className = 'k-cart-sticker';

    const stripe = document.createElement('div');
    stripe.className = 'k-cart-stripe';
    stripe.style.backgroundColor = accent;
    stripe.setAttribute('aria-hidden', 'true');

    const meta = document.createElement('div');
    meta.className = 'k-cart-meta';

    const titleEl = document.createElement('p');
    titleEl.className = 'k-cart-title';
    titleEl.textContent = item.title;

    const foot = document.createElement('div');
    foot.className = 'k-cart-foot';
    const playTag = document.createElement('span');
    playTag.textContent = 'PLAY';
    const sizeTag = document.createElement('span');
    sizeTag.className = 'k-tabular';
    sizeTag.textContent = formatBytes(item.byteLength);
    foot.append(playTag, sizeTag);

    meta.append(titleEl, foot);
    sticker.append(stripe, meta);

    const notchWrap = document.createElement('div');
    notchWrap.className = 'k-cart-notch-wrap';
    notchWrap.setAttribute('aria-hidden', 'true');
    const notch = document.createElement('span');
    notch.className = 'k-cart-notch';
    notchWrap.appendChild(notch);

    body.append(sticker, notchWrap);
    playBtn.append(grip, body);
    article.append(deleteBtn, playBtn);
    grid.appendChild(article);
  }

  el.viewCartridges.appendChild(grid);
}

const overlayCtx = el.overlayCanvas ? el.overlayCanvas.getContext('2d') : null;
let overlayState = {
  reticle: { ...DEFAULT_RETICLE },
  snapped: false,
  finders: [],
  frameWidth: 0,
  frameHeight: 0,
  focusRing: null,
};
let wasIdleBeforeHide = false;

function drawCornerBrackets(ctx, x, y, width, height, stroke, lineWidth) {
  const arm = Math.max(10, Math.min(28, Math.min(width, height) * 0.24));
  const x2 = x + width;
  const y2 = y + height;

  ctx.save();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'square';
  ctx.beginPath();
  // Top-left
  ctx.moveTo(x, y + arm);
  ctx.lineTo(x, y);
  ctx.lineTo(x + arm, y);
  // Top-right
  ctx.moveTo(x2 - arm, y);
  ctx.lineTo(x2, y);
  ctx.lineTo(x2, y + arm);
  // Bottom-right
  ctx.moveTo(x2, y2 - arm);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x2 - arm, y2);
  // Bottom-left
  ctx.moveTo(x + arm, y2);
  ctx.lineTo(x, y2);
  ctx.lineTo(x, y2 - arm);
  ctx.stroke();
  ctx.restore();
}

function syncOverlayCanvasSize() {
  if (!el.overlayCanvas || !el.viewport) return false;
  const rect = el.viewport.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const targetW = Math.max(1, Math.round(rect.width * dpr));
  const targetH = Math.max(1, Math.round(rect.height * dpr));
  if (el.overlayCanvas.width !== targetW || el.overlayCanvas.height !== targetH) {
    el.overlayCanvas.width = targetW;
    el.overlayCanvas.height = targetH;
  }
  return true;
}

function redrawScannerOverlay() {
  if (!el.overlayCanvas || !overlayCtx || !el.viewport) return;
  if (!syncOverlayCanvasSize()) return;

  const rect = el.viewport.getBoundingClientRect();
  const w = rect.width;
  const h = rect.height;
  const dpr = el.overlayCanvas.width / w;

  overlayCtx.save();
  overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  overlayCtx.clearRect(0, 0, w, h);

  // Subtle dark border mask outside the active 60% scan zone when idle
  if (!overlayState.snapped) {
    const rx = (DEFAULT_RETICLE.x / 100) * w;
    const ry = (DEFAULT_RETICLE.y / 100) * h;
    const rw = (DEFAULT_RETICLE.width / 100) * w;
    const rh = (DEFAULT_RETICLE.height / 100) * h;
    overlayCtx.fillStyle = 'rgba(12, 13, 22, 0.32)';
    overlayCtx.fillRect(0, 0, w, ry);
    overlayCtx.fillRect(0, ry + rh, w, Math.max(0, h - (ry + rh)));
    overlayCtx.fillRect(0, ry, rx, rh);
    overlayCtx.fillRect(rx + rw, ry, Math.max(0, w - (rx + rw)), rh);
  }

  // Draw live finder-pattern corner boxes mapped via object-fit: cover
  const { finders, frameWidth, frameHeight } = overlayState;
  el.overlayCanvas.dataset.finderCount = String(Array.isArray(finders) ? finders.length : 0);
  if (Array.isArray(finders) && finders.length > 0 && frameWidth > 0 && frameHeight > 0) {
    const scale = Math.max(w / frameWidth, h / frameHeight);
    const offsetX = (frameWidth * scale - w) / 2;
    const offsetY = (frameHeight * scale - h) / 2;
    const stroke = finders.length >= 3 ? '#4fd1c5' : '#f6c453';

    for (const f of finders) {
      const cx = f.x * scale - offsetX;
      const cy = f.y * scale - offsetY;
      const half = Math.max(8, Math.min(34, ((f.size || 24) * scale) / 2));
      const bx = Math.max(2, Math.min(w - half * 2 - 2, cx - half));
      const by = Math.max(2, Math.min(h - half * 2 - 2, cy - half));

      overlayCtx.fillStyle = 'rgba(79, 209, 197, 0.14)';
      overlayCtx.fillRect(bx, by, half * 2, half * 2);
      overlayCtx.strokeStyle = stroke;
      overlayCtx.lineWidth = 2;
      overlayCtx.strokeRect(bx, by, half * 2, half * 2);
    }
  }

  // Draw main reticle brackets (snapped teal on lock, crisp off-white while scanning)
  const rx = (overlayState.reticle.x / 100) * w;
  const ry = (overlayState.reticle.y / 100) * h;
  const rw = (overlayState.reticle.width / 100) * w;
  const rh = (overlayState.reticle.height / 100) * h;
  el.overlayCanvas.dataset.reticleSnapped = String(overlayState.snapped);
  drawCornerBrackets(
    overlayCtx,
    rx,
    ry,
    rw,
    rh,
    overlayState.snapped ? '#4fd1c5' : 'rgba(244, 244, 248, 0.85)',
    overlayState.snapped ? 3.5 : 2.5,
  );

  // Draw transient tap-to-focus ring
  if (overlayState.focusRing) {
    const size = Math.min(w, h) * 0.18;
    const fx = Math.max(size / 2 + 4, Math.min(w - size / 2 - 4, overlayState.focusRing.nx * w));
    const fy = Math.max(size / 2 + 4, Math.min(h - size / 2 - 4, overlayState.focusRing.ny * h));
    drawCornerBrackets(overlayCtx, fx - size / 2, fy - size / 2, size, size, '#4fd1c5', 2.5);
  }

  overlayCtx.restore();
}

function updateReticle(box, snapped) {
  overlayState.reticle = box;
  overlayState.snapped = Boolean(snapped);
  redrawScannerOverlay();
}

function snapReticleToLocation(location, frameWidth, frameHeight) {
  if (!el.viewport || !location || !frameWidth || !frameHeight) return;
  const rect = el.viewport.getBoundingClientRect();
  const box = mapQrLocationToViewport(location, frameWidth, frameHeight, rect.width, rect.height);
  updateReticle(box, true);
}

function showFocusRingAt(nx, ny) {
  overlayState.focusRing = { nx, ny };
  redrawScannerOverlay();
  window.clearTimeout(focusRingTimerId);
  focusRingTimerId = window.setTimeout(() => {
    overlayState.focusRing = null;
    redrawScannerOverlay();
  }, 550);
}

function renderFinderOverlays(finders, frameWidth, frameHeight) {
  overlayState.finders = Array.isArray(finders) ? finders : [];
  overlayState.frameWidth = frameWidth || 0;
  overlayState.frameHeight = frameHeight || 0;
  redrawScannerOverlay();
}

function hideIdleOverlay() {
  if (el.idleOverlay) el.idleOverlay.classList.add('hidden');
}

function showIdleOverlay() {
  if (el.idleOverlay) el.idleOverlay.classList.remove('hidden');
  if (el.zoomBtn) el.zoomBtn.classList.add('hidden');
  if (el.torchBtn) el.torchBtn.classList.add('hidden');
  setScannerHint('idle-paused', '');
}

function showCameraFallback(message) {
  hideIdleOverlay();
  if (el.cameraMessage) el.cameraMessage.textContent = message;
  if (el.cameraFallback) el.cameraFallback.classList.remove('hidden');
  if (el.zoomBtn) el.zoomBtn.classList.add('hidden');
  if (el.torchBtn) el.torchBtn.classList.add('hidden');
}

function hideCameraFallback() {
  if (el.cameraFallback) el.cameraFallback.classList.add('hidden');
}

function handleDecodedUri(rawUri) {
  const parsed = parseHtmlDataUri(rawUri);
  if (!parsed.ok) {
    showToast(parsed.message, 'error');
    return false;
  }

  const result = upsertSavedCartridge(savedItems, parsed, rawUri);
  savedItems = result.items;
  persistSavedCartridges(savedItems);
  renderCartridges();
  hideToast();
  launchPlayer(result.saved.html, result.saved.title);
  return true;
}

const scanner = createQrScannerEngine({
  onStatus(status) {
    renderFinderOverlays(status.finders, status.frameWidth, status.frameHeight);
    if (status.state === 'confirming' && status.location) {
      snapReticleToLocation(status.location, status.frameWidth, status.frameHeight);
    } else if (status.state === 'scanning' || status.state === 'idle') {
      updateReticle(DEFAULT_RETICLE, false);
    }
    setScannerHint(status.state, status.hint || '');
  },
  onHardwareChange(hw) {
    const canShowControls =
      activeTab === 'scanner' &&
      !isPlaying &&
      (!el.cameraFallback || el.cameraFallback.classList.contains('hidden')) &&
      (!el.idleOverlay || el.idleOverlay.classList.contains('hidden'));

    if (el.zoomBtn) {
      const showZoom = canShowControls && hw.zoomSupported;
      el.zoomBtn.textContent = `${hw.zoom.toFixed(1)}×`;
      el.zoomBtn.classList.toggle('hidden', !showZoom);
    }

    if (el.torchBtn) {
      const showTorch = canShowControls && hw.torchSupported;
      el.torchBtn.setAttribute('aria-pressed', String(Boolean(hw.torchEnabled)));
      el.torchBtn.classList.toggle('hidden', !showTorch);
    }
  },
  onIdlePause() {
    renderFinderOverlays([], 0, 0);
    updateReticle(DEFAULT_RETICLE, false);
    showIdleOverlay();
  },
  onDetected(hit) {
    const parsed = parseHtmlDataUri(hit.data);
    if (!parsed.ok) {
      const now = Date.now();
      if (lastInvalidScan.value !== hit.data || now - lastInvalidScan.time > 1800) {
        lastInvalidScan = { value: hit.data, time: now };
        showToast(parsed.message, 'error');
      }
      return false;
    }

    snapReticleToLocation(hit.location, hit.frameWidth, hit.frameHeight);
    setScannerHint('detected', '');
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(40);
    }

    const capturedUri = hit.data;
    window.clearTimeout(holdTimerId);
    holdTimerId = window.setTimeout(() => {
      stopScanner();
      handleDecodedUri(capturedUri);
    }, 200);
    return true;
  },
  onError(error, isSecureContext) {
    const classified = classifyCameraError(error, isSecureContext);
    setScannerHint('error', '');
    renderFinderOverlays([], 0, 0);
    showCameraFallback(classified.message);
    showToast(classified.message, 'error');
  },
});

function stopScanner() {
  window.clearTimeout(holdTimerId);
  holdTimerId = null;
  window.clearTimeout(focusRingTimerId);
  focusRingTimerId = null;
  overlayState.focusRing = null;
  if (el.zoomBtn) el.zoomBtn.classList.add('hidden');
  if (el.torchBtn) {
    el.torchBtn.classList.add('hidden');
    el.torchBtn.setAttribute('aria-pressed', 'false');
  }
  hideIdleOverlay();
  renderFinderOverlays([], 0, 0);
  scanner.stopCamera();
  setScannerHint('idle', '');
  updateReticle(DEFAULT_RETICLE, false);
}

function startScanner() {
  hideCameraFallback();
  hideIdleOverlay();
  wasIdleBeforeHide = false;
  syncOverlayCanvasSize();
  updateReticle(DEFAULT_RETICLE, false);
  if (el.video) {
    scanner.startCamera(el.video);
  }
}

async function handleImageUpload(file) {
  const result = await scanner.decodeImageFile(file);
  if (!result.ok) {
    if (result.reason === 'DECODER_UNAVAILABLE') {
      showToast('QR DECODER NOT READY', 'error');
    } else if (result.reason === 'NO_QR_FOUND') {
      showToast('NO QR CODE FOUND IN IMAGE', 'error');
    } else {
      showToast('COULD NOT READ IMAGE FILE', 'error');
    }
    return;
  }

  const parsed = parseHtmlDataUri(result.data);
  if (!parsed.ok) {
    showToast(parsed.message, 'error');
    return;
  }

  if (typeof navigator.vibrate === 'function') {
    navigator.vibrate(40);
  }
  stopScanner();
  handleDecodedUri(result.data);
}

function preventPinch(event) {
  if (isPlaying) event.preventDefault();
}

function preventMultiTouch(event) {
  if (isPlaying && event.touches && event.touches.length > 1) {
    event.preventDefault();
  }
}

function launchPlayer(html, title) {
  stopScanner();
  isPlaying = true;
  document.body.dataset.state = 'playing';

  if (el.playerFrameHost) {
    el.playerFrameHost.textContent = '';
    const iframe = document.createElement('iframe');
    iframe.title = `${title} — Sandboxed Cartridge`;
    iframe.dataset.testid = 'sandboxed-cartridge-frame';
    // STRICT SANDBOX: allow-scripts ONLY. Never allow-same-origin or allow-top-navigation.
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('allow', '');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.srcdoc = html;
    el.playerFrameHost.appendChild(iframe);
  }

  if (el.ejectBtn) {
    el.ejectBtn.dataset.dimmed = 'false';
    el.ejectBtn.classList.remove('k-eject-dimmed');
  }
  if (el.playerOverlay) {
    el.playerOverlay.classList.remove('hidden');
  }

  window.clearTimeout(ejectFadeTimerId);
  ejectFadeTimerId = window.setTimeout(() => {
    if (el.ejectBtn) {
      el.ejectBtn.dataset.dimmed = 'true';
      el.ejectBtn.classList.add('k-eject-dimmed');
    }
  }, 3000);
}

function ejectPlayer() {
  window.clearTimeout(ejectFadeTimerId);
  isPlaying = false;
  delete document.body.dataset.state;

  if (el.playerFrameHost) {
    el.playerFrameHost.textContent = '';
  }
  if (el.playerOverlay) {
    el.playerOverlay.classList.add('hidden');
  }

  setActiveTab('cartridges');
}

function setActiveTab(tab) {
  activeTab = tab;
  if (el.tabCartridges) {
    el.tabCartridges.setAttribute('aria-selected', String(tab === 'cartridges'));
  }
  if (el.tabScanner) {
    el.tabScanner.setAttribute('aria-selected', String(tab === 'scanner'));
  }
  if (el.viewCartridges) {
    el.viewCartridges.classList.toggle('hidden', tab !== 'cartridges');
  }
  if (el.viewScanner) {
    el.viewScanner.classList.toggle('hidden', tab !== 'scanner');
  }

  if (tab === 'scanner' && !isPlaying) {
    startScanner();
  } else {
    stopScanner();
  }
}

// Wire controls
if (el.tabCartridges) el.tabCartridges.addEventListener('click', () => setActiveTab('cartridges'));
if (el.tabScanner) el.tabScanner.addEventListener('click', () => setActiveTab('scanner'));
if (el.cameraRetry) el.cameraRetry.addEventListener('click', startScanner);
if (el.ejectBtn) el.ejectBtn.addEventListener('click', ejectPlayer);

if (el.loadQrBtn && el.qrFileInput) {
  el.loadQrBtn.addEventListener('click', () => el.qrFileInput.click());
  el.qrFileInput.addEventListener('change', (event) => {
    const input = event.target;
    const file = input && input.files ? input.files[0] : null;
    if (input) input.value = '';
    if (file) handleImageUpload(file);
  });
}

if (el.zoomBtn) {
  el.zoomBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    scanner.toggleZoom();
  });
}

if (el.torchBtn) {
  el.torchBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    scanner.toggleTorch();
  });
}

if (el.idleOverlay) {
  el.idleOverlay.addEventListener('click', (event) => {
    event.stopPropagation();
    startScanner();
  });
}

if (el.viewport) {
  let pinchStartDist = 0;
  let pinchStartZoom = 1;

  el.viewport.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length === 2 && scanner.getHardwareState().zoomSupported) {
        const dx = event.touches[0].clientX - event.touches[1].clientX;
        const dy = event.touches[0].clientY - event.touches[1].clientY;
        pinchStartDist = Math.hypot(dx, dy);
        pinchStartZoom = scanner.getHardwareState().zoom;
      }
    },
    { passive: true },
  );

  el.viewport.addEventListener(
    'touchmove',
    (event) => {
      if (event.touches.length === 2 && pinchStartDist > 0 && scanner.getHardwareState().zoomSupported) {
        event.preventDefault();
        const dx = event.touches[0].clientX - event.touches[1].clientX;
        const dy = event.touches[0].clientY - event.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        const targetZoom = pinchStartZoom * (dist / pinchStartDist);
        scanner.setZoom(targetZoom);
      }
    },
    { passive: false },
  );

  el.viewport.addEventListener('click', (event) => {
    const target = event.target;
    if (
      (el.zoomBtn && el.zoomBtn.contains(target)) ||
      (el.torchBtn && el.torchBtn.contains(target)) ||
      (el.idleOverlay && el.idleOverlay.contains(target))
    ) {
      return;
    }
    if (activeTab !== 'scanner' || isPlaying) return;
    if (el.cameraFallback && !el.cameraFallback.classList.contains('hidden')) return;
    if (el.idleOverlay && !el.idleOverlay.classList.contains('hidden')) return;
    const rect = el.viewport.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    showFocusRingAt(nx, ny);
    scanner.triggerFocus({ x: nx, y: ny }, { userInitiated: true });
  });
  el.viewport.addEventListener('dragover', (event) => {
    event.preventDefault();
  });
  el.viewport.addEventListener('drop', (event) => {
    event.preventDefault();
    const file = event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files[0] : null;
    if (file) handleImageUpload(file);
  });
}

function handleViewportLayoutChange() {
  if (activeTab === 'scanner' && !isPlaying) {
    window.requestAnimationFrame(() => {
      redrawScannerOverlay();
    });
  }
}

window.addEventListener('resize', handleViewportLayoutChange);
window.addEventListener('orientationchange', handleViewportLayoutChange);
if (window.screen && window.screen.orientation && typeof window.screen.orientation.addEventListener === 'function') {
  window.screen.orientation.addEventListener('change', handleViewportLayoutChange);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    wasIdleBeforeHide = scanner.isIdlePaused();
    stopScanner();
  } else if (activeTab === 'scanner' && !isPlaying) {
    if (wasIdleBeforeHide) {
      showIdleOverlay();
    } else {
      startScanner();
    }
  }
});

window.addEventListener('pagehide', () => scanner.dispose());
window.addEventListener('online', updateOnlineBanner);
window.addEventListener('offline', updateOnlineBanner);
window.addEventListener('gesturestart', preventPinch, { passive: false });
window.addEventListener('gesturechange', preventPinch, { passive: false });
window.addEventListener('touchmove', preventMultiTouch, { passive: false });

// Initial boot
updateReticle(DEFAULT_RETICLE, false);
setupInstallUI();
updateOnlineBanner();
renderCartridges();
setActiveTab('cartridges');
