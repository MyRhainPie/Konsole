/**
 * Mobile-optimized offline QR scanner controller (iOS Safari & Android Chrome).
 * Features:
 * - Dedicated background Web Worker (qr-worker.js) with Transferable ArrayBuffers
 * - Strict busy-flag backpressure so frames never queue up on budget phones
 * - 60% central reticle crop before worker transfer to slash pixel workload & boost dense QR reads
 * - Capped 1280x720 rear-camera constraints to prevent 4K thermal throttling and RAM spikes
 * - Hardware-capability detection: 1x/2x zoom toggle (defaulting to 1.5x) & torch toggle,
 *   cleanly hidden on unsupported devices (such as iOS Safari)
 * - 45-second idle timeout that stops camera tracks to protect battery and prevent overheating
 * - High-resolution multi-pass Photo Library import fallback
 */
import {
  analyzeFramePipeline,
  computeEvAdjustment,
  TemporalFrameAggregator,
} from './qr-cv.js';

export const DEFAULT_SCAN_CONFIG = {
  reticleCropRatio: 0.6,
  workerMaxCropDim: 640,
  galleryMaxOriginalDim: 2200,
  scanIntervalMs: 140,
  confirmWindowMs: 1500,
  refocusCooldownMs: 4000,
  evCooldownMs: 1600,
  idleTimeoutMs: 45000,
  preferredInitialZoom: 1.5,
  idealVideoWidth: 1280,
  idealVideoHeight: 720,
  maxVideoWidth: 1280,
  maxVideoHeight: 720,
};

/**
 * Computes fast strided average luminance (0–255).
 */
export function estimateAverageLuma(rgba, width, height) {
  const totalPixels = width * height;
  if (!rgba || totalPixels <= 0) return 255;

  const stride = Math.max(1, Math.floor(totalPixels / 1024));
  let sum = 0;
  let count = 0;

  for (let p = 0; p < totalPixels; p += stride) {
    const i = p * 4;
    sum += (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
    count += 1;
  }

  return count > 0 ? sum / count : 255;
}

/**
 * Converts RGBA into a contrast-stretched grayscale RGBA image.
 */
export function applyGrayscaleContrastStretch(srcRgba, width, height, outRgba, grayOut) {
  const pixelCount = width * height;
  const gray = grayOut && grayOut.length >= pixelCount ? grayOut.subarray(0, pixelCount) : new Uint8Array(pixelCount);
  const dst =
    outRgba && outRgba.length >= pixelCount * 4
      ? outRgba.subarray(0, pixelCount * 4)
      : new Uint8ClampedArray(pixelCount * 4);
  const hist = new Uint32Array(256);

  for (let p = 0; p < pixelCount; p += 1) {
    const i = p * 4;
    const lum = (srcRgba[i] * 77 + srcRgba[i + 1] * 150 + srcRgba[i + 2] * 29) >> 8;
    gray[p] = lum;
    hist[lum] += 1;
  }

  const lowCut = Math.floor(pixelCount * 0.02);
  const highCut = Math.floor(pixelCount * 0.98);
  let cumulative = 0;
  let minVal = 0;
  let maxVal = 255;

  for (let v = 0; v < 256; v += 1) {
    cumulative += hist[v];
    if (cumulative >= lowCut) {
      minVal = v;
      break;
    }
  }

  cumulative = 0;
  for (let v = 0; v < 256; v += 1) {
    cumulative += hist[v];
    if (cumulative >= highCut) {
      maxVal = v;
      break;
    }
  }

  const range = Math.max(16, maxVal - minVal);
  const scale = 255 / range;

  for (let p = 0; p < pixelCount; p += 1) {
    let stretched = Math.round((gray[p] - minVal) * scale);
    if (stretched < 0) stretched = 0;
    else if (stretched > 255) stretched = 255;
    gray[p] = stretched;

    const i = p * 4;
    dst[i] = stretched;
    dst[i + 1] = stretched;
    dst[i + 2] = stretched;
    dst[i + 3] = 255;
  }

  return { rgba: dst, gray };
}

/**
 * Local adaptive thresholding using an integral image.
 */
export function applyAdaptiveThreshold(gray, width, height, outRgba, integralBuf, bias = 10) {
  const pixelCount = width * height;
  const dst =
    outRgba && outRgba.length >= pixelCount * 4
      ? outRgba.subarray(0, pixelCount * 4)
      : new Uint8ClampedArray(pixelCount * 4);
  const strideW = width + 1;
  const integralSize = strideW * (height + 1);
  const integral =
    integralBuf && integralBuf.length >= integralSize ? integralBuf : new Int32Array(integralSize);

  for (let x = 0; x < strideW; x += 1) integral[x] = 0;

  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    const rowOff = (y + 1) * strideW;
    const prevOff = y * strideW;
    const grayOff = y * width;
    integral[rowOff] = 0;

    for (let x = 0; x < width; x += 1) {
      rowSum += gray[grayOff + x];
      integral[rowOff + x + 1] = integral[prevOff + x + 1] + rowSum;
    }
  }

  const radius = Math.max(6, Math.min(24, Math.floor(Math.min(width, height) / 18)));

  for (let y = 0; y < height; y += 1) {
    const y1 = Math.max(0, y - radius);
    const y2 = Math.min(height - 1, y + radius);
    const r1 = y1 * strideW;
    const r2 = (y2 + 1) * strideW;
    const grayOff = y * width;

    for (let x = 0; x < width; x += 1) {
      const x1 = Math.max(0, x - radius);
      const x2 = Math.min(width - 1, x + radius);
      const area = (x2 - x1 + 1) * (y2 - y1 + 1);
      const sum =
        integral[r2 + x2 + 1] -
        integral[r1 + x2 + 1] -
        integral[r2 + x1] +
        integral[r1 + x1];

      const mean = sum / area;
      const val = gray[grayOff + x] < mean - bias ? 0 : 255;

      const i = (grayOff + x) * 4;
      dst[i] = val;
      dst[i + 1] = val;
      dst[i + 2] = val;
      dst[i + 3] = 255;
    }
  }

  return dst;
}

/**
 * Maps jsQR location corners from a cropped/scaled canvas back into source frame coordinates.
 */
export function remapLocationToSource(location, srcX, srcY, srcW, srcH, canvasW, canvasH) {
  if (!location || !canvasW || !canvasH) return null;
  const sx = srcW / canvasW;
  const sy = srcH / canvasH;
  const mapPoint = (pt) => ({
    x: Number((srcX + pt.x * sx).toFixed(2)),
    y: Number((srcY + pt.y * sy).toFixed(2)),
  });

  return {
    topLeftCorner: mapPoint(location.topLeftCorner),
    topRightCorner: mapPoint(location.topRightCorner),
    bottomRightCorner: mapPoint(location.bottomRightCorner),
    bottomLeftCorner: mapPoint(location.bottomLeftCorner),
  };
}

/**
 * Maps finder pattern detections from a cropped/scaled worker canvas back into source video coords.
 */
export function remapFindersToSource(finders, srcX, srcY, srcW, srcH, canvasW, canvasH) {
  if (!Array.isArray(finders) || finders.length === 0 || !canvasW || !canvasH) return [];
  const sx = srcW / canvasW;
  const sy = srcH / canvasH;
  const scaleAvg = (sx + sy) / 2;

  return finders.map((f) => ({
    x: Number((srcX + f.x * sx).toFixed(2)),
    y: Number((srcY + f.y * sy).toFixed(2)),
    size: Number(((f.size || 24) * scaleAvg).toFixed(2)),
    moduleSize: Number(((f.moduleSize || 3) * scaleAvg).toFixed(2)),
    count: f.count || 1,
  }));
}

/**
 * Computes centered square crop rectangle using a fraction (default 60%) of the shortest side.
 */
export function computeCenterCropRect(sourceWidth, sourceHeight, cropRatio = DEFAULT_SCAN_CONFIG.reticleCropRatio) {
  const minSide = Math.min(sourceWidth, sourceHeight);
  const size = Math.max(1, Math.round(minSide * cropRatio));
  const x = Math.max(0, Math.round((sourceWidth - size) / 2));
  const y = Math.max(0, Math.round((sourceHeight - size) / 2));
  return { x, y, width: size, height: size };
}

/**
 * Inspects MediaStreamTrack capabilities to determine hardware zoom and torch support.
 * Returns cleanly disabled flags on browsers without hardware controls (such as iOS Safari).
 */
export function detectCameraHardwareControls(capabilities, preferredInitialZoom = DEFAULT_SCAN_CONFIG.preferredInitialZoom) {
  const caps = capabilities && typeof capabilities === 'object' ? capabilities : {};

  let zoomSupported = false;
  let minZoom = 1;
  let maxZoom = 1;
  let defaultZoom = 1;
  let zoomStep = 0.1;

  if (caps.zoom && typeof caps.zoom === 'object') {
    const rawMin = typeof caps.zoom.min === 'number' && Number.isFinite(caps.zoom.min) ? caps.zoom.min : 1;
    const rawMax = typeof caps.zoom.max === 'number' && Number.isFinite(caps.zoom.max) ? caps.zoom.max : 1;
    if (rawMax > rawMin && rawMax > 1.05) {
      zoomSupported = true;
      minZoom = Math.max(1, rawMin);
      maxZoom = Math.min(6, rawMax);
      zoomStep = typeof caps.zoom.step === 'number' && caps.zoom.step > 0 ? caps.zoom.step : 0.1;
      if (preferredInitialZoom >= minZoom && preferredInitialZoom <= maxZoom) {
        defaultZoom = Number(preferredInitialZoom.toFixed(2));
      } else {
        defaultZoom = Number(minZoom.toFixed(2));
      }
    }
  }

  const torchSupported = caps.torch === true;

  return {
    zoomSupported,
    minZoom,
    maxZoom,
    defaultZoom,
    zoomStep,
    torchSupported,
  };
}

/**
 * Computes the next zoom target for a compact 1x / 2x toggle button.
 */
export function getNextToggleZoom(currentZoom, minZoom, maxZoom) {
  const low = Number(Math.max(1, minZoom).toFixed(2));
  const high = Number(Math.min(maxZoom, 2).toFixed(2));
  if (high <= low + 0.05) return low;
  // If currently at 1x or default 1.5x (below 1.85x), toggle up to 2x; otherwise return to 1x.
  return currentZoom < Math.min(high - 0.15, 1.85) ? high : low;
}

/**
 * Tracks scan stability for live camera frames.
 */
export class ScanStabilityTracker {
  constructor(confirmWindowMs = DEFAULT_SCAN_CONFIG.confirmWindowMs) {
    this.confirmWindowMs = confirmWindowMs;
    this.lastData = '';
    this.lastTime = 0;
    this.hits = 0;
  }

  reset() {
    this.lastData = '';
    this.lastTime = 0;
    this.hits = 0;
  }

  record(data, confidence, now = Date.now()) {
    const normalized = typeof data === 'string' ? data : '';
    if (!normalized) return { confirmed: false, hits: 0 };

    if (confidence === 'clean') {
      this.reset();
      return { confirmed: true, hits: 1 };
    }

    if (this.lastData === normalized && now - this.lastTime <= this.confirmWindowMs) {
      this.hits += 1;
      this.lastTime = now;
    } else {
      this.lastData = normalized;
      this.lastTime = now;
      this.hits = 1;
    }

    if (this.hits >= 2) {
      const confirmedHits = this.hits;
      this.reset();
      return { confirmed: true, hits: confirmedHits };
    }

    return { confirmed: false, hits: this.hits };
  }
}

/**
 * Builds mobile-friendly rear-camera constraints capped at 1280x720 to avoid 4K battery/RAM drain.
 */
export function buildCameraConstraints(config = DEFAULT_SCAN_CONFIG) {
  return {
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: config.idealVideoWidth, max: config.maxVideoWidth },
      height: { ideal: config.idealVideoHeight, max: config.maxVideoHeight },
      advanced: [{ focusMode: 'continuous' }],
    },
    audio: false,
  };
}

/**
 * Builds optimal track constraints for tap-to-focus and tap-to-meter exposure at normalized {x, y}.
 */
export function buildFocusTriggerConstraints(capabilities, point = null) {
  if (!capabilities || typeof capabilities !== 'object') return null;

  const focusModes = Array.isArray(capabilities.focusMode) ? capabilities.focusMode : [];
  const exposureModes = Array.isArray(capabilities.exposureMode) ? capabilities.exposureMode : [];
  const constraint = {};

  if (focusModes.includes('single-shot')) {
    constraint.focusMode = 'single-shot';
  } else if (focusModes.includes('continuous')) {
    constraint.focusMode = 'continuous';
  }

  if (
    point &&
    typeof point.x === 'number' &&
    typeof point.y === 'number' &&
    ('pointsOfInterest' in capabilities || focusModes.length > 0)
  ) {
    constraint.pointsOfInterest = [
      {
        x: Math.max(0, Math.min(1, Number(point.x.toFixed(3)))),
        y: Math.max(0, Math.min(1, Number(point.y.toFixed(3)))),
      },
    ];
  }

  if (exposureModes.includes('continuous')) {
    constraint.exposureMode = 'continuous';
  }

  return Object.keys(constraint).length > 0 ? { advanced: [constraint] } : null;
}

/**
 * Safely applies continuous autofocus, auto-exposure, and auto-white-balance where supported.
 */
export async function applyContinuousFocusIfSupported(stream) {
  if (!stream || typeof stream.getVideoTracks !== 'function') return false;
  const track = stream.getVideoTracks()[0];
  if (!track || typeof track.applyConstraints !== 'function') return false;

  try {
    const caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
    if (!caps || typeof caps !== 'object') return false;

    const advanced = {};
    if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
      advanced.focusMode = 'continuous';
    }
    if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes('continuous')) {
      advanced.exposureMode = 'continuous';
    }
    if (Array.isArray(caps.whiteBalanceMode) && caps.whiteBalanceMode.includes('continuous')) {
      advanced.whiteBalanceMode = 'continuous';
    }

    if (Object.keys(advanced).length > 0) {
      await track.applyConstraints({ advanced: [advanced] });
      return true;
    }
  } catch {
    // Ignore unsupported camera constraints.
  }
  return false;
}

/**
 * Runs contrast + adaptive threshold fallback passes using exact-length buffer views.
 */
export function decodeWithFallbackPasses(jsQR, srcRgba, width, height, buffers) {
  buffers.ensure(width, height);
  const pixelCount = width * height;
  const rgbaView = buffers.rgba.subarray(0, pixelCount * 4);
  const grayView = buffers.gray.subarray(0, pixelCount);

  const { rgba: contrastRgba, gray } = applyGrayscaleContrastStretch(
    srcRgba,
    width,
    height,
    rgbaView,
    grayView,
  );

  const contrastHit = jsQR(contrastRgba, width, height, { inversionAttempts: 'attemptBoth' });
  if (contrastHit && contrastHit.data) {
    return { code: contrastHit, pass: 'contrast' };
  }

  const thresholdRgba = applyAdaptiveThreshold(gray, width, height, rgbaView, buffers.integral, 10);
  const thresholdHit = jsQR(thresholdRgba, width, height, { inversionAttempts: 'attemptBoth' });
  if (thresholdHit && thresholdHit.data) {
    return { code: thresholdHit, pass: 'threshold' };
  }

  return null;
}

/**
 * Creates a mobile-optimized QR scanner engine with:
 * - Off-thread Web Worker (qr-worker.js) using Transferable ArrayBuffers + busy flag
 * - 60% central reticle crop for >50% pixel reduction on live mobile streams
 * - Capped 1280x720 camera constraints
 * - Hardware-only zoom (1.5x default + 1x/2x toggle) & torch toggle
 * - 45-second idle timeout to pause camera tracks and protect mobile battery
 */
export function createQrScannerEngine(options = {}) {
  const config = { ...DEFAULT_SCAN_CONFIG, ...(options.config || {}) };
  const getJsQR =
    options.getJsQR || (() => (typeof globalThis.jsQR === 'function' ? globalThis.jsQR : null));
  const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};
  const onDetected = typeof options.onDetected === 'function' ? options.onDetected : () => {};
  const onError = typeof options.onError === 'function' ? options.onError : () => {};
  const onHardwareChange =
    typeof options.onHardwareChange === 'function' ? options.onHardwareChange : () => {};
  const onIdlePause = typeof options.onIdlePause === 'function' ? options.onIdlePause : () => {};

  const captureCanvas = document.createElement('canvas');
  const captureCtx = captureCanvas.getContext('2d', { willReadFrequently: true });
  const aggregator = new TemporalFrameAggregator(config.confirmWindowMs, 0.45);

  let videoEl = null;
  let stream = null;
  let rafId = null;
  let refocusResetTimerId = null;
  let idleTimerId = null;
  let isRunning = false;
  let isPaused = false;
  let isIdlePaused = false;
  let lastDispatchTs = 0;
  let lastRefocusTs = 0;
  let lastEvTs = 0;
  let focusingUntilTs = 0;
  let consecutiveMisses = 0;
  let startToken = 0;

  // Hardware camera controls (only active when supported by track.getCapabilities())
  let hardwareControls = {
    zoomSupported: false,
    minZoom: 1,
    maxZoom: 1,
    defaultZoom: 1,
    zoomStep: 0.1,
    torchSupported: false,
  };
  let zoomLevel = 1;
  let torchEnabled = false;
  let currentEv = 0;

  // Active crop metadata for mapping worker results back to full video frame coordinates
  let activeCropMeta = { srcX: 0, srcY: 0, srcW: 1, srcH: 1, cropW: 1, cropH: 1, videoW: 1, videoH: 1 };

  // Dedicated Web Worker with Transferable ArrayBuffers & busy-flag backpressure
  let worker = null;
  let workerDisabled = false;
  let workerBusy = false;
  let nextJobId = 1;
  const pendingPhotoJobs = new Map();

  function emitHardwareState() {
    onHardwareChange({
      zoomSupported: hardwareControls.zoomSupported,
      zoom: Number(zoomLevel.toFixed(2)),
      minZoom: hardwareControls.minZoom,
      maxZoom: hardwareControls.maxZoom,
      torchSupported: hardwareControls.torchSupported,
      torchEnabled,
    });
  }

  function clearIdleTimer() {
    if (idleTimerId !== null) {
      window.clearTimeout(idleTimerId);
      idleTimerId = null;
    }
  }

  function armIdleTimer() {
    clearIdleTimer();
    const timeoutMs = config.idleTimeoutMs;
    if (!isRunning || isPaused || !timeoutMs || timeoutMs <= 0) return;

    idleTimerId = window.setTimeout(() => {
      idleTimerId = null;
      if (!isRunning || isPaused) return;
      pauseForIdle();
    }, timeoutMs);
  }

  function resetIdleTimer() {
    if (isRunning && !isPaused) {
      armIdleTimer();
    }
  }

  function pauseForIdle() {
    isRunning = false;
    isPaused = true;
    isIdlePaused = true;
    workerBusy = false;
    clearIdleTimer();
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (refocusResetTimerId !== null) {
      window.clearTimeout(refocusResetTimerId);
      refocusResetTimerId = null;
    }
    stopTracks();
    aggregator.reset();
    torchEnabled = false;
    emitHardwareState();
    onStatus({ state: 'idle-paused', hint: '', finders: [] });
    onIdlePause();
  }

  function ensureWorker() {
    if (workerDisabled || typeof Worker !== 'function') return null;
    if (worker) return worker;

    try {
      const instance = new Worker(new URL('./qr-worker.js', import.meta.url), { type: 'module' });
      instance.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg) return;

        if (pendingPhotoJobs.has(msg.id)) {
          const resolver = pendingPhotoJobs.get(msg.id);
          pendingPhotoJobs.delete(msg.id);
          resolver(msg);
          return;
        }

        workerBusy = false;
        if (!isRunning || isPaused) return;
        if (msg.ok && msg.result) {
          handleLiveAnalysisResult(msg.result, activeCropMeta);
        }
      });

      instance.addEventListener('error', () => {
        workerDisabled = true;
        workerBusy = false;
        if (worker) {
          worker.terminate();
          worker = null;
        }
        for (const [, resolver] of pendingPhotoJobs) {
          resolver({ ok: false, error: 'WORKER_FAILED' });
        }
        pendingPhotoJobs.clear();
      });

      worker = instance;
      return worker;
    } catch {
      workerDisabled = true;
      return null;
    }
  }

  function resizeCanvasIfNeeded(canvas, width, height) {
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  }

  function getActiveTrack() {
    if (!stream || typeof stream.getVideoTracks !== 'function') return null;
    return stream.getVideoTracks()[0] || null;
  }

  function getTrackCapabilities() {
    const track = getActiveTrack();
    if (!track || typeof track.getCapabilities !== 'function') return null;
    try {
      return track.getCapabilities() || null;
    } catch {
      return null;
    }
  }

  async function setZoom(targetZoom) {
    if (!hardwareControls.zoomSupported) return zoomLevel;
    const clamped = Number(
      Math.max(hardwareControls.minZoom, Math.min(hardwareControls.maxZoom, targetZoom)).toFixed(2),
    );
    resetIdleTimer();
    if (Math.abs(clamped - zoomLevel) < 0.02) return zoomLevel;

    const track = getActiveTrack();
    if (!track || typeof track.applyConstraints !== 'function') return zoomLevel;

    try {
      await track.applyConstraints({ advanced: [{ zoom: clamped }] });
      zoomLevel = clamped;
      emitHardwareState();
    } catch {
      // Ignore unsupported hardware zoom values.
    }
    return zoomLevel;
  }

  function toggleZoom() {
    if (!hardwareControls.zoomSupported) return Promise.resolve(zoomLevel);
    const next = getNextToggleZoom(zoomLevel, hardwareControls.minZoom, hardwareControls.maxZoom);
    return setZoom(next);
  }

  async function toggleTorch() {
    if (!hardwareControls.torchSupported) return false;
    const track = getActiveTrack();
    if (!track || typeof track.applyConstraints !== 'function') return false;

    resetIdleTimer();
    const nextState = !torchEnabled;
    try {
      await track.applyConstraints({ advanced: [{ torch: nextState }] });
      torchEnabled = nextState;
      emitHardwareState();
      return torchEnabled;
    } catch {
      return torchEnabled;
    }
  }

  function getHardwareState() {
    return {
      zoomSupported: hardwareControls.zoomSupported,
      zoom: zoomLevel,
      minZoom: hardwareControls.minZoom,
      maxZoom: hardwareControls.maxZoom,
      torchSupported: hardwareControls.torchSupported,
      torchEnabled,
    };
  }

  async function maybeAdjustExposure(lighting) {
    const now = Date.now();
    if (now - lastEvTs < config.evCooldownMs) return;
    const caps = getTrackCapabilities();
    const nextEv = computeEvAdjustment(lighting, caps, currentEv);
    if (nextEv === null) return;

    const track = getActiveTrack();
    if (!track || typeof track.applyConstraints !== 'function') return;

    lastEvTs = now;
    try {
      await track.applyConstraints({ advanced: [{ exposureCompensation: nextEv }] });
      currentEv = nextEv;
    } catch {
      // Ignore if device rejects dynamic EV adjustment.
    }
  }

  function handleLiveAnalysisResult(result, meta) {
    const now = Date.now();
    const mappedFinders = remapFindersToSource(
      result.finders,
      meta.srcX,
      meta.srcY,
      meta.srcW,
      meta.srcH,
      meta.cropW,
      meta.cropH,
    );
    const trackedFinders = aggregator.updateTrackedFinders(mappedFinders, now);

    if (result.decoded && result.decoded.data) {
      consecutiveMisses = 0;
      const mappedLocation = remapLocationToSource(
        result.decoded.location,
        meta.srcX,
        meta.srcY,
        meta.srcW,
        meta.srcH,
        meta.cropW,
        meta.cropH,
      );
      const vote = aggregator.recordVote(result.decoded.data, result.decoded.confidence, now);
      if (vote.confirmed) {
        clearIdleTimer();
        onStatus({
          state: 'detected',
          hint: '',
          finders: trackedFinders,
          frameWidth: meta.videoW,
          frameHeight: meta.videoH,
          location: mappedLocation,
        });
        const shouldStop = onDetected({
          data: result.decoded.data,
          location: mappedLocation,
          frameWidth: meta.videoW,
          frameHeight: meta.videoH,
          pass: result.decoded.pass,
          source: 'camera',
        });
        if (shouldStop === true) {
          pauseScanning();
        } else {
          armIdleTimer();
        }
      } else {
        onStatus({
          state: 'confirming',
          hint: 'HOLD STEADY...',
          finders: trackedFinders,
          frameWidth: meta.videoW,
          frameHeight: meta.videoH,
          location: mappedLocation,
        });
      }
      return;
    }

    consecutiveMisses += 1;

    if (result.lighting) {
      maybeAdjustExposure(result.lighting);
    }

    if (now < focusingUntilTs) {
      onStatus({
        state: 'focusing',
        hint: 'FOCUSING...',
        finders: trackedFinders,
        frameWidth: meta.videoW,
        frameHeight: meta.videoH,
      });
      return;
    }

    const guidance = result.guidance || { state: 'scanning', hint: '' };
    if (guidance.hint) {
      onStatus({
        state: guidance.state,
        hint: guidance.hint,
        finders: trackedFinders,
        frameWidth: meta.videoW,
        frameHeight: meta.videoH,
      });
    } else if (consecutiveMisses >= 20) {
      onStatus({
        state: 'no-match',
        hint: 'TAP VIEWFINDER TO FOCUS',
        finders: trackedFinders,
        frameWidth: meta.videoW,
        frameHeight: meta.videoH,
      });
      triggerFocus({ x: 0.5, y: 0.5 }, { userInitiated: false });
    } else {
      onStatus({
        state: 'scanning',
        hint: '',
        finders: trackedFinders,
        frameWidth: meta.videoW,
        frameHeight: meta.videoH,
      });
    }
  }

  function dispatchLiveFrame(video) {
    if (!captureCtx || workerBusy) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return;

    // Crop only the central 60% reticle square before transferring pixels to the worker.
    const crop = computeCenterCropRect(vw, vh, config.reticleCropRatio);
    const scale = Math.min(1, config.workerMaxCropDim / Math.max(crop.width, crop.height));
    const fw = Math.max(1, Math.round(crop.width * scale));
    const fh = Math.max(1, Math.round(crop.height * scale));
    resizeCanvasIfNeeded(captureCanvas, fw, fh);
    captureCtx.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, fw, fh);

    const imageData = captureCtx.getImageData(0, 0, fw, fh);
    const meta = {
      srcX: crop.x,
      srcY: crop.y,
      srcW: crop.width,
      srcH: crop.height,
      cropW: fw,
      cropH: fh,
      videoW: vw,
      videoH: vh,
    };
    activeCropMeta = meta;

    const activeWorker = ensureWorker();
    if (activeWorker) {
      workerBusy = true;
      const jobId = nextJobId++;
      // Transfer ImageData.data.buffer as a zero-copy Transferable object.
      activeWorker.postMessage(
        { id: jobId, buffer: imageData.data.buffer, width: fw, height: fh, isPhoto: false },
        [imageData.data.buffer],
      );
      return;
    }

    // Main-thread fallback if Web Worker is unavailable
    const jsQR = getJsQR();
    if (!jsQR) return;
    const result = analyzeFramePipeline(jsQR, imageData.data, fw, fh, { isPhoto: false });
    handleLiveAnalysisResult(result, meta);
  }

  function tick(timestamp) {
    if (!isRunning || isPaused || !videoEl) return;

    if (
      !workerBusy &&
      timestamp - lastDispatchTs >= config.scanIntervalMs &&
      videoEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      videoEl.videoWidth > 0
    ) {
      lastDispatchTs = timestamp;
      dispatchLiveFrame(videoEl);
    }

    rafId = window.requestAnimationFrame(tick);
  }

  function stopTracks() {
    if (stream) {
      const tracks = stream.getTracks();
      for (const track of tracks) {
        if (torchEnabled && typeof track.applyConstraints === 'function') {
          try {
            track.applyConstraints({ advanced: [{ torch: false }] }).catch(() => {});
          } catch {
            // Ignore torch teardown errors.
          }
        }
        track.stop();
      }
      stream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
  }

  function stopCamera() {
    startToken += 1;
    isRunning = false;
    isPaused = false;
    isIdlePaused = false;
    workerBusy = false;
    clearIdleTimer();
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (refocusResetTimerId !== null) {
      window.clearTimeout(refocusResetTimerId);
      refocusResetTimerId = null;
    }
    stopTracks();
    aggregator.reset();
    consecutiveMisses = 0;
    lastRefocusTs = 0;
    lastEvTs = 0;
    focusingUntilTs = 0;
    currentEv = 0;
    zoomLevel = 1;
    torchEnabled = false;
    hardwareControls = {
      zoomSupported: false,
      minZoom: 1,
      maxZoom: 1,
      defaultZoom: 1,
      zoomStep: 0.1,
      torchSupported: false,
    };
    emitHardwareState();
    onStatus({ state: 'idle', hint: '', finders: [] });
  }

  function pauseScanning() {
    isPaused = true;
    clearIdleTimer();
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  async function triggerFocus(point = null, { userInitiated = false } = {}) {
    if (!stream || !isRunning || isPaused) return false;
    const track = getActiveTrack();
    if (!track || typeof track.applyConstraints !== 'function') return false;

    const now = Date.now();
    if (userInitiated) {
      resetIdleTimer();
    } else if (now - lastRefocusTs < config.refocusCooldownMs) {
      return false;
    }
    lastRefocusTs = now;

    if (userInitiated) {
      focusingUntilTs = now + 650;
      onStatus({
        state: 'focusing',
        hint: 'FOCUSING...',
        finders: aggregator.trackedFinders,
        frameWidth: activeCropMeta.videoW,
        frameHeight: activeCropMeta.videoH,
      });
    }

    let applied = false;
    try {
      const caps = getTrackCapabilities();
      const constraints = buildFocusTriggerConstraints(caps, point);
      if (constraints) {
        await track.applyConstraints(constraints);
        applied = true;
      }
    } catch {
      applied = await applyContinuousFocusIfSupported(stream);
    }

    if (refocusResetTimerId !== null) {
      window.clearTimeout(refocusResetTimerId);
    }
    refocusResetTimerId = window.setTimeout(() => {
      refocusResetTimerId = null;
      focusingUntilTs = 0;
      if (stream && isRunning && !isPaused) {
        applyContinuousFocusIfSupported(stream);
        if (userInitiated) {
          onStatus({
            state: 'scanning',
            hint: '',
            finders: aggregator.trackedFinders,
            frameWidth: activeCropMeta.videoW,
            frameHeight: activeCropMeta.videoH,
          });
        }
      }
    }, 650);

    return applied;
  }

  async function startCamera(targetVideo) {
    stopCamera();
    videoEl = targetVideo;
    const token = ++startToken;

    if (!window.isSecureContext) {
      const error = Object.assign(new Error('HTTPS required'), { name: 'InsecureContextError' });
      onStatus({ state: 'error', hint: 'HTTPS REQUIRED FOR CAMERA', finders: [] });
      onError(error, false);
      return false;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const error = Object.assign(new Error('Camera unsupported'), { name: 'UnsupportedError' });
      onStatus({ state: 'error', hint: 'CAMERA NOT SUPPORTED', finders: [] });
      onError(error, true);
      return false;
    }

    onStatus({ state: 'starting', hint: '', finders: [] });

    try {
      let mediaStream;
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia(buildCameraConstraints(config));
      } catch (firstErr) {
        if (firstErr && firstErr.name === 'OverconstrainedError') {
          try {
            mediaStream = await navigator.mediaDevices.getUserMedia({
              video: {
                facingMode: { ideal: 'environment' },
                width: { ideal: config.idealVideoWidth },
                height: { ideal: config.idealVideoHeight },
              },
              audio: false,
            });
          } catch {
            mediaStream = await navigator.mediaDevices.getUserMedia({
              video: { facingMode: { ideal: 'environment' } },
              audio: false,
            });
          }
        } else {
          throw firstErr;
        }
      }

      if (token !== startToken) {
        for (const track of mediaStream.getTracks()) track.stop();
        return false;
      }

      stream = mediaStream;
      await applyContinuousFocusIfSupported(mediaStream);

      // Query hardware capabilities for zoom (defaulting to 1.5x if supported) and torch.
      const caps = getTrackCapabilities();
      hardwareControls = detectCameraHardwareControls(caps, config.preferredInitialZoom);
      zoomLevel = hardwareControls.minZoom;
      torchEnabled = false;

      if (hardwareControls.zoomSupported && hardwareControls.defaultZoom > hardwareControls.minZoom) {
        const track = getActiveTrack();
        if (track && typeof track.applyConstraints === 'function') {
          try {
            await track.applyConstraints({
              advanced: [{ zoom: hardwareControls.defaultZoom }],
            });
            zoomLevel = hardwareControls.defaultZoom;
          } catch {
            zoomLevel = hardwareControls.minZoom;
          }
        }
      }
      emitHardwareState();

      if (videoEl) {
        // Strictly enforce iOS Safari inline playback attributes before play().
        videoEl.autoplay = true;
        videoEl.muted = true;
        videoEl.playsInline = true;
        videoEl.setAttribute('playsinline', '');
        videoEl.setAttribute('muted', '');
        videoEl.setAttribute('autoplay', '');
        videoEl.srcObject = mediaStream;
        await videoEl.play();
      }

      if (token !== startToken) {
        stopTracks();
        return false;
      }

      ensureWorker();
      isRunning = true;
      isPaused = false;
      isIdlePaused = false;
      lastDispatchTs = 0;
      armIdleTimer();
      onStatus({ state: 'scanning', hint: '', finders: [] });
      rafId = window.requestAnimationFrame(tick);
      return true;
    } catch (error) {
      if (token !== startToken) return false;
      onStatus({ state: 'error', hint: '', finders: [] });
      onError(error, window.isSecureContext);
      return false;
    }
  }

  /**
   * High-resolution multi-pass photo library import (runs off-thread in worker when available).
   */
  async function decodeImageFile(file) {
    if (!captureCtx) return { ok: false, reason: 'DECODER_UNAVAILABLE' };

    let source = null;
    let srcW = 0;
    let srcH = 0;
    let releaseSource = () => {};

    try {
      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(file);
        source = bitmap;
        srcW = bitmap.width;
        srcH = bitmap.height;
        releaseSource = () => {
          try {
            bitmap.close();
          } catch {
            // Ignore closed bitmap.
          }
        };
      } else {
        const objectUrl = URL.createObjectURL(file);
        const img = await new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = () => reject(new Error('Image load failed'));
          image.src = objectUrl;
        });
        source = img;
        srcW = img.naturalWidth || img.width;
        srcH = img.naturalHeight || img.height;
        releaseSource = () => URL.revokeObjectURL(objectUrl);
      }

      if (!srcW || !srcH) return { ok: false, reason: 'INVALID_IMAGE' };

      const scale = Math.min(1, config.galleryMaxOriginalDim / Math.max(srcW, srcH));
      const w = Math.max(1, Math.round(srcW * scale));
      const h = Math.max(1, Math.round(srcH * scale));
      const photoCanvas = document.createElement('canvas');
      photoCanvas.width = w;
      photoCanvas.height = h;
      const photoCtx = photoCanvas.getContext('2d', { willReadFrequently: true });
      if (!photoCtx) return { ok: false, reason: 'DECODER_UNAVAILABLE' };

      photoCtx.drawImage(source, 0, 0, w, h);
      const imageData = photoCtx.getImageData(0, 0, w, h);
      photoCanvas.width = 0;
      photoCanvas.height = 0;

      const activeWorker = ensureWorker();
      let analysis = null;

      if (activeWorker) {
        const jobId = nextJobId++;
        const copyBuffer = imageData.data.slice().buffer;
        const response = await new Promise((resolve) => {
          pendingPhotoJobs.set(jobId, resolve);
          activeWorker.postMessage(
            { id: jobId, buffer: copyBuffer, width: w, height: h, isPhoto: true },
            [copyBuffer],
          );
        });
        if (response && response.ok && response.result) {
          analysis = response.result;
        }
      }

      if (!analysis) {
        const jsQR = getJsQR();
        if (!jsQR) return { ok: false, reason: 'DECODER_UNAVAILABLE' };
        analysis = analyzeFramePipeline(jsQR, imageData.data, w, h, { isPhoto: true });
      }

      if (analysis.decoded && analysis.decoded.data) {
        return {
          ok: true,
          data: analysis.decoded.data,
          location: analysis.decoded.location,
          pass: analysis.decoded.pass,
        };
      }

      return { ok: false, reason: 'NO_QR_FOUND' };
    } catch {
      return { ok: false, reason: 'READ_ERROR' };
    } finally {
      releaseSource();
    }
  }

  function dispose() {
    stopCamera();
    if (worker) {
      worker.terminate();
      worker = null;
    }
    pendingPhotoJobs.clear();
    captureCanvas.width = 0;
    captureCanvas.height = 0;
    videoEl = null;
  }

  return {
    startCamera,
    stopCamera,
    pauseScanning,
    pauseForIdle,
    isIdlePaused: () => isIdlePaused,
    resetIdleTimer,
    triggerFocus,
    setZoom,
    toggleZoom,
    toggleTorch,
    getHardwareState,
    decodeImageFile,
    dispose,
  };
}
