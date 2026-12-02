export type PayloadEncoding = 'raw' | 'urlencoded' | 'base64';

export type PayloadRejectReason =
  | 'empty'
  | 'url'
  | 'unsupported_scheme'
  | 'invalid_base64'
  | 'empty_html'
  | 'too_large';

export interface PayloadSuccess {
  ok: true;
  html: string;
  encoding: PayloadEncoding;
  byteLength: number;
  title: string;
  hasExplicitTitle: boolean;
  prefix: string;
}

export interface PayloadError {
  ok: false;
  reason: PayloadRejectReason;
  message: string;
  preview: string;
}

export type PayloadParseResult = PayloadSuccess | PayloadError;

const MAX_PAYLOAD_BYTES = 512 * 1024;
const DATA_HTML_PATTERN = /^(data:text\/html(?:;charset=[^;,]+)?(?:;base64)?),([\s\S]*)$/i;
const URL_PATTERN = /^(https?:\/\/|www\.)/i;

function truncatePreview(value: string, maxLen = 48): string {
  const compact = value.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 1)}…`;
}

function extractExplicitTitle(html: string): string | null {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return null;
  const cleaned = match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length > 32 ? `${cleaned.slice(0, 31)}…` : cleaned;
}

function decodeBase64Utf8(input: string): string | null {
  const normalized = input.replace(/\s+/g, '');
  if (!normalized || normalized.length % 4 === 1) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    return null;
  }
  try {
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

export function parseHtmlDataUri(rawInput: string): PayloadParseResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      ok: false,
      reason: 'empty',
      message: 'EMPTY QR PAYLOAD',
      preview: '',
    };
  }

  const preview = truncatePreview(trimmed);
  const match = trimmed.match(DATA_HTML_PATTERN);

  if (!match) {
    if (URL_PATTERN.test(trimmed)) {
      return {
        ok: false,
        reason: 'url',
        message: 'BLOCKED URL — NEED data:text/html,',
        preview,
      };
    }
    return {
      ok: false,
      reason: 'unsupported_scheme',
      message: 'INVALID QR — NEED data:text/html,',
      preview,
    };
  }

  const prefix = `${match[1]},`;
  const body = match[2];
  const isBase64 = /;base64$/i.test(match[1]);

  if (body.length > MAX_PAYLOAD_BYTES * 2) {
    return {
      ok: false,
      reason: 'too_large',
      message: 'PAYLOAD EXCEEDS 512KB LIMIT',
      preview,
    };
  }

  let html: string;
  let encoding: PayloadEncoding;

  if (isBase64) {
    const decoded = decodeBase64Utf8(body);
    if (decoded === null) {
      return {
        ok: false,
        reason: 'invalid_base64',
        message: 'CORRUPT BASE64 CARTRIDGE DATA',
        preview,
      };
    }
    html = decoded;
    encoding = 'base64';
  } else {
    const hasPercentEncoding = /%[0-9A-Fa-f]{2}/.test(body);
    if (hasPercentEncoding) {
      try {
        const decoded = decodeURIComponent(body);
        html = decoded;
        encoding = decoded !== body ? 'urlencoded' : 'raw';
      } catch {
        if (/%3c/i.test(body) && !body.includes('<')) {
          html = body.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
            String.fromCharCode(parseInt(hex, 16)),
          );
          encoding = 'urlencoded';
        } else {
          html = body;
          encoding = 'raw';
        }
      }
    } else {
      html = body;
      encoding = 'raw';
    }
  }

  if (!html.trim()) {
    return {
      ok: false,
      reason: 'empty_html',
      message: 'EMPTY HTML CARTRIDGE',
      preview,
    };
  }

  const byteLength = new TextEncoder().encode(html).byteLength;
  if (byteLength > MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      reason: 'too_large',
      message: 'PAYLOAD EXCEEDS 512KB LIMIT',
      preview,
    };
  }

  const explicitTitle = extractExplicitTitle(html);

  return {
    ok: true,
    html,
    encoding,
    byteLength,
    title: explicitTitle ?? 'CART #1',
    hasExplicitTitle: explicitTitle !== null,
    prefix,
  };
}

export interface CameraErrorInfo {
  code: 'insecure_context' | 'unsupported' | 'permission_denied' | 'not_found' | 'in_use' | 'unknown';
  toastMessage: string;
  label: string;
}

export function classifyCameraError(
  err: unknown,
  isSecureContext: boolean,
  hasMediaDevices: boolean,
): CameraErrorInfo {
  if (!isSecureContext) {
    return {
      code: 'insecure_context',
      toastMessage: 'HTTPS REQUIRED FOR REAR CAMERA',
      label: 'HTTPS REQUIRED',
    };
  }

  if (!hasMediaDevices) {
    return {
      code: 'unsupported',
      toastMessage: 'CAMERA API UNAVAILABLE',
      label: 'NO CAMERA API',
    };
  }

  const errorName =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name?: unknown }).name)
      : '';

  if (errorName === 'NotAllowedError' || errorName === 'PermissionDeniedError') {
    return {
      code: 'permission_denied',
      toastMessage: 'CAMERA PERMISSION DENIED',
      label: 'PERMISSION DENIED',
    };
  }

  if (errorName === 'NotFoundError' || errorName === 'DevicesNotFoundError' || errorName === 'OverconstrainedError') {
    return {
      code: 'not_found',
      toastMessage: 'NO REAR CAMERA DETECTED',
      label: 'NO CAMERA FOUND',
    };
  }

  if (errorName === 'NotReadableError' || errorName === 'TrackStartError') {
    return {
      code: 'in_use',
      toastMessage: 'CAMERA IN USE BY ANOTHER APP',
      label: 'CAMERA BUSY',
    };
  }

  return {
    code: 'unknown',
    toastMessage: 'CAMERA FAILED TO START',
    label: 'CAMERA ERROR',
  };
}
