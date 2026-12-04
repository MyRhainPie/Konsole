/**
 * Pure vanilla JS computer vision & QR decoding pipeline.
 * Runs identically inside Web Workers, main browser thread, and Node unit tests.
 * Zero external CDNs, zero DOM dependencies.
 */

/**
 * Converts RGBA pixel buffer to 8-bit grayscale using Rec. 601 integer weights.
 */
export function rgbaToGray(rgba, width, height, outGray) {
  const len = width * height;
  const gray = outGray && outGray.length >= len ? outGray.subarray(0, len) : new Uint8Array(len);
  for (let p = 0; p < len; p += 1) {
    const i = p * 4;
    gray[p] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  }
  return gray;
}

/**
 * Expands 8-bit grayscale buffer into RGBA for jsQR consumption.
 */
export function grayToRgba(gray, width, height, outRgba) {
  const len = width * height;
  const rgba =
    outRgba && outRgba.length >= len * 4
      ? outRgba.subarray(0, len * 4)
      : new Uint8ClampedArray(len * 4);
  for (let p = 0; p < len; p += 1) {
    const v = gray[p];
    const i = p * 4;
    rgba[i] = v;
    rgba[i + 1] = v;
    rgba[i + 2] = v;
    rgba[i + 3] = 255;
  }
  return rgba;
}

/**
 * Samples frame brightness, shadow ratio, and glare/highlight clipping ratio.
 */
export function estimateLightingStats(gray, width, height) {
  const total = width * height;
  if (!gray || total <= 0) {
    return { avgLuma: 128, overexposedRatio: 0, underexposedRatio: 0 };
  }
  const stride = Math.max(1, Math.floor(total / 2048));
  let sum = 0;
  let over = 0;
  let under = 0;
  let count = 0;

  for (let p = 0; p < total; p += stride) {
    const v = gray[p];
    sum += v;
    if (v >= 245) over += 1;
    if (v <= 32) under += 1;
    count += 1;
  }

  return {
    avgLuma: count ? sum / count : 128,
    overexposedRatio: count ? over / count : 0,
    underexposedRatio: count ? under / count : 0,
  };
}

/**
 * Box-filter 2x downsampling of a grayscale plane (anti-aliased for large QR codes).
 */
export function downsampleGray2x(gray, width, height) {
  const outW = Math.max(1, Math.floor(width / 2));
  const outH = Math.max(1, Math.floor(height / 2));
  const out = new Uint8Array(outW * outH);

  for (let y = 0; y < outH; y += 1) {
    const r0 = y * 2 * width;
    const r1 = (y * 2 + 1) * width;
    const dstRow = y * outW;
    for (let x = 0; x < outW; x += 1) {
      const sx = x * 2;
      out[dstRow + x] = (gray[r0 + sx] + gray[r0 + sx + 1] + gray[r1 + sx] + gray[r1 + sx + 1] + 2) >> 2;
    }
  }

  return { gray: out, width: outW, height: outH };
}

/**
 * Builds a multi-scale grayscale image pyramid covering high-density full-res frames
 * down to coarse scales for physically huge QR codes spanning the viewport.
 */
export function buildGrayscalePyramid(gray, width, height, minDim = 320, maxLevels = 3) {
  const levels = [{ gray, width, height, scale: 1 }];
  let curGray = gray;
  let curW = width;
  let curH = height;
  let curScale = 1;

  while (levels.length < maxLevels && Math.min(curW, curH) >= minDim * 1.5) {
    const next = downsampleGray2x(curGray, curW, curH);
    curGray = next.gray;
    curW = next.width;
    curH = next.height;
    curScale *= 2;
    levels.push({ gray: curGray, width: curW, height: curH, scale: curScale });
  }

  return levels;
}

/**
 * Contrast Limited Adaptive Histogram Equalization (CLAHE) with bilinear tile interpolation.
 * Normalizes severe glare, shadows, and uneven illumination across physically large codes.
 */
export function applyClahe(gray, width, height, tilesX = 4, tilesY = 4, clipLimitFactor = 2.6) {
  const out = new Uint8Array(width * height);
  if (width < 16 || height < 16) {
    out.set(gray);
    return out;
  }

  const txCount = Math.max(2, Math.min(8, tilesX));
  const tyCount = Math.max(2, Math.min(8, tilesY));
  const tileW = width / txCount;
  const tileH = height / tyCount;
  const luts = new Array(txCount * tyCount);

  for (let ty = 0; ty < tyCount; ty += 1) {
    const y0 = Math.floor(ty * tileH);
    const y1 = ty === tyCount - 1 ? height : Math.floor((ty + 1) * tileH);
    for (let tx = 0; tx < txCount; tx += 1) {
      const x0 = Math.floor(tx * tileW);
      const x1 = tx === txCount - 1 ? width : Math.floor((tx + 1) * tileW);
      const hist = new Uint32Array(256);
      let tilePixels = 0;

      for (let y = y0; y < y1; y += 1) {
        const row = y * width;
        for (let x = x0; x < x1; x += 1) {
          hist[gray[row + x]] += 1;
          tilePixels += 1;
        }
      }

      if (tilePixels === 0) {
        const idLut = new Uint8Array(256);
        for (let i = 0; i < 256; i += 1) idLut[i] = i;
        luts[ty * txCount + tx] = idLut;
        continue;
      }

      const clipLimit = Math.max(2, Math.round((tilePixels / 256) * clipLimitFactor));
      let excess = 0;
      for (let i = 0; i < 256; i += 1) {
        if (hist[i] > clipLimit) {
          excess += hist[i] - clipLimit;
          hist[i] = clipLimit;
        }
      }

      const redist = Math.floor(excess / 256);
      const rem = excess % 256;
      for (let i = 0; i < 256; i += 1) {
        hist[i] += redist + (i < rem ? 1 : 0);
      }

      const lut = new Uint8Array(256);
      let cdf = 0;
      const scale = 255 / tilePixels;
      for (let i = 0; i < 256; i += 1) {
        cdf += hist[i];
        lut[i] = Math.min(255, Math.round(cdf * scale));
      }
      luts[ty * txCount + tx] = lut;
    }
  }

  for (let y = 0; y < height; y += 1) {
    const fy = (y + 0.5) / tileH - 0.5;
    const ty0 = Math.max(0, Math.min(tyCount - 1, Math.floor(fy)));
    const ty1 = Math.max(0, Math.min(tyCount - 1, ty0 + 1));
    const wy = Math.max(0, Math.min(1, fy - ty0));
    const row = y * width;

    for (let x = 0; x < width; x += 1) {
      const fx = (x + 0.5) / tileW - 0.5;
      const tx0 = Math.max(0, Math.min(txCount - 1, Math.floor(fx)));
      const tx1 = Math.max(0, Math.min(txCount - 1, tx0 + 1));
      const wx = Math.max(0, Math.min(1, fx - tx0));

      const v = gray[row + x];
      const top = luts[ty0 * txCount + tx0][v] * (1 - wx) + luts[ty0 * txCount + tx1][v] * wx;
      const bot = luts[ty1 * txCount + tx0][v] * (1 - wx) + luts[ty1 * txCount + tx1][v] * wx;
      out[row + x] = Math.round(top * (1 - wy) + bot * wy);
    }
  }

  return out;
}

/**
 * Light edge-preserving 3x3 median blur to remove video compression blocks and surface texture
 * noise without softening crisp QR module edges.
 */
export function applyMedian3x3(gray, width, height) {
  const out = new Uint8Array(width * height);
  if (width < 3 || height < 3) {
    out.set(gray);
    return out;
  }

  // Copy border pixels
  for (let x = 0; x < width; x += 1) {
    out[x] = gray[x];
    out[(height - 1) * width + x] = gray[(height - 1) * width + x];
  }
  for (let y = 1; y < height - 1; y += 1) {
    out[y * width] = gray[y * width];
    out[y * width + width - 1] = gray[y * width + width - 1];
  }

  const win = new Uint8Array(9);
  for (let y = 1; y < height - 1; y += 1) {
    const r0 = (y - 1) * width;
    const r1 = y * width;
    const r2 = (y + 1) * width;
    for (let x = 1; x < width - 1; x += 1) {
      win[0] = gray[r0 + x - 1];
      win[1] = gray[r0 + x];
      win[2] = gray[r0 + x + 1];
      win[3] = gray[r1 + x - 1];
      win[4] = gray[r1 + x];
      win[5] = gray[r1 + x + 1];
      win[6] = gray[r2 + x - 1];
      win[7] = gray[r2 + x];
      win[8] = gray[r2 + x + 1];

      // Insertion sort 9 values (fast in V8/SpiderMonkey/JSC)
      for (let i = 1; i < 9; i += 1) {
        const key = win[i];
        let j = i - 1;
        while (j >= 0 && win[j] > key) {
          win[j + 1] = win[j];
          j -= 1;
        }
        win[j + 1] = key;
      }
      out[r1 + x] = win[4];
    }
  }

  return out;
}

/**
 * Sauvola adaptive local thresholding using dual integral images (sum & squared sum)
 * for O(1) local mean and standard deviation per pixel:
 *   T(x, y) = mean * (1 + k * (std / R - 1))
 */
export function applySauvolaThreshold(gray, width, height, options = {}) {
  const k = typeof options.k === 'number' ? options.k : 0.24;
  const R = typeof options.R === 'number' ? options.R : 128;
  const radius =
    typeof options.radius === 'number'
      ? options.radius
      : Math.max(7, Math.min(28, Math.floor(Math.min(width, height) / 18)));

  const strideW = width + 1;
  const size = strideW * (height + 1);
  const intSum = new Float64Array(size);
  const intSq = new Float64Array(size);

  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    let rowSq = 0;
    const curOff = (y + 1) * strideW;
    const prevOff = y * strideW;
    const gOff = y * width;

    for (let x = 0; x < width; x += 1) {
      const v = gray[gOff + x];
      rowSum += v;
      rowSq += v * v;
      intSum[curOff + x + 1] = intSum[prevOff + x + 1] + rowSum;
      intSq[curOff + x + 1] = intSq[prevOff + x + 1] + rowSq;
    }
  }

  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const y1 = Math.max(0, y - radius);
    const y2 = Math.min(height - 1, y + radius);
    const r1 = y1 * strideW;
    const r2 = (y2 + 1) * strideW;
    const gOff = y * width;

    for (let x = 0; x < width; x += 1) {
      const x1 = Math.max(0, x - radius);
      const x2 = Math.min(width - 1, x + radius);
      const area = (x2 - x1 + 1) * (y2 - y1 + 1);

      const sum =
        intSum[r2 + x2 + 1] - intSum[r1 + x2 + 1] - intSum[r2 + x1] + intSum[r1 + x1];
      const sq =
        intSq[r2 + x2 + 1] - intSq[r1 + x2 + 1] - intSq[r2 + x1] + intSq[r1 + x1];

      const mean = sum / area;
      const variance = Math.max(0, sq / area - mean * mean);
      const std = Math.sqrt(variance);
      const threshold = mean * (1 + k * (std / R - 1));

      out[gOff + x] = gray[gOff + x] <= threshold ? 0 : 255;
    }
  }

  return out;
}

function matchesFinderRatio(c0, c1, c2, c3, c4) {
  const total = c0 + c1 + c2 + c3 + c4;
  if (total < 7) return false;
  const moduleSize = total / 7;
  const maxVar = moduleSize * 0.55;
  return (
    Math.abs(c0 - moduleSize) < maxVar &&
    Math.abs(c1 - moduleSize) < maxVar &&
    Math.abs(c2 - 3 * moduleSize) < maxVar * 2.2 &&
    Math.abs(c3 - moduleSize) < maxVar &&
    Math.abs(c4 - moduleSize) < maxVar
  );
}

function crossCheckVertical(binary, width, height, cx, startY, maxCount, origTotal) {
  const x = Math.round(cx);
  if (x < 0 || x >= width) return null;

  let y = startY;
  let c2 = 0;
  while (y >= 0 && binary[y * width + x] === 0 && c2 <= maxCount) {
    c2 += 1;
    y -= 1;
  }
  if (y < 0 || c2 > maxCount) return null;

  let c1 = 0;
  while (y >= 0 && binary[y * width + x] !== 0 && c1 <= maxCount) {
    c1 += 1;
    y -= 1;
  }
  if (y < 0 || c1 === 0) return null;

  let c0 = 0;
  while (y >= 0 && binary[y * width + x] === 0 && c0 <= maxCount) {
    c0 += 1;
    y -= 1;
  }
  if (c0 === 0) return null;

  y = startY + 1;
  while (y < height && binary[y * width + x] === 0 && c2 <= maxCount) {
    c2 += 1;
    y += 1;
  }
  if (y >= height || c2 > maxCount) return null;

  let c3 = 0;
  while (y < height && binary[y * width + x] !== 0 && c3 <= maxCount) {
    c3 += 1;
    y += 1;
  }
  if (y >= height || c3 === 0) return null;

  let c4 = 0;
  while (y < height && binary[y * width + x] === 0 && c4 <= maxCount) {
    c4 += 1;
    y += 1;
  }
  if (c4 === 0) return null;

  const total = c0 + c1 + c2 + c3 + c4;
  if (Math.abs(total - origTotal) * 5 >= origTotal * 2) return null;
  if (!matchesFinderRatio(c0, c1, c2, c3, c4)) return null;

  return {
    y: y - c4 - c3 - c2 / 2,
    moduleSize: total / 7,
  };
}

/**
 * Detects QR finder patterns (1:1:3:1:1 dark/light ratio) across the full binary image.
 * Returns clustered finder centers sorted by strength: [{ x, y, moduleSize, count }].
 */
export function detectFinderPatterns(binary, width, height) {
  const clusters = [];
  const rowSkip = Math.max(1, Math.min(4, Math.floor(height / 140)));

  for (let y = rowSkip; y < height - rowSkip; y += rowSkip) {
    const row = y * width;
    const state = [0, 0, 0, 0, 0];
    let cur = 0;

    for (let x = 0; x < width; x += 1) {
      const isBlack = binary[row + x] === 0;
      if (isBlack) {
        if ((cur & 1) === 1) cur += 1;
        state[cur] += 1;
      } else if ((cur & 1) === 0) {
        if (cur === 4) {
          if (matchesFinderRatio(state[0], state[1], state[2], state[3], state[4])) {
            const total = state[0] + state[1] + state[2] + state[3] + state[4];
            const cx = x - state[4] - state[3] - state[2] / 2;
            const vert = crossCheckVertical(binary, width, height, cx, y, state[2] * 2, total);
            if (vert) {
              const estMod = (total / 7 + vert.moduleSize) / 2;
              let merged = false;
              for (const cl of clusters) {
                const dist = Math.hypot(cl.x - cx, cl.y - vert.y);
                if (dist < Math.max(10, cl.moduleSize * 3.5)) {
                  const n = cl.count + 1;
                  cl.x = (cl.x * cl.count + cx) / n;
                  cl.y = (cl.y * cl.count + vert.y) / n;
                  cl.moduleSize = (cl.moduleSize * cl.count + estMod) / n;
                  cl.count = n;
                  merged = true;
                  break;
                }
              }
              if (!merged) {
                clusters.push({ x: cx, y: vert.y, moduleSize: estMod, count: 1 });
              }
            }
          }
          state[0] = state[2];
          state[1] = state[3];
          state[2] = state[4];
          state[3] = 1;
          state[4] = 0;
          cur = 3;
        } else {
          cur += 1;
          state[cur] += 1;
        }
      } else {
        state[cur] += 1;
      }
    }
  }

  return clusters
    .filter((c) => c.count >= 2 || c.moduleSize >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6)
    .map((c) => ({
      x: Number(c.x.toFixed(2)),
      y: Number(c.y.toFixed(2)),
      moduleSize: Number(c.moduleSize.toFixed(2)),
      size: Number((c.moduleSize * 7).toFixed(2)),
      count: c.count,
    }));
}

/**
 * Orders 3 detected finder patterns into (topLeft, topRight, bottomLeft), projects
 * the 4th bottom-right corner, and expands outward to include quiet-zone margins.
 */
export function estimateQuadFromFinders(finders, imgWidth, imgHeight) {
  if (!Array.isArray(finders) || finders.length < 3) return null;
  const [a, b, c] = finders;

  const dAB = Math.hypot(a.x - b.x, a.y - b.y);
  const dBC = Math.hypot(b.x - c.x, b.y - c.y);
  const dCA = Math.hypot(c.x - a.x, c.y - a.y);

  // Longest side connects TR and BL; the opposite vertex is TL.
  let tl;
  let p1;
  let p2;
  if (dBC >= dAB && dBC >= dCA) {
    tl = a;
    p1 = b;
    p2 = c;
  } else if (dCA >= dAB && dCA >= dBC) {
    tl = b;
    p1 = a;
    p2 = c;
  } else {
    tl = c;
    p1 = a;
    p2 = b;
  }

  // Cross product determines clockwise orientation (TL -> TR -> BL)
  const cross = (p1.x - tl.x) * (p2.y - tl.y) - (p1.y - tl.y) * (p2.x - tl.x);
  const tr = cross > 0 ? p1 : p2;
  const bl = cross > 0 ? p2 : p1;
  const br = { x: tr.x + bl.x - tl.x, y: tr.y + bl.y - tl.y };

  // Expand each corner outward from center by ~5.5 modules (3.5 finder radius + 2 quiet zone)
  const mod = Math.max(2, (tl.moduleSize + tr.moduleSize + bl.moduleSize) / 3);
  const ux = tr.x - tl.x;
  const uy = tr.y - tl.y;
  const uLen = Math.hypot(ux, uy) || 1;
  const vx = bl.x - tl.x;
  const vy = bl.y - tl.y;
  const vLen = Math.hypot(vx, vy) || 1;

  const pad = mod * 5.8;
  const exU = (ux / uLen) * pad;
  const eyU = (uy / uLen) * pad;
  const exV = (vx / vLen) * pad;
  const eyV = (vy / vLen) * pad;

  const clampPt = (x, y) => ({
    x: Math.max(0, Math.min(imgWidth - 1, x)),
    y: Math.max(0, Math.min(imgHeight - 1, y)),
  });

  return [
    clampPt(tl.x - exU - exV, tl.y - eyU - eyV),
    clampPt(tr.x + exU - exV, tr.y + eyU - eyV),
    clampPt(br.x + exU + exV, br.y + eyU + eyV),
    clampPt(bl.x - exU + exV, bl.y - eyU + eyV),
  ];
}

/**
 * Solves an 8x8 linear system via Gaussian elimination with partial pivoting to compute
 * the 3x3 planar homography matrix mapping dstQuad -> srcQuad (for inverse bilinear warping).
 */
export function computeHomography(dstQuad, srcQuad) {
  const A = [];
  const b = [];

  for (let i = 0; i < 4; i += 1) {
    const x = dstQuad[i].x;
    const y = dstQuad[i].y;
    const u = srcQuad[i].x;
    const v = srcQuad[i].y;

    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const n = 8;
  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let maxAbs = Math.abs(A[col][col]);
    for (let r = col + 1; r < n; r += 1) {
      const val = Math.abs(A[r][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-10) return null;

    if (pivotRow !== col) {
      [A[col], A[pivotRow]] = [A[pivotRow], A[col]];
      [b[col], b[pivotRow]] = [b[pivotRow], b[col]];
    }

    const pivot = A[col][col];
    for (let c = col; c < n; c += 1) A[col][c] /= pivot;
    b[col] /= pivot;

    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = A[r][col];
      if (factor === 0) continue;
      for (let c = col; c < n; c += 1) {
        A[r][c] -= factor * A[col][c];
      }
      b[r] -= factor * b[col];
    }
  }

  return [b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], 1];
}

/**
 * Perspective-rectifies a skewed 4-point quadrilateral region from a grayscale image
 * into a crisp fronto-parallel square buffer using bilinear interpolation.
 */
export function warpPerspectiveGray(gray, width, height, srcQuad, outSize = 480) {
  const dstQuad = [
    { x: 0, y: 0 },
    { x: outSize - 1, y: 0 },
    { x: outSize - 1, y: outSize - 1 },
    { x: 0, y: outSize - 1 },
  ];
  const H = computeHomography(dstQuad, srcQuad);
  if (!H) return null;

  const out = new Uint8Array(outSize * outSize);
  const maxX = width - 1;
  const maxY = height - 1;

  for (let dy = 0; dy < outSize; dy += 1) {
    const rowOff = dy * outSize;
    for (let dx = 0; dx < outSize; dx += 1) {
      const w = H[6] * dx + H[7] * dy + H[8];
      if (Math.abs(w) < 1e-8) {
        out[rowOff + dx] = 255;
        continue;
      }
      const sx = (H[0] * dx + H[1] * dy + H[2]) / w;
      const sy = (H[3] * dx + H[4] * dy + H[5]) / w;

      if (sx < 0 || sy < 0 || sx >= maxX || sy >= maxY) {
        out[rowOff + dx] = 255;
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const r0 = y0 * width + x0;
      const r1 = r0 + width;

      const top = gray[r0] * (1 - fx) + gray[r0 + 1] * fx;
      const bot = gray[r1] * (1 - fx) + gray[r1 + 1] * fx;
      out[rowOff + dx] = Math.round(top * (1 - fy) + bot * fy);
    }
  }

  return { gray: out, width: outSize, height: outSize, homography: H };
}

/**
 * Maps a point from a rectified square back to original source frame coordinates via H.
 */
export function mapRectifiedPoint(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8] || 1;
  return {
    x: Number(((H[0] * x + H[1] * y + H[2]) / w).toFixed(2)),
    y: Number(((H[3] * x + H[4] * y + H[5]) / w).toFixed(2)),
  };
}

/**
 * Scales jsQR location coordinates back to source image dimensions.
 */
export function scaleLocation(location, scaleX, scaleY, offsetX = 0, offsetY = 0) {
  if (!location) return null;
  const m = (pt) => ({
    x: Number((offsetX + pt.x * scaleX).toFixed(2)),
    y: Number((offsetY + pt.y * scaleY).toFixed(2)),
  });
  return {
    topLeftCorner: m(location.topLeftCorner),
    topRightCorner: m(location.topRightCorner),
    bottomRightCorner: m(location.bottomRightCorner),
    bottomLeftCorner: m(location.bottomLeftCorner),
  };
}

/**
 * Computes exposure compensation (EV) nudge based on glare clipping or underexposure.
 */
export function computeEvAdjustment(lighting, capabilities, currentEv = 0) {
  if (!capabilities || !capabilities.exposureCompensation) return null;
  const { min = -2, max = 2, step = 0.25 } = capabilities.exposureCompensation;
  const safeStep = step > 0 ? step : 0.25;

  let nextEv = currentEv;
  if (lighting.overexposedRatio > 0.16 || lighting.avgLuma > 205) {
    nextEv = Math.max(min, currentEv - safeStep * 2);
  } else if (lighting.avgLuma < 52 || lighting.underexposedRatio > 0.55) {
    nextEv = Math.min(max, currentEv + safeStep * 2);
  } else {
    return null;
  }

  const quantized = Math.round(nextEv / safeStep) * safeStep;
  const clamped = Number(Math.max(min, Math.min(max, quantized)).toFixed(3));
  return Math.abs(clamped - currentEv) >= safeStep * 0.5 ? clamped : null;
}

/**
 * Computes automatic digital/optical zoom-in when small distant finder patterns are seen,
 * or zoom-out when finder patterns are clipped right against the viewport edge.
 */
export function computeAutoZoomStep(finders, frameWidth, frameHeight, currentZoom = 1, maxZoom = 3) {
  if (!Array.isArray(finders) || finders.length === 0 || !frameWidth || !frameHeight) {
    return null;
  }
  const minSide = Math.min(frameWidth, frameHeight);
  const marginX = frameWidth * 0.08;
  const marginY = frameHeight * 0.08;

  const anyNearEdge = finders.some(
    (f) => f.x < marginX || f.x > frameWidth - marginX || f.y < marginY || f.y > frameHeight - marginY,
  );
  if (anyNearEdge && currentZoom > 1.05) {
    return Number(Math.max(1, currentZoom - 0.35).toFixed(2));
  }

  const avgFinderSize = finders.reduce((sum, f) => sum + (f.size || 0), 0) / finders.length;
  // Distant / dense code: finder square is less than 6% of viewport min side
  if (!anyNearEdge && avgFinderSize > 0 && avgFinderSize < minSide * 0.06 && currentZoom < maxZoom) {
    return Number(Math.min(maxZoom, currentZoom + 0.35).toFixed(2));
  }

  return null;
}

/**
 * Produces real-time guided UX feedback from detected finder patterns and lighting stats.
 */
export function classifyFramingGuidance(finders, frameWidth, frameHeight, lighting) {
  const count = Array.isArray(finders) ? finders.length : 0;
  const marginX = frameWidth * 0.09;
  const marginY = frameHeight * 0.09;
  const minSide = Math.min(frameWidth, frameHeight);

  if (count === 1 || count === 2) {
    const nearEdge = finders.some(
      (f) => f.x < marginX || f.x > frameWidth - marginX || f.y < marginY || f.y > frameHeight - marginY,
    );
    const avgSize = finders.reduce((s, f) => s + (f.size || 0), 0) / count;
    if (nearEdge || avgSize > minSide * 0.17) {
      return { state: 'move-back', hint: 'MOVE BACK TO FIT ALL CORNERS' };
    }
    if (avgSize < minSide * 0.06) {
      return { state: 'zooming', hint: 'ZOOMING IN ON CODE...' };
    }
    return { state: 'partial', hint: 'ALIGN ALL 3 CORNERS IN FRAME' };
  }

  if (count >= 3) {
    return { state: 'rectifying', hint: 'HOLD STEADY — ALIGNING ANGLE' };
  }

  if (lighting && lighting.overexposedRatio > 0.22) {
    return { state: 'glare', hint: 'GLARE DETECTED — TILT SLIGHTLY' };
  }
  if (lighting && lighting.avgLuma < 46) {
    return { state: 'low-light', hint: 'LOW LIGHT — ADJUSTING EXPOSURE' };
  }

  return { state: 'scanning', hint: '' };
}

/**
 * Temporal multi-frame voting and EMA finder/bounding-box tracker.
 * Stabilizes noisy partial reads across consecutive frames without blocking clean reads.
 */
export class TemporalFrameAggregator {
  constructor(windowMs = 1500, smoothAlpha = 0.45) {
    this.windowMs = windowMs;
    this.smoothAlpha = smoothAlpha;
    this.votes = [];
    this.trackedFinders = [];
  }

  reset() {
    this.votes = [];
    this.trackedFinders = [];
  }

  recordVote(data, confidence, now = Date.now()) {
    if (!data || typeof data !== 'string') return { confirmed: false, votes: 0 };
    if (confidence === 'clean') {
      this.votes = [];
      return { confirmed: true, votes: 1 };
    }

    this.votes = this.votes.filter((entry) => now - entry.time <= this.windowMs);
    this.votes.push({ data, time: now });

    const count = this.votes.filter((entry) => entry.data === data).length;
    if (count >= 2) {
      this.votes = [];
      return { confirmed: true, votes: count };
    }

    return { confirmed: false, votes: count };
  }

  updateTrackedFinders(finders, now = Date.now()) {
    if (!Array.isArray(finders) || finders.length === 0) {
      this.trackedFinders = this.trackedFinders.filter((f) => now - f.lastSeen <= 450);
      return this.trackedFinders;
    }

    const alpha = this.smoothAlpha;
    const next = [];
    const usedPrev = new Set();

    for (const f of finders) {
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < this.trackedFinders.length; i += 1) {
        if (usedPrev.has(i)) continue;
        const prev = this.trackedFinders[i];
        const dist = Math.hypot(prev.x - f.x, prev.y - f.y);
        if (dist < Math.max(48, f.size * 1.4) && dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }

      if (bestIdx >= 0) {
        usedPrev.add(bestIdx);
        const prev = this.trackedFinders[bestIdx];
        next.push({
          x: Number((prev.x * (1 - alpha) + f.x * alpha).toFixed(2)),
          y: Number((prev.y * (1 - alpha) + f.y * alpha).toFixed(2)),
          size: Number((prev.size * (1 - alpha) + f.size * alpha).toFixed(2)),
          moduleSize: f.moduleSize,
          lastSeen: now,
        });
      } else {
        next.push({ ...f, lastSeen: now });
      }
    }

    this.trackedFinders = next;
    return this.trackedFinders;
  }
}

/**
 * Runs the full-frame multi-scale QR analysis pipeline:
 * 1. Fast full-frame pyramid sweep (coarse for physically huge codes -> full-res for dense codes)
 * 2. CLAHE + 3x3 Median + Sauvola adaptive binarization across scales
 * 3. Full-frame 1:1:3:1:1 finder pattern detection + 4-point homography perspective rectification
 */
export function analyzeFramePipeline(jsQR, rgba, width, height, options = {}) {
  const isPhoto = Boolean(options.isPhoto);
  const fullGray = rgbaToGray(rgba, width, height);
  const lighting = estimateLightingStats(fullGray, width, height);

  // Build full-frame image pyramid (Level 0: high-res, Level 1: 1/2x, Level 2: 1/4x)
  const pyramid = buildGrayscalePyramid(fullGray, width, height, 300, isPhoto ? 4 : 3);

  // Stage 1: Direct full-frame multi-scale jsQR sweep (checks medium -> coarse -> full-res)
  const sweepOrder =
    pyramid.length >= 3
      ? [pyramid[1], pyramid[2], pyramid[0], ...pyramid.slice(3)]
      : pyramid.length === 2
        ? [pyramid[1], pyramid[0]]
        : [pyramid[0]];

  for (let i = 0; i < sweepOrder.length; i += 1) {
    const lvl = sweepOrder[i];
    const lvlRgba = lvl.scale === 1 ? rgba : grayToRgba(lvl.gray, lvl.width, lvl.height);
    const hit = jsQR(lvlRgba, lvl.width, lvl.height, {
      inversionAttempts: isPhoto || lvl.scale > 1 ? 'attemptBoth' : 'dontInvert',
    });
    if (hit && hit.data) {
      return {
        decoded: {
          data: hit.data,
          location: scaleLocation(hit.location, width / lvl.width, height / lvl.height),
          frameWidth: width,
          frameHeight: height,
          pass: `pyramid-x${lvl.scale}`,
          confidence: lvl.scale === 1 || isPhoto ? 'clean' : 'fallback',
        },
        finders: [],
        lighting,
        guidance: { state: 'detected', hint: '' },
      };
    }
  }

  // Stage 2: Preprocess working pyramid level (CLAHE + Median 3x3 + Sauvola adaptive threshold)
  const workLevels = isPhoto
    ? pyramid.slice(0, Math.min(3, pyramid.length))
    : pyramid.length >= 2
      ? [pyramid[1], pyramid[0]]
      : [pyramid[0]];

  let detectedFinders = [];

  for (const lvl of workLevels) {
    const denoised = applyMedian3x3(lvl.gray, lvl.width, lvl.height);
    const clahe = applyClahe(denoised, lvl.width, lvl.height, 4, 4, 2.6);

    // 2a: Try CLAHE grayscale directly (preserves subtle antialiasing on dense codes)
    const claheRgba = grayToRgba(clahe, lvl.width, lvl.height);
    const claheHit = jsQR(claheRgba, lvl.width, lvl.height, { inversionAttempts: 'attemptBoth' });
    if (claheHit && claheHit.data) {
      return {
        decoded: {
          data: claheHit.data,
          location: scaleLocation(claheHit.location, width / lvl.width, height / lvl.height),
          frameWidth: width,
          frameHeight: height,
          pass: `clahe-x${lvl.scale}`,
          confidence: 'fallback',
        },
        finders: [],
        lighting,
        guidance: { state: 'detected', hint: '' },
      };
    }

    // 2b: Sauvola adaptive thresholding for lighting gradients across large surfaces
    const sauvola = applySauvolaThreshold(clahe, lvl.width, lvl.height);
    const sauvolaRgba = grayToRgba(sauvola, lvl.width, lvl.height);
    const sauvolaHit = jsQR(sauvolaRgba, lvl.width, lvl.height, { inversionAttempts: 'attemptBoth' });
    if (sauvolaHit && sauvolaHit.data) {
      return {
        decoded: {
          data: sauvolaHit.data,
          location: scaleLocation(sauvolaHit.location, width / lvl.width, height / lvl.height),
          frameWidth: width,
          frameHeight: height,
          pass: `sauvola-x${lvl.scale}`,
          confidence: 'fallback',
        },
        finders: [],
        lighting,
        guidance: { state: 'detected', hint: '' },
      };
    }

    // Stage 3: Full-frame finder pattern detection + 4-point homography perspective rectification
    const rawFinders = detectFinderPatterns(sauvola, lvl.width, lvl.height);
    if (rawFinders.length > detectedFinders.length) {
      const sx = width / lvl.width;
      const sy = height / lvl.height;
      detectedFinders = rawFinders.map((f) => ({
        x: Number((f.x * sx).toFixed(2)),
        y: Number((f.y * sy).toFixed(2)),
        size: Number((f.size * ((sx + sy) / 2)).toFixed(2)),
        moduleSize: Number((f.moduleSize * ((sx + sy) / 2)).toFixed(2)),
        count: f.count,
      }));
    }

    if (rawFinders.length >= 3) {
      const quad = estimateQuadFromFinders(rawFinders, lvl.width, lvl.height);
      if (quad) {
        const warpSize = isPhoto ? 640 : 480;
        // Warp from full-resolution source quad when available to preserve dense module detail!
        const sx = width / lvl.width;
        const sy = height / lvl.height;
        const fullQuad = quad.map((pt) => ({ x: pt.x * sx, y: pt.y * sy }));
        const warped = warpPerspectiveGray(fullGray, width, height, fullQuad, warpSize);

        if (warped) {
          const warpedClahe = applyClahe(
            applyMedian3x3(warped.gray, warped.width, warped.height),
            warped.width,
            warped.height,
            4,
            4,
            2.4,
          );
          const warpedBin = applySauvolaThreshold(warpedClahe, warped.width, warped.height);
          const candidates = [
            { img: grayToRgba(warpedClahe, warped.width, warped.height), tag: 'homography-clahe' },
            { img: grayToRgba(warpedBin, warped.width, warped.height), tag: 'homography-sauvola' },
          ];

          for (const cand of candidates) {
            const rectHit = jsQR(cand.img, warped.width, warped.height, {
              inversionAttempts: 'attemptBoth',
            });
            if (rectHit && rectHit.data) {
              const H = warped.homography;
              return {
                decoded: {
                  data: rectHit.data,
                  location: {
                    topLeftCorner: mapRectifiedPoint(H, rectHit.location.topLeftCorner.x, rectHit.location.topLeftCorner.y),
                    topRightCorner: mapRectifiedPoint(H, rectHit.location.topRightCorner.x, rectHit.location.topRightCorner.y),
                    bottomRightCorner: mapRectifiedPoint(H, rectHit.location.bottomRightCorner.x, rectHit.location.bottomRightCorner.y),
                    bottomLeftCorner: mapRectifiedPoint(H, rectHit.location.bottomLeftCorner.x, rectHit.location.bottomLeftCorner.y),
                  },
                  frameWidth: width,
                  frameHeight: height,
                  pass: cand.tag,
                  confidence: 'fallback',
                },
                finders: detectedFinders,
                lighting,
                guidance: { state: 'detected', hint: '' },
              };
            }
          }
        }
      }
    }
  }

  return {
    decoded: null,
    finders: detectedFinders,
    lighting,
    guidance: classifyFramingGuidance(detectedFinders, width, height, lighting),
  };
}
