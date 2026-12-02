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

const DEFAULT_RETICLE = { x: 22, y: 22, width: 56, height: 56 };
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
  reticlePath: document.getElementById('reticle-path'),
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
let activeStream = null;
let rafId = null;
let holdTimerId = null;
let toastTimerId = null;
let ejectFadeTimerId = null;
let isLocked = false;
let isPlaying = false;
let lastInvalidScan = { value: '', time: 0 };
let deferredInstallPrompt = null;

// Reusable offscreen canvas with willReadFrequently for smooth jsQR decoding.
const offscreenCanvas = document.createElement('canvas');
const offscreenCtx = offscreenCanvas.getContext('2d', { willReadFrequently: true });

function getJsQR() {
  return typeof globalThis.jsQR === 'function' ? globalThis.jsQR : null;
}

function showToast(message, tone = 'error') {
  if (!el.toast) return;
  el.toast.textContent = message;
  el.toast.dataset.tone = tone;
  el.toast.classList.remove('hidden', 'k-toast-anim');
  // Trigger clean stepped entrance animation.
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

    // Sibling pixel-style delete button flush inside top grip strip.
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

    // Physical 32-bit cartridge launch surface.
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

function stopCamera() {
  if (rafId !== null) {
    window.cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (holdTimerId !== null) {
    window.clearTimeout(holdTimerId);
    holdTimerId = null;
  }
  isLocked = false;

  if (activeStream) {
    for (const track of activeStream.getTracks()) {
      track.stop();
    }
    activeStream = null;
  }

  if (el.video) {
    el.video.srcObject = null;
  }
  updateReticle(DEFAULT_RETICLE, false);
}

function showCameraFallback(message) {
  if (el.cameraMessage) el.cameraMessage.textContent = message;
  if (el.cameraFallback) el.cameraFallback.classList.remove('hidden');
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

function scanVideoFrame() {
  if (activeTab !== 'scanner' || isPlaying || isLocked || !el.video || !offscreenCtx) {
    return;
  }

  const jsQR = getJsQR();
  if (
    jsQR &&
    el.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
    el.video.videoWidth > 0 &&
    el.video.videoHeight > 0
  ) {
    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(el.video.videoWidth, el.video.videoHeight));
    const width = Math.max(1, Math.round(el.video.videoWidth * scale));
    const height = Math.max(1, Math.round(el.video.videoHeight * scale));

    if (offscreenCanvas.width !== width || offscreenCanvas.height !== height) {
      offscreenCanvas.width = width;
      offscreenCanvas.height = height;
    }

    offscreenCtx.drawImage(el.video, 0, 0, width, height);
    const imageData = offscreenCtx.getImageData(0, 0, width, height);
    const code = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'dontInvert',
    });

    if (code && code.data) {
      const parsed = parseHtmlDataUri(code.data);
      if (!parsed.ok) {
        const now = Date.now();
        if (lastInvalidScan.value !== code.data || now - lastInvalidScan.time > 1800) {
          lastInvalidScan = { value: code.data, time: now };
          showToast(parsed.message, 'error');
        }
      } else {
        isLocked = true;
        if (el.viewport && code.location) {
          const rect = el.viewport.getBoundingClientRect();
          const box = mapQrLocationToViewport(
            code.location,
            width,
            height,
            rect.width,
            rect.height,
          );
          updateReticle(box, true);
        }
        if (typeof navigator.vibrate === 'function') {
          navigator.vibrate(40);
        }
        const capturedData = code.data;
        holdTimerId = window.setTimeout(() => {
          stopCamera();
          handleDecodedUri(capturedData);
        }, 200);
        return;
      }
    }
  }

  rafId = window.requestAnimationFrame(scanVideoFrame);
}

async function startCamera() {
  stopCamera();
  hideCameraFallback();

  if (!window.isSecureContext) {
    const err = classifyCameraError(null, false);
    showCameraFallback(err.message);
    showToast(err.message, 'error');
    return;
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const err = classifyCameraError({ name: 'UnsupportedError' }, true);
    showCameraFallback(err.message);
    showToast(err.message, 'error');
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });

    // Guard against tab switch while permission prompt was open.
    if (activeTab !== 'scanner' || isPlaying) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    activeStream = stream;
    if (el.video) {
      el.video.srcObject = stream;
      await el.video.play();
    }
    rafId = window.requestAnimationFrame(scanVideoFrame);
  } catch (error) {
    const classified = classifyCameraError(error, window.isSecureContext);
    showCameraFallback(classified.message);
    showToast(classified.message, 'error');
  }
}

async function decodeImageFile(file) {
  const jsQR = getJsQR();
  if (!jsQR || !offscreenCtx) {
    showToast('QR DECODER NOT READY', 'error');
    return;
  }

  try {
    let source;
    let srcWidth = 0;
    let srcHeight = 0;
    let cleanup = () => {};

    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file);
      source = bitmap;
      srcWidth = bitmap.width;
      srcHeight = bitmap.height;
      cleanup = () => bitmap.close();
    } else {
      const objectUrl = URL.createObjectURL(file);
      const img = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Image load failed'));
        image.src = objectUrl;
      });
      source = img;
      srcWidth = img.naturalWidth || img.width;
      srcHeight = img.naturalHeight || img.height;
      cleanup = () => URL.revokeObjectURL(objectUrl);
    }

    try {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
      const width = Math.max(1, Math.round(srcWidth * scale));
      const height = Math.max(1, Math.round(srcHeight * scale));

      offscreenCanvas.width = width;
      offscreenCanvas.height = height;
      offscreenCtx.drawImage(source, 0, 0, width, height);

      const imageData = offscreenCtx.getImageData(0, 0, width, height);
      const code = jsQR(imageData.data, imageData.width, imageData.height, {
        inversionAttempts: 'attemptBoth',
      });

      if (!code || !code.data) {
        showToast('NO QR CODE FOUND IN IMAGE', 'error');
        return;
      }

      const parsed = parseHtmlDataUri(code.data);
      if (!parsed.ok) {
        showToast(parsed.message, 'error');
        return;
      }

      if (typeof navigator.vibrate === 'function') {
        navigator.vibrate(40);
      }
      stopCamera();
      handleDecodedUri(code.data);
    } finally {
      cleanup();
    }
  } catch {
    showToast('COULD NOT READ IMAGE FILE', 'error');
  }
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
  stopCamera();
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
    startCamera();
  } else {
    stopCamera();
  }
}

// Wire controls
if (el.tabCartridges) el.tabCartridges.addEventListener('click', () => setActiveTab('cartridges'));
if (el.tabScanner) el.tabScanner.addEventListener('click', () => setActiveTab('scanner'));
if (el.cameraRetry) el.cameraRetry.addEventListener('click', startCamera);
if (el.ejectBtn) el.ejectBtn.addEventListener('click', ejectPlayer);

if (el.loadQrBtn && el.qrFileInput) {
  el.loadQrBtn.addEventListener('click', () => el.qrFileInput.click());
  el.qrFileInput.addEventListener('change', (event) => {
    const input = event.target;
    const file = input && input.files ? input.files[0] : null;
    if (input) input.value = '';
    if (file) decodeImageFile(file);
  });
}

if (el.viewport) {
  el.viewport.addEventListener('dragover', (event) => {
    event.preventDefault();
  });
  el.viewport.addEventListener('drop', (event) => {
    event.preventDefault();
    const file = event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files[0] : null;
    if (file) decodeImageFile(file);
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopCamera();
  } else if (activeTab === 'scanner' && !isPlaying) {
    startCamera();
  }
});

window.addEventListener('pagehide', stopCamera);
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
