/**
 * Background Web Worker for non-blocking multi-scale QR computer vision analysis.
 * Receives zero-copy Transferable RGBA frame buffers from the main thread.
 */
import './jsQR.js';
import { analyzeFramePipeline } from './qr-cv.js';

self.addEventListener('message', (event) => {
  const payload = event.data;
  if (!payload || !payload.buffer || !payload.width || !payload.height) {
    return;
  }

  const { id, buffer, width, height, isPhoto } = payload;
  const jsQR = typeof self.jsQR === 'function' ? self.jsQR : null;
  if (!jsQR) {
    self.postMessage({ id, ok: false, error: 'DECODER_UNAVAILABLE' });
    return;
  }

  try {
    const rgba = new Uint8ClampedArray(buffer);
    const result = analyzeFramePipeline(jsQR, rgba, width, height, { isPhoto: Boolean(isPhoto) });
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: error && error.message ? error.message : 'WORKER_ANALYSIS_ERROR',
    });
  }
});
