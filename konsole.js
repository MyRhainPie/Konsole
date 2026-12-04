import {
  buildReticlePath,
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

const DEFAULT_RETICLE = { x: 10, y: 14, width: 80, height: 71 };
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
  finderOverlays: document.getElementById('finder-overlays'),
  reticlePath: document.getElementById('reticle-path'),
  focusRingPath: document.getElementById('focus-ring-path'),
  zoomBtn: document.getElementById('btn-zoom'),
  scannerHint: document.getElementById('scanner-hint'),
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

function updateReticle(box, snapped) {
  if (!el.reticlePath) return;
  el.reticlePath.setAttribute('d', buildReticlePath(box));
  el.reticlePath.setAttribute('stroke', snapped ? '#4fd1c5' : 'rgba(244, 244, 248, 0.78)');
  el.reticlePath.setAttribute('stroke-width', snapped ? '2.4' : '1.8');
}

function snapReticleToLocation(location, frameWidth, frameHeight) {
  if (!el.viewport || !location || !frameWidth || !frameHeight) return;
  const rect = el.viewport.getBoundingClientRect();
  const box = mapQrLocationToViewport(location, frameWidth, frameHeight, rect.width, rect.height);
  updateReticle(box, true);
}

function showFocusRingAt(nx, ny) {
  if (!el.focusRingPath) return;
  const size = 18;
  const cx = Math.max(size / 2 + 2, Math.min(100 - size / 2 - 2, nx * 100));
  const cy = Math.max(size / 2 + 2, Math.min(100 - size / 2 - 2, ny * 100));
  el.focusRingPath.setAttribute(
    'd',
    buildReticlePath({ x: cx - size / 2, y: cy - size / 2, width: size, height: size }),
  );
  el.focusRingPath.setAttribute('opacity', '1');
  window.clearTimeout(focusRingTimerId);
  focusRingTimerId = window.setTimeout(() => {
    if (el.focusRingPath) el.focusRingPath.setAttribute('opacity', '0');
  }, 550);
}

function renderFinderOverlays(finders, frameWidth, frameHeight) {
  if (!el.finderOverlays) return;
  el.finderOverlays.textContent = '';
  if (!Array.isArray(finders) || finders.length === 0 || !el.viewport || !frameWidth || !frameHeight) {
    return;
  }

  const rect = el.viewport.getBoundingClientRect();
  if (!rect.width || !rect.height) return;

  const scale = Math.max(rect.width / frameWidth, rect.height / frameHeight);
  const offsetX = (frameWidth * scale - rect.width) / 2;
  const offsetY = (frameHeight * scale - rect.height) / 2;

  for (const f of finders) {
    const cx = ((f.x * scale - offsetX) / rect.width) * 100;
    const cy = ((f.y * scale - offsetY) / rect.height) * 100;
    const half = Math.max(3, Math.min(12, (((f.size || 24) * scale) / rect.width) * 50));

    const box = document.createElementNS(SVG_NS, 'rect');
    box.setAttribute('x', String(Math.max(1, Math.min(99 - half * 2, cx - half)).toFixed(2)));
    box.setAttribute('y', String(Math.max(1, Math.min(99 - half * 2, cy - half)).toFixed(2)));
    box.setAttribute('width', String((half * 2).toFixed(2)));
    box.setAttribute('height', String((half * 2).toFixed(2)));
    box.setAttribute('fill', 'rgba(79, 209, 197, 0.14)');
    box.setAttribute('stroke', finders.length >= 3 ? '#4fd1c5' : '#f6c453');
    box.setAttribute('stroke-width', '1.6');
    el.finderOverlays.appendChild(box);
  }
}

function showCameraFallback(message) {
  if (el.cameraMessage) el.cameraMessage.textContent = message;
  if (el.cameraFallback) el.cameraFallback.classList.remove('hidden');
  if (el.zoomBtn) el.zoomBtn.classList.add('hidden');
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
  onZoomChange(zState) {
    if (el.zoomBtn) {
      el.zoomBtn.textContent = `${zState.zoom.toFixed(1)}×`;
      const showBtn =
        activeTab === 'scanner' &&
        !isPlaying &&
        (!el.cameraFallback || el.cameraFallback.classList.contains('hidden'));
      el.zoomBtn.classList.toggle('hidden', !showBtn);
    }
    if (el.video) {
      const cssScale = zState.mode === 'digital' ? zState.zoom : 1;
      el.video.style.transform = cssScale > 1.01 ? `scale(${cssScale})` : '';
    }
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
  if (el.focusRingPath) el.focusRingPath.setAttribute('opacity', '0');
  if (el.zoomBtn) el.zoomBtn.classList.add('hidden');
  renderFinderOverlays([], 0, 0);
  scanner.stopCamera();
  setScannerHint('idle', '');
  updateReticle(DEFAULT_RETICLE, false);
}

function startScanner() {
  hideCameraFallback();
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
    scanner.cycleZoom();
  });
}

if (el.viewport) {
  let pinchStartDist = 0;
  let pinchStartZoom = 1;

  el.viewport.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length === 2) {
        const dx = event.touches[0].clientX - event.touches[1].clientX;
        const dy = event.touches[0].clientY - event.touches[1].clientY;
        pinchStartDist = Math.hypot(dx, dy);
        pinchStartZoom = scanner.getZoomState().zoom;
      }
    },
    { passive: true },
  );

  el.viewport.addEventListener(
    'touchmove',
    (event) => {
      if (event.touches.length === 2 && pinchStartDist > 0) {
        event.preventDefault();
        const dx = event.touches[0].clientX - event.touches[1].clientX;
        const dy = event.touches[0].clientY - event.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        const targetZoom = pinchStartZoom * (dist / pinchStartDist);
        scanner.setZoom(targetZoom, { userInitiated: true });
      }
    },
    { passive: false },
  );

  el.viewport.addEventListener('dblclick', (event) => {
    if (event.target === el.zoomBtn) return;
    if (activeTab !== 'scanner' || isPlaying) return;
    if (el.cameraFallback && !el.cameraFallback.classList.contains('hidden')) return;
    scanner.cycleZoom();
  });

  el.viewport.addEventListener('click', (event) => {
    if (event.target === el.zoomBtn) return;
    if (activeTab !== 'scanner' || isPlaying) return;
    if (el.cameraFallback && !el.cameraFallback.classList.contains('hidden')) return;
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

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopScanner();
  } else if (activeTab === 'scanner' && !isPlaying) {
    startScanner();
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
