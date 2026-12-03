/**
 * Adaptive offline-first QR scanner engine using local jsQR and HTML5 Canvas.
 * Pure vanilla ES module — zero UI markup, zero external CDNs, reusable buffers.
 */

export const DEFAULT_SCAN_CONFIG = {
  fullFrameMaxWidth: 720,
  cropRatio: 0.62,
  cropTargetSize: 640,
  galleryMaxOriginalDim: 1800,
  galleryScaledDim: 960,
  scanIntervalMs: 175,
  confirmWindowMs: 1200,
  lowLightLumaThreshold: 48,
  lowLightFramesBeforeHint: 5,
  noMatchFramesBeforeHint: 16,
  idealVideoWidth: 1280,
  idealVideoHeight: 720,
};

/**
 * Computes fast strided average luminance (0–255) to detect low-light frames
 * without iterating over every pixel.
 */
export function estimateAverageLuma(rgba, width, height) {
  const totalPixels = width * height;
  if (!rgba || totalPixels <= 0) return 255;

  const stride = Math.max(1, Math.floor(totalPixels / 1024));
  let sum = 0;
  let count = 0;

  for (let p = 0; p < totalPixels; p += stride) {
    const i = p * 4;
    // Fast integer approximation of Rec. 601 luminance
    sum += (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
    count += 1;
  }

  return count > 0 ? sum / count : 255;
}

/**
 * Converts RGBA into a contrast-stretched grayscale RGBA image (in-place or into output buffer).
 * Uses 2nd–98th percentile clipping so specular glare spots do not collapse contrast.
 */
export function applyGrayscaleContrastStretch(srcRgba, width, height, outRgba, grayOut) {
  const pixelCount = width * height;
  const gray = grayOut && grayOut.length >= pixelCount ? grayOut : new Uint8Array(pixelCount);
  const dst = outRgba && outRgba.length >= pixelCount * 4 ? outRgba : new Uint8ClampedArray(pixelCount * 4);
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
 * Bradley–Roth style local adaptive thresholding using an integral image.
 * Recovers QR modules under uneven lighting, screen glare, and cast shadows.
 */
export function applyAdaptiveThreshold(gray, width, height, outRgba, integralBuf, bias = 10) {
  const pixelCount = width * height;
  const dst = outRgba && outRgba.length >= pixelCount * 4 ? outRgba : new Uint8ClampedArray(pixelCount * 4);
  const strideW = width + 1;
  const integralSize = strideW * (height + 1);
  const integral = integralBuf && integralBuf.length >= integralSize
    ? integralBuf
    : new Int32Array(integralSize);

  // Zero first row
  for (let x = 0; x < strideW; x += 1) {
    integral[x] = 0;
  }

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
 * Computes centered square crop bounds inside a source frame.
 */
export function computeCenterCropRect(sourceWidth, sourceHeight, cropRatio = 0.62) {
  const minSide = Math.min(sourceWidth, sourceHeight);
  const size = Math.max(1, Math.round(minSide * cropRatio));
  const x = Math.max(0, Math.round((sourceWidth - size) / 2));
  const y = Math.max(0, Math.round((sourceHeight - size) / 2));
  return { x, y, width: size, height: size };
}

/**
 * Tracks scan stability for live camera frames:
 * - Clean full-frame matches confirm immediately (or after 1 hit when confidence === 'clean').
 * - Fallback / enhanced-pass matches require 2 consistent detections of the same payload
 *   within `confirmWindowMs` to filter out noisy false positives.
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
    if (!normalized) {
      return { confirmed: false, hits: 0 };
    }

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
 * Builds optimal rear-camera getUserMedia constraints with continuous focus hint
 * when supported, while keeping fallbacks safe across iOS Safari, Firefox, and Android Chrome.
 */
export function buildCameraConstraints(config = DEFAULT_SCAN_CONFIG) {
  return {
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: config.idealVideoWidth },
      height: { ideal: config.idealVideoHeight },
      advanced: [{ focusMode: 'continuous' }],
    },
    audio: false,
  };
}

/**
 * Safely applies continuous autofocus on an active video track if the browser/device exposes it.
 */
export async function applyContinuousFocusIfSupported(stream) {
  if (!stream || typeof stream.getVideoTracks !== 'function') return false;
  const track = stream.getVideoTracks()[0];
  if (!track || typeof track.applyConstraints !== 'function') return false;

  try {
    const caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
    if (caps && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
      await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      return true;
    }
  } catch {
    // Ignore unsupported focus constraints on older or restricted browsers.
  }
  return false;
}

/**
 * Pure reusable buffer pool to prevent repeated typed array allocations during fallback passes.
 */
function createWorkBuffers() {
  return {
    gray: new Uint8Array(0),
    rgba: new Uint8ClampedArray(0),
    integral: new Int32Array(0),
    ensure(width, height) {
      const pixels = width * height;
      if (this.gray.length < pixels) {
        this.gray = new Uint8Array(pixels);
      }
      if (this.rgba.length < pixels * 4) {
        this.rgba = new Uint8ClampedArray(pixels * 4);
      }
      const integralLen = (width + 1) * (height + 1);
      if (this.integral.length < integralLen) {
        this.integral = new Int32Array(integralLen);
      }
    },
  };
}

/**
 * Runs fallback grayscale contrast stretch and adaptive threshold passes ONLY when
 * standard jsQR returned null.
 */
export function decodeWithFallbackPasses(jsQR, srcRgba, width, height, buffers) {
  buffers.ensure(width, height);
  const { rgba: contrastRgba, gray } = applyGrayscaleContrastStretch(
    srcRgba,
    width,
    height,
    buffers.rgba,
    buffers.gray,
  );

  const contrastHit = jsQR(contrastRgba, width, height, {
    inversionAttempts: 'attemptBoth',
  });
  if (contrastHit && contrastHit.data) {
    return { code: contrastHit, pass: 'contrast' };
  }

  const thresholdRgba = applyAdaptiveThreshold(
    gray,
    width,
    height,
    buffers.rgba,
    buffers.integral,
    10,
  );
  const thresholdHit = jsQR(thresholdRgba, width, height, {
    inversionAttempts: 'attemptBoth',
  });
  if (thresholdHit && thresholdHit.data) {
    return { code: thresholdHit, pass: 'threshold' };
  }

  return null;
}

/**
 * Creates a reusable, UI-free QR scanner controller managing:
 * - Camera lifecycle & continuous focus
 * - Throttled multi-pass live scanning (full-frame -> reticle crop/upscale -> contrast/threshold)
 * - Stability confirmation on live frames
 * - Multi-pass instant gallery image decoding
 * - Reusable offscreen canvases and clean bitmap/stream teardown
 */
export function createQrScannerEngine(options = {}) {
  const config = { ...DEFAULT_SCAN_CONFIG, ...(options.config || {}) };
  const getJsQR = options.getJsQR || (() => (typeof globalThis.jsQR === 'function' ? globalThis.jsQR : null));
  const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};
  const onDetected = typeof options.onDetected === 'function' ? options.onDetected : () => {};
  const onError = typeof options.onError === 'function' ? options.onError : () => {};

  // Reusable offscreen canvases (allocated once, resized only when dimensions change).
  const fullCanvas = document.createElement('canvas');
  const fullCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
  const cropCanvas = document.createElement('canvas');
  const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
  const buffers = createWorkBuffers();
  const stability = new ScanStabilityTracker(config.confirmWindowMs);

  let videoEl = null;
  let stream = null;
  let rafId = null;
  let isRunning = false;
  let isPaused = false;
  let lastAttemptTs = 0;
  let consecutiveLowLight = 0;
  let consecutiveMisses = 0;
  let lastStatusKey = '';
  let startToken = 0;

  function emitStatus(state, hint = '', extra = {}) {
    const key = `${state}|${hint}`;
    if (key === lastStatusKey) return;
    lastStatusKey = key;
    onStatus({ state, hint, ...extra });
  }

  function resizeCanvasIfNeeded(canvas, width, height) {
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  }

  function stopTracks() {
    if (stream) {
      for (const track of stream.getTracks()) {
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
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    stopTracks();
    stability.reset();
    consecutiveLowLight = 0;
    consecutiveMisses = 0;
    lastStatusKey = '';
    emitStatus('idle', '');
  }

  function pauseScanning() {
    isPaused = true;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function decodeLiveFrame(video) {
    const jsQR = getJsQR();
    if (!jsQR || !fullCtx || !cropCtx) return null;

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;

    // Pass 1: Fast capped full-frame decode (low CPU).
    const fullScale = Math.min(1, config.fullFrameMaxWidth / Math.max(vw, vh));
    const fw = Math.max(1, Math.round(vw * fullScale));
    const fh = Math.max(1, Math.round(vh * fullScale));
    resizeCanvasIfNeeded(fullCanvas, fw, fh);
    fullCtx.drawImage(video, 0, 0, fw, fh);
    const fullImg = fullCtx.getImageData(0, 0, fw, fh);

    const fastHit = jsQR(fullImg.data, fw, fh, { inversionAttempts: 'dontInvert' });
    if (fastHit && fastHit.data) {
      return {
        data: fastHit.data,
        location: remapLocationToSource(fastHit.location, 0, 0, vw, vh, fw, fh),
        frameWidth: vw,
        frameHeight: vh,
        pass: 'full',
        confidence: 'clean',
        avgLuma: 255,
      };
    }

    // Track ambient brightness from fast full-frame buffer.
    const avgLuma = estimateAverageLuma(fullImg.data, fw, fh);

    // Pass 2: Central reticle crop & upscale (crucial for dense or distant QR codes).
    const crop = computeCenterCropRect(vw, vh, config.cropRatio);
    const cw = config.cropTargetSize;
    const ch = config.cropTargetSize;
    resizeCanvasIfNeeded(cropCanvas, cw, ch);
    cropCtx.imageSmoothingEnabled = true;
    cropCtx.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, cw, ch);
    const cropImg = cropCtx.getImageData(0, 0, cw, ch);

    const cropHit = jsQR(cropImg.data, cw, ch, { inversionAttempts: 'attemptBoth' });
    if (cropHit && cropHit.data) {
      return {
        data: cropHit.data,
        location: remapLocationToSource(cropHit.location, crop.x, crop.y, crop.width, crop.height, cw, ch),
        frameWidth: vw,
        frameHeight: vh,
        pass: 'crop',
        confidence: 'fallback',
        avgLuma,
      };
    }

    // Pass 3: Grayscale contrast stretch + adaptive threshold ONLY after standard passes miss.
    const enhancedCrop = decodeWithFallbackPasses(jsQR, cropImg.data, cw, ch, buffers);
    if (enhancedCrop) {
      return {
        data: enhancedCrop.code.data,
        location: remapLocationToSource(
          enhancedCrop.code.location,
          crop.x,
          crop.y,
          crop.width,
          crop.height,
          cw,
          ch,
        ),
        frameWidth: vw,
        frameHeight: vh,
        pass: `crop-${enhancedCrop.pass}`,
        confidence: 'fallback',
        avgLuma,
      };
    }

    // Pass 4: Fallback contrast/threshold on full frame (catches off-center codes under glare).
    const enhancedFull = decodeWithFallbackPasses(jsQR, fullImg.data, fw, fh, buffers);
    if (enhancedFull) {
      return {
        data: enhancedFull.code.data,
        location: remapLocationToSource(enhancedFull.code.location, 0, 0, vw, vh, fw, fh),
        frameWidth: vw,
        frameHeight: vh,
        pass: `full-${enhancedFull.pass}`,
        confidence: 'fallback',
        avgLuma,
      };
    }

    return { miss: true, avgLuma };
  }

  function tick(timestamp) {
    if (!isRunning || isPaused || !videoEl) return;

    if (
      timestamp - lastAttemptTs >= config.scanIntervalMs &&
      videoEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      videoEl.videoWidth > 0
    ) {
      lastAttemptTs = timestamp;
      const result = decodeLiveFrame(videoEl);

      if (result && !result.miss) {
        consecutiveLowLight = 0;
        consecutiveMisses = 0;

        const check = stability.record(result.data, result.confidence, Date.now());
        if (check.confirmed) {
          emitStatus('detected', '');
          const shouldStop = onDetected({
            data: result.data,
            location: result.location,
            frameWidth: result.frameWidth,
            frameHeight: result.frameHeight,
            pass: result.pass,
            source: 'camera',
          });
          if (shouldStop === true) {
            pauseScanning();
            return;
          }
        } else {
          emitStatus('confirming', 'HOLD STEADY...', {
            location: result.location,
            frameWidth: result.frameWidth,
            frameHeight: result.frameHeight,
          });
        }
      } else if (result && result.miss) {
        consecutiveMisses += 1;
        if (result.avgLuma < config.lowLightLumaThreshold) {
          consecutiveLowLight += 1;
        } else {
          consecutiveLowLight = 0;
        }

        if (consecutiveLowLight >= config.lowLightFramesBeforeHint) {
          emitStatus('low-light', 'LOW LIGHT — MOVE TO BRIGHTER AREA');
        } else if (consecutiveMisses >= config.noMatchFramesBeforeHint) {
          emitStatus('no-match', 'HOLD STEADY — CENTER QR IN FRAME');
        } else {
          emitStatus('scanning', '');
        }
      }
    }

    rafId = window.requestAnimationFrame(tick);
  }

  async function startCamera(targetVideo) {
    stopCamera();
    videoEl = targetVideo;
    const token = ++startToken;

    if (!window.isSecureContext) {
      const error = Object.assign(new Error('HTTPS required'), { name: 'InsecureContextError' });
      emitStatus('error', 'HTTPS REQUIRED FOR CAMERA');
      onError(error, false);
      return false;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const error = Object.assign(new Error('Camera unsupported'), { name: 'UnsupportedError' });
      emitStatus('error', 'CAMERA NOT SUPPORTED');
      onError(error, true);
      return false;
    }

    emitStatus('starting', '');

    try {
      let mediaStream;
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia(buildCameraConstraints(config));
      } catch (firstErr) {
        // Retry with minimal constraints if advanced focusMode caused OverconstrainedError.
        if (firstErr && firstErr.name === 'OverconstrainedError') {
          mediaStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' } },
            audio: false,
          });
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

      if (videoEl) {
        videoEl.srcObject = mediaStream;
        await videoEl.play();
      }

      if (token !== startToken) {
        stopTracks();
        return false;
      }

      isRunning = true;
      isPaused = false;
      lastAttemptTs = 0;
      emitStatus('scanning', '');
      rafId = window.requestAnimationFrame(tick);
      return true;
    } catch (error) {
      if (token !== startToken) return false;
      emitStatus('error', '');
      onError(error, window.isSecureContext);
      return false;
    }
  }

  /**
   * Multi-pass instant gallery image decoder (single match confirms immediately).
   * Always cleans up ImageBitmap / ObjectURL handles in finally.
   */
  async function decodeImageFile(file) {
    const jsQR = getJsQR();
    if (!jsQR || !fullCtx || !cropCtx) {
      return { ok: false, reason: 'DECODER_UNAVAILABLE' };
    }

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
            // Ignore already-closed bitmap.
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

      if (!srcW || !srcH) {
        return { ok: false, reason: 'INVALID_IMAGE' };
      }

      // Attempt 1: Original image (capped only at safe 1800px ceiling for huge photos).
      const origScale = Math.min(1, config.galleryMaxOriginalDim / Math.max(srcW, srcH));
      const ow = Math.max(1, Math.round(srcW * origScale));
      const oh = Math.max(1, Math.round(srcH * origScale));
      resizeCanvasIfNeeded(fullCanvas, ow, oh);
      fullCtx.drawImage(source, 0, 0, ow, oh);
      const origImg = fullCtx.getImageData(0, 0, ow, oh);

      const origHit = jsQR(origImg.data, ow, oh, { inversionAttempts: 'attemptBoth' });
      if (origHit && origHit.data) {
        return {
          ok: true,
          data: origHit.data,
          location: remapLocationToSource(origHit.location, 0, 0, srcW, srcH, ow, oh),
          pass: 'gallery-original',
        };
      }

      // Attempt 2: Scaled working pass (smooths moire on screen-to-screen photos).
      const scaledScale = Math.min(1, config.galleryScaledDim / Math.max(srcW, srcH));
      const sw = Math.max(1, Math.round(srcW * scaledScale));
      const sh = Math.max(1, Math.round(srcH * scaledScale));
      let workingData = origImg.data;
      let workingW = ow;
      let workingH = oh;

      if (sw !== ow || sh !== oh) {
        resizeCanvasIfNeeded(fullCanvas, sw, sh);
        fullCtx.drawImage(source, 0, 0, sw, sh);
        const scaledImg = fullCtx.getImageData(0, 0, sw, sh);
        workingData = scaledImg.data;
        workingW = sw;
        workingH = sh;

        const scaledHit = jsQR(workingData, workingW, workingH, { inversionAttempts: 'attemptBoth' });
        if (scaledHit && scaledHit.data) {
          return {
            ok: true,
            data: scaledHit.data,
            location: remapLocationToSource(scaledHit.location, 0, 0, srcW, srcH, workingW, workingH),
            pass: 'gallery-scaled',
          };
        }
      }

      // Attempt 3: High-contrast grayscale + adaptive threshold pass on full scaled image.
      const enhancedFull = decodeWithFallbackPasses(jsQR, workingData, workingW, workingH, buffers);
      if (enhancedFull) {
        return {
          ok: true,
          data: enhancedFull.code.data,
          location: remapLocationToSource(
            enhancedFull.code.location,
            0,
            0,
            srcW,
            srcH,
            workingW,
            workingH,
          ),
          pass: `gallery-${enhancedFull.pass}`,
        };
      }

      // Attempt 4: Central crop & upscale + high-contrast/threshold (screenshots & distant photos).
      const crop = computeCenterCropRect(srcW, srcH, 0.68);
      const cw = config.cropTargetSize;
      const ch = config.cropTargetSize;
      resizeCanvasIfNeeded(cropCanvas, cw, ch);
      cropCtx.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, cw, ch);
      const cropImg = cropCtx.getImageData(0, 0, cw, ch);

      const cropHit = jsQR(cropImg.data, cw, ch, { inversionAttempts: 'attemptBoth' });
      if (cropHit && cropHit.data) {
        return {
          ok: true,
          data: cropHit.data,
          location: remapLocationToSource(cropHit.location, crop.x, crop.y, crop.width, crop.height, cw, ch),
          pass: 'gallery-crop',
        };
      }

      const enhancedCrop = decodeWithFallbackPasses(jsQR, cropImg.data, cw, ch, buffers);
      if (enhancedCrop) {
        return {
          ok: true,
          data: enhancedCrop.code.data,
          location: remapLocationToSource(
            enhancedCrop.code.location,
            crop.x,
            crop.y,
            crop.width,
            crop.height,
            cw,
            ch,
          ),
          pass: `gallery-crop-${enhancedCrop.pass}`,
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
    fullCanvas.width = 0;
    fullCanvas.height = 0;
    cropCanvas.width = 0;
    cropCanvas.height = 0;
    videoEl = null;
  }

  return {
    startCamera,
    stopCamera,
    pauseScanning,
    decodeImageFile,
    dispose,
  };
}
