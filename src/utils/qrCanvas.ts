import jsQR from 'jsqr';
import type { QrLocation } from './savedLibrary';

export interface VideoQrDetection {
  data: string;
  location: QrLocation;
  frameWidth: number;
  frameHeight: number;
}

/**
 * Pulls a video frame onto an offscreen canvas and decodes via jsQR.
 * Never depends on native BarcodeDetector so iOS/Safari works offline.
 */
export function scanVideoFrame(
  video: HTMLVideoElement,
  offscreenCanvas: HTMLCanvasElement,
): VideoQrDetection | null {
  if (video.readyState < video.HAVE_ENOUGH_DATA) return null;
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) return null;

  if (offscreenCanvas.width !== width || offscreenCanvas.height !== height) {
    offscreenCanvas.width = width;
    offscreenCanvas.height = height;
  }

  const ctx = offscreenCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: 'attemptBoth',
  });

  if (!decoded || !decoded.data) return null;

  return {
    data: decoded.data,
    location: decoded.location,
    frameWidth: width,
    frameHeight: height,
  };
}

/**
 * Decodes a QR code from a gallery image file via an offscreen canvas and jsQR.
 */
export async function decodeQrFromImageFile(file: File): Promise<string | null> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Image load failed'));
      image.src = objectUrl;
    });

    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'attemptBoth',
    });

    return decoded?.data ?? null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
