import { ImageUp, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { classifyCameraError, parseHtmlDataUri } from '../utils/payloadDecoder';
import { decodeQrFromImageFile, scanVideoFrame } from '../utils/qrCanvas';
import { mapQrLocationToViewport, type ReticleBoxPct } from '../utils/savedLibrary';

interface CameraScannerProps {
  onValidScan: (rawUri: string) => void;
  onToast: (message: string, tone?: 'error' | 'info') => void;
}

const DEFAULT_RETICLE: ReticleBoxPct = {
  leftPct: 22,
  topPct: 22,
  widthPct: 56,
  heightPct: 56,
};

function buildReticleCornerPaths(box: ReticleBoxPct): string {
  const x1 = box.leftPct;
  const y1 = box.topPct;
  const x2 = box.leftPct + box.widthPct;
  const y2 = box.topPct + box.heightPct;
  const arm = Math.max(5, Math.min(11, Math.min(box.widthPct, box.heightPct) * 0.24));

  return [
    `M ${x1} ${y1 + arm} V ${y1} H ${x1 + arm}`,
    `M ${x2 - arm} ${y1} H ${x2} V ${y1 + arm}`,
    `M ${x1} ${y2 - arm} V ${y2} H ${x1 + arm}`,
    `M ${x2 - arm} ${y2} H ${x2} V ${y2 - arm}`,
  ].join(' ');
}

export function CameraScanner({ onValidScan, onToast }: CameraScannerProps) {
  const bezelRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const lockTimerRef = useRef<number>(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lockedRef = useRef(false);
  const lastRejectRef = useRef<{ raw: string; at: number }>({ raw: '', at: 0 });

  const onValidScanRef = useRef(onValidScan);
  onValidScanRef.current = onValidScan;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;

  const [cameraState, setCameraState] = useState<'starting' | 'live' | 'error'>('starting');
  const [errorLabel, setErrorLabel] = useState<string>('');
  const [reticle, setReticle] = useState<ReticleBoxPct>(DEFAULT_RETICLE);
  const [reticleState, setReticleState] = useState<'idle' | 'locked' | 'rejected'>('idle');
  const [isDragging, setIsDragging] = useState(false);

  const stopCamera = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (lockTimerRef.current) {
      window.clearTimeout(lockTimerRef.current);
      lockTimerRef.current = 0;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    lockedRef.current = false;
    setReticle(DEFAULT_RETICLE);
    setReticleState('idle');
    setErrorLabel('');
    setCameraState('starting');

    const isSecure = typeof window !== 'undefined' && window.isSecureContext;
    const hasMedia =
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

    if (!isSecure || !hasMedia) {
      const info = classifyCameraError(null, isSecure, hasMedia);
      setErrorLabel(info.label);
      setCameraState('error');
      onToastRef.current(info.toastMessage, 'error');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });

      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        stopCamera();
        return;
      }

      video.srcObject = stream;
      video.setAttribute('playsinline', 'true');
      await video.play();
      setCameraState('live');

      if (!offscreenCanvasRef.current) {
        offscreenCanvasRef.current = document.createElement('canvas');
      }

      const tick = () => {
        if (!streamRef.current || !videoRef.current || !offscreenCanvasRef.current || lockedRef.current) {
          return;
        }

        const hit = scanVideoFrame(videoRef.current, offscreenCanvasRef.current);
        if (hit) {
          const bezel = bezelRef.current;
          const viewW = bezel ? bezel.clientWidth : hit.frameWidth;
          const viewH = bezel ? bezel.clientHeight : hit.frameHeight;
          const snapped = mapQrLocationToViewport(
            hit.location,
            hit.frameWidth,
            hit.frameHeight,
            viewW,
            viewH,
          );

          const parsed = parseHtmlDataUri(hit.data);
          if (parsed.ok) {
            // Snap reticle to code.location, vibrate 40ms, hold 200ms, then stop camera & launch.
            lockedRef.current = true;
            setReticle(snapped);
            setReticleState('locked');
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
              navigator.vibrate(40);
            }
            const detectedRaw = hit.data;
            lockTimerRef.current = window.setTimeout(() => {
              stopCamera();
              onValidScanRef.current(detectedRaw);
            }, 200);
            return;
          }

          const now = Date.now();
          if (lastRejectRef.current.raw !== hit.data || now - lastRejectRef.current.at > 1800) {
            lastRejectRef.current = { raw: hit.data, at: now };
            setReticle(snapped);
            setReticleState('rejected');
            onToastRef.current(parsed.message, 'error');
            window.setTimeout(() => {
              if (!lockedRef.current) {
                setReticle(DEFAULT_RETICLE);
                setReticleState('idle');
              }
            }, 260);
          }
        }

        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      stopCamera();
      const info = classifyCameraError(err, isSecure, hasMedia);
      setErrorLabel(info.label);
      setCameraState('error');
      onToastRef.current(info.toastMessage, 'error');
    }
  }, [stopCamera]);

  useEffect(() => {
    void startCamera();
    return () => {
      stopCamera();
    };
  }, [startCamera, stopCamera]);

  const handleImageFile = async (file: File) => {
    try {
      const decoded = await decodeQrFromImageFile(file);
      if (!decoded) {
        onToastRef.current('NO QR CODE DETECTED IN IMAGE', 'error');
        return;
      }

      const parsed = parseHtmlDataUri(decoded);
      if (!parsed.ok) {
        onToastRef.current(parsed.message, 'error');
        return;
      }

      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(40);
      }
      stopCamera();
      onValidScanRef.current(decoded);
    } catch {
      onToastRef.current('FAILED TO READ IMAGE FILE', 'error');
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await handleImageFile(file);
  };

  const handleDrop = async (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file && file.type.startsWith('image/')) {
      await handleImageFile(file);
    }
  };

  const reticleStroke =
    reticleState === 'locked'
      ? '#4fd1c5'
      : reticleState === 'rejected'
        ? '#ff6b6b'
        : '#f4f4f8';

  return (
    <section
      aria-label="QR Scanner"
      className="animate-k-view mx-auto flex w-full max-w-md flex-col items-center gap-4"
    >
      {/* 32-bit Handheld Viewport Bezel */}
      <div className="k-panel w-full rounded-sm p-2.5">
        <div
          ref={bezelRef}
          data-testid="camera-viewfinder"
          data-camera-state={cameraState}
          data-reticle-state={reticleState}
          onDragOver={(event) => {
            event.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`relative aspect-square w-full overflow-hidden rounded-sm border-2 bg-[#121420] transition-colors duration-120 ${
            isDragging ? 'border-[#4fd1c5]' : 'border-[#0c0d16]'
          }`}
        >
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            aria-label="Rear camera viewfinder"
            className={`h-full w-full object-cover transition-opacity duration-120 ${
              cameraState === 'live' ? 'opacity-100' : 'opacity-0'
            }`}
          />

          {/* Dynamic pixel-corner reticle snapping to code.location */}
          {cameraState === 'live' && (
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              <path
                d={buildReticleCornerPaths(reticle)}
                fill="none"
                stroke={reticleStroke}
                strokeWidth="2.4"
                strokeLinecap="square"
                strokeLinejoin="miter"
                className="transition-all duration-100 ease-out"
              />
            </svg>
          )}

          {isDragging && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-[#181a28]/90">
              <ImageUp className="h-7 w-7 text-[#4fd1c5]" aria-hidden="true" />
              <span className="text-xs font-bold tracking-widest text-[#f4f4f8] uppercase">
                DROP QR IMAGE
              </span>
            </div>
          )}

          {cameraState === 'starting' && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#121420]">
              <span className="text-xs font-bold tracking-widest text-[#4fd1c5] uppercase">
                STARTING CAMERA...
              </span>
            </div>
          )}

          {cameraState === 'error' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#121420] px-4 text-center">
              <span className="text-xs font-bold tracking-widest text-[#ff6b6b] uppercase">
                {errorLabel || 'CAMERA UNAVAILABLE'}
              </span>
              <button
                type="button"
                onClick={() => void startCamera()}
                className="k-btn-sm inline-flex min-h-[40px] items-center gap-2 rounded-sm bg-[#252940] px-4 py-2 text-xs font-bold tracking-widest text-[#f4f4f8] uppercase hover:bg-[#313654] cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5 text-[#4fd1c5]" aria-hidden="true" />
                <span>RETRY</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Single compact tactile action below viewfinder: LOAD QR IMAGE */}
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        className="k-btn inline-flex min-h-[46px] w-full items-center justify-center gap-2.5 rounded-sm bg-[#252940] px-5 py-2.5 text-xs font-bold tracking-widest text-[#f4f4f8] uppercase hover:bg-[#2f3452] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4fd1c5] cursor-pointer"
      >
        <ImageUp className="h-4 w-4 shrink-0 text-[#4fd1c5]" aria-hidden="true" />
        <span>LOAD QR IMAGE</span>
      </button>

      <input
        ref={fileInputRef}
        data-testid="qr-file-input"
        type="file"
        accept="image/*"
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleFileChange}
        className="sr-only"
      />
    </section>
  );
}
