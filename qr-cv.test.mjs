import test from 'node:test';
import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import {
  analyzeFramePipeline,
  applyClahe,
  applyMedian3x3,
  applySauvolaThreshold,
  buildGrayscalePyramid,
  classifyFramingGuidance,
  computeAutoZoomStep,
  computeEvAdjustment,
  computeHomography,
  detectFinderPatterns,
  estimateQuadFromFinders,
  grayToRgba,
  rgbaToGray,
  TemporalFrameAggregator,
  warpPerspectiveGray,
} from './qr-cv.js';

function renderQrRgba(text, scale = 5, margin = 4, darkVal = 0, lightVal = 255) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const modules = qr.modules.size;
  const size = (modules + margin * 2) * scale;
  const rgba = new Uint8ClampedArray(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    const my = Math.floor(y / scale) - margin;
    for (let x = 0; x < size; x += 1) {
      const mx = Math.floor(x / scale) - margin;
      const isDark =
        mx >= 0 && mx < modules && my >= 0 && my < modules && qr.modules.get(my, mx) === 1;
      const v = isDark ? darkVal : lightVal;
      const i = (y * size + x) * 4;
      rgba[i] = v;
      rgba[i + 1] = v;
      rgba[i + 2] = v;
      rgba[i + 3] = 255;
    }
  }
  return { rgba, width: size, height: size };
}

test('buildGrayscalePyramid constructs multi-scale levels from full-res down to coarse', () => {
  const gray = new Uint8Array(1280 * 720).fill(140);
  const pyramid = buildGrayscalePyramid(gray, 1280, 720, 300, 3);
  assert.equal(pyramid.length, 2);
  assert.equal(pyramid[0].width, 1280);
  assert.equal(pyramid[1].width, 640);
  assert.equal(pyramid[1].scale, 2);
});

test('CLAHE + 3x3 median + Sauvola adaptive threshold recover severe lighting gradients and noise', () => {
  const payload = 'data:text/html,<title>PosterQR</title><h1>Large Surface</h1>';
  const { rgba, width, height } = renderQrRgba(payload, 5, 4, 20, 230);
  const gray = rgbaToGray(rgba, width, height);

  // Inject steep lighting gradient + deterministic salt/pepper noise
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const shade = 0.25 + 0.75 * (x / width);
      let v = Math.round(gray[idx] * shade + (y / height) * 40);
      if ((x * 31 + y * 17) % 53 === 0) v = 255;
      gray[idx] = Math.max(0, Math.min(255, v));
    }
  }

  const denoised = applyMedian3x3(gray, width, height);
  const clahe = applyClahe(denoised, width, height, 4, 4, 2.5);
  const bin = applySauvolaThreshold(clahe, width, height);
  const decoded = jsQR(grayToRgba(bin, width, height), width, height, {
    inversionAttempts: 'attemptBoth',
  });
  assert.ok(decoded, 'Expected Sauvola + CLAHE + Median pipeline to decode gradient-lit noisy QR');
  assert.equal(decoded.data, payload);
});

test('detectFinderPatterns locates 3 QR finder patterns and estimateQuadFromFinders builds valid quad', () => {
  const payload = 'data:text/html,<title>FinderCheck</title><p>OK</p>';
  const { rgba, width, height } = renderQrRgba(payload, 6, 5, 0, 255);
  const gray = rgbaToGray(rgba, width, height);
  const finders = detectFinderPatterns(gray, width, height);
  assert.equal(finders.length >= 3, true);

  const quad = estimateQuadFromFinders(finders, width, height);
  assert.ok(quad);
  assert.equal(quad.length, 4);
});

test('4-point homography warpPerspectiveGray rectifies a skewed/angled QR capture and decodes it', () => {
  const payload = 'data:text/html,<title>SkewedWall</title><p>Angled</p>';
  const { rgba, width, height } = renderQrRgba(payload, 6, 4, 0, 255);
  const srcGray = rgbaToGray(rgba, width, height);

  // Synthesize a strongly skewed/angled perspective capture into a 560x560 canvas
  const canvasSize = 560;
  const skewedQuad = [
    { x: 110, y: 70 },
    { x: 470, y: 120 },
    { x: 430, y: 470 },
    { x: 70, y: 410 },
  ];
  const srcCorners = [
    { x: 0, y: 0 },
    { x: width - 1, y: 0 },
    { x: width - 1, y: height - 1 },
    { x: 0, y: height - 1 },
  ];
  const invH = computeHomography(skewedQuad, srcCorners);
  assert.ok(invH);

  const skewedGray = new Uint8Array(canvasSize * canvasSize).fill(240);
  for (let y = 0; y < canvasSize; y += 1) {
    for (let x = 0; x < canvasSize; x += 1) {
      const w = invH[6] * x + invH[7] * y + invH[8];
      const sx = Math.round((invH[0] * x + invH[1] * y + invH[2]) / w);
      const sy = Math.round((invH[3] * x + invH[4] * y + invH[5]) / w);
      if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
        skewedGray[y * canvasSize + x] = srcGray[sy * width + sx];
      }
    }
  }

  // Rectify back using warpPerspectiveGray
  const rectified = warpPerspectiveGray(skewedGray, canvasSize, canvasSize, skewedQuad, 360);
  assert.ok(rectified);
  const decoded = jsQR(grayToRgba(rectified.gray, rectified.width, rectified.height), rectified.width, rectified.height);
  assert.ok(decoded, 'Expected rectified homography image to decode cleanly');
  assert.equal(decoded.data, payload);

  // Also test full end-to-end analyzeFramePipeline on the skewed capture!
  const pipelineResult = analyzeFramePipeline(
    jsQR,
    grayToRgba(skewedGray, canvasSize, canvasSize),
    canvasSize,
    canvasSize,
    { isPhoto: true },
  );
  assert.ok(pipelineResult.decoded);
  assert.equal(pipelineResult.decoded.data, payload);
});

test('TemporalFrameAggregator votes across frames and smooths tracked finder coordinates', () => {
  const agg = new TemporalFrameAggregator(1200, 0.5);
  assert.equal(agg.recordVote('data:text/html,<p>1</p>', 'clean', 100).confirmed, true);
  assert.equal(agg.recordVote('data:text/html,<p>2</p>', 'fallback', 200).confirmed, false);
  assert.equal(agg.recordVote('data:text/html,<p>2</p>', 'fallback', 600).confirmed, true);

  const t1 = agg.updateTrackedFinders([{ x: 100, y: 100, size: 40, moduleSize: 5 }], 100);
  assert.equal(t1[0].x, 100);
  const t2 = agg.updateTrackedFinders([{ x: 120, y: 100, size: 40, moduleSize: 5 }], 200);
  assert.equal(t2[0].x, 110);
});

test('EV adjustment, auto-zoom, and framing guidance respond cleanly to edge, distance, and glare', () => {
  const evCaps = { exposureCompensation: { min: -2, max: 2, step: 0.25 } };
  const downEv = computeEvAdjustment({ avgLuma: 225, overexposedRatio: 0.3, underexposedRatio: 0 }, evCaps, 0);
  assert.equal(downEv < 0, true);
  const upEv = computeEvAdjustment({ avgLuma: 35, overexposedRatio: 0, underexposedRatio: 0.7 }, evCaps, 0);
  assert.equal(upEv > 0, true);

  // Distant tiny finder -> auto zoom in
  const zoomIn = computeAutoZoomStep([{ x: 500, y: 360, size: 28 }], 1000, 720, 1.0, 3.0);
  assert.equal(zoomIn > 1.0, true);

  // Edge-clipped partial finder -> move back prompt + zoom out if zoomed in
  const edgePrompt = classifyFramingGuidance([{ x: 25, y: 360, size: 120 }], 1000, 720, { avgLuma: 120, overexposedRatio: 0 });
  assert.equal(edgePrompt.state, 'move-back');
  assert.equal(edgePrompt.hint, 'MOVE BACK TO FIT ALL CORNERS');
  const zoomOut = computeAutoZoomStep([{ x: 25, y: 360, size: 120 }], 1000, 720, 2.0, 3.0);
  assert.equal(zoomOut < 2.0, true);
});
