import test from 'node:test';
import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import {
  applyAdaptiveThreshold,
  applyContinuousFocusIfSupported,
  applyGrayscaleContrastStretch,
  buildCameraConstraints,
  buildFocusTriggerConstraints,
  computeCenterCropRect,
  decodeWithFallbackPasses,
  estimateAverageLuma,
  remapLocationToSource,
  ScanStabilityTracker,
} from './qr-scanner.js';

/**
 * Renders a QR matrix into raw RGBA pixel data for deterministic Node tests.
 */
function renderQrMatrixToRgba(text, scale = 4, margin = 4, darkVal = 0, lightVal = 255) {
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

test('estimateAverageLuma accurately distinguishes dark vs bright frames', () => {
  const dark = new Uint8ClampedArray(64 * 64 * 4).fill(20);
  const bright = new Uint8ClampedArray(64 * 64 * 4).fill(210);
  for (let i = 3; i < dark.length; i += 4) {
    dark[i] = 255;
    bright[i] = 255;
  }
  assert.equal(estimateAverageLuma(dark, 64, 64) < 30, true);
  assert.equal(estimateAverageLuma(bright, 64, 64) > 190, true);
});

test('decodeWithFallbackPasses recovers washed-out low-contrast QR codes under glare', () => {
  const payload = 'data:text/html,<title>GlareTest</title><h1>Hi</h1>';
  // Extremely washed-out low-contrast frame (dark=180, light=210) that standard jsQR often misses
  const { rgba, width, height } = renderQrMatrixToRgba(payload, 5, 4, 178, 208);

  // Add simulated uneven glare gradient across the frame
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const glare = Math.round(((x + y) / (width + height)) * 35);
      const i = (y * width + x) * 4;
      const v = Math.min(255, rgba[i] + glare);
      rgba[i] = v;
      rgba[i + 1] = v;
      rgba[i + 2] = v;
    }
  }

  const buffers = {
    gray: new Uint8Array(0),
    rgba: new Uint8ClampedArray(0),
    integral: new Int32Array(0),
    ensure(w, h) {
      if (this.gray.length < w * h) this.gray = new Uint8Array(w * h);
      if (this.rgba.length < w * h * 4) this.rgba = new Uint8ClampedArray(w * h * 4);
      if (this.integral.length < (w + 1) * (h + 1)) this.integral = new Int32Array((w + 1) * (h + 1));
    },
  };

  const hit = decodeWithFallbackPasses(jsQR, rgba, width, height, buffers);
  assert.ok(hit, 'Expected fallback pass to decode glared low-contrast QR');
  assert.equal(hit.code.data, payload);
});

test('applyGrayscaleContrastStretch and applyAdaptiveThreshold preserve binary contrast cleanly', () => {
  const { rgba, width, height } = renderQrMatrixToRgba('data:text/html,<p>Shadow</p>', 4, 4, 90, 145);
  const { rgba: stretched, gray } = applyGrayscaleContrastStretch(rgba, width, height);
  assert.equal(stretched.length, rgba.length);

  const binarized = applyAdaptiveThreshold(gray, width, height);
  const decoded = jsQR(binarized, width, height, { inversionAttempts: 'attemptBoth' });
  assert.ok(decoded);
  assert.equal(decoded.data, 'data:text/html,<p>Shadow</p>');
});

test('ScanStabilityTracker confirms clean hits immediately and requires 2 consistent hits for fallbacks', () => {
  const tracker = new ScanStabilityTracker(1000);

  // Clean hit confirms immediately
  assert.deepEqual(tracker.record('data:text/html,<p>A</p>', 'clean', 100), {
    confirmed: true,
    hits: 1,
  });

  // Fallback hit requires 2 consistent matches within window
  assert.deepEqual(tracker.record('data:text/html,<p>B</p>', 'fallback', 200), {
    confirmed: false,
    hits: 1,
  });
  // Different noisy read resets counter
  assert.deepEqual(tracker.record('data:text/html,<p>C</p>', 'fallback', 300), {
    confirmed: false,
    hits: 1,
  });
  // Second consistent read within window confirms!
  assert.deepEqual(tracker.record('data:text/html,<p>C</p>', 'fallback', 700), {
    confirmed: true,
    hits: 2,
  });

  // Expired window does not confirm
  assert.deepEqual(tracker.record('data:text/html,<p>D</p>', 'fallback', 1000), {
    confirmed: false,
    hits: 1,
  });
  assert.deepEqual(tracker.record('data:text/html,<p>D</p>', 'fallback', 2500), {
    confirmed: false,
    hits: 1,
  });
});

test('computeCenterCropRect, remapLocationToSource, and buildCameraConstraints produce exact values', () => {
  const crop = computeCenterCropRect(1280, 720, 0.5);
  assert.deepEqual(crop, { x: 460, y: 180, width: 360, height: 360 });

  const remapped = remapLocationToSource(
    {
      topLeftCorner: { x: 0, y: 0 },
      topRightCorner: { x: 640, y: 0 },
      bottomRightCorner: { x: 640, y: 640 },
      bottomLeftCorner: { x: 0, y: 640 },
    },
    crop.x,
    crop.y,
    crop.width,
    crop.height,
    640,
    640,
  );
  assert.deepEqual(remapped.topLeftCorner, { x: 460, y: 180 });
  assert.deepEqual(remapped.bottomRightCorner, { x: 820, y: 540 });

  const constraints = buildCameraConstraints();
  assert.equal(constraints.video.facingMode.ideal, 'environment');
  assert.equal(constraints.video.width.ideal, 1920);
  assert.equal(constraints.video.height.ideal, 1080);
  assert.equal(constraints.video.width.max, 3840);
  assert.equal(constraints.video.height.max, 2160);
  assert.equal(constraints.video.advanced[0].focusMode, 'continuous');
});

test('buildFocusTriggerConstraints builds single-shot + pointsOfInterest or safe fallbacks', () => {
  const fullCaps = {
    focusMode: ['manual', 'single-shot', 'continuous'],
    exposureMode: ['continuous'],
    pointsOfInterest: true,
  };
  const tapped = buildFocusTriggerConstraints(fullCaps, { x: 0.3456, y: 0.7891 });
  assert.deepEqual(tapped, {
    advanced: [
      {
        focusMode: 'single-shot',
        pointsOfInterest: [{ x: 0.346, y: 0.789 }],
        exposureMode: 'continuous',
      },
    ],
  });

  const contOnly = buildFocusTriggerConstraints({ focusMode: ['continuous'] });
  assert.deepEqual(contOnly, { advanced: [{ focusMode: 'continuous' }] });

  assert.equal(buildFocusTriggerConstraints({}), null);
});

test('applyContinuousFocusIfSupported applies continuous focus, exposure, and white-balance safely', async () => {
  const applied = [];
  const fakeStream = {
    getVideoTracks: () => [
      {
        getCapabilities: () => ({
          focusMode: ['single-shot', 'continuous'],
          exposureMode: ['continuous'],
          whiteBalanceMode: ['continuous'],
        }),
        applyConstraints: async (c) => {
          applied.push(c);
        },
      },
    ],
  };

  const ok = await applyContinuousFocusIfSupported(fakeStream);
  assert.equal(ok, true);
  assert.deepEqual(applied, [
    {
      advanced: [
        {
          focusMode: 'continuous',
          exposureMode: 'continuous',
          whiteBalanceMode: 'continuous',
        },
      ],
    },
  ]);
});

test('decodeWithFallbackPasses handles non-square frames when reusable buffer is larger', () => {
  const oversizedBuffers = {
    gray: new Uint8Array(640 * 640),
    rgba: new Uint8ClampedArray(640 * 640 * 4),
    integral: new Int32Array(641 * 641),
    ensure() {},
  };
  const nonSquare = new Uint8ClampedArray(320 * 240 * 4).fill(120);
  // Must not throw "Malformed data passed to binarizer."
  const hit = decodeWithFallbackPasses(jsQR, nonSquare, 320, 240, oversizedBuffers);
  assert.equal(hit, null);
});
