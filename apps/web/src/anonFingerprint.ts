/**
 * Lightweight, non-invasive browser device fingerprint hash (SHA-256 hex).
 * Used alongside the server-signed HttpOnly anonymous cookie, Cloudflare Turnstile,
 * and salted IP hash to help detect repeat submissions from the same device.
 */

let cachedFingerprint: Promise<string> | null = null;

function collectWebGLSignature(): string {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl || !('getParameter' in gl)) return '';
    const webgl = gl as WebGLRenderingContext;
    const ext = webgl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return String(webgl.getParameter(webgl.RENDERER) ?? '');
    const vendor = webgl.getParameter(ext.UNMASKED_VENDOR_WEBGL) ?? '';
    const renderer = webgl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '';
    return `${vendor}|${renderer}`;
  } catch {
    return '';
  }
}

function collectCanvasSignature(): string {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 180;
    canvas.height = 36;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.textBaseline = 'top';
    ctx.font = '14px sans-serif';
    ctx.fillStyle = '#e6a83a';
    ctx.fillRect(4, 4, 48, 20);
    ctx.fillStyle = '#120f0c';
    ctx.fillText('TANKScript-Arena-01', 8, 8);
    return canvas.toDataURL().slice(-96);
  } catch {
    return '';
  }
}

async function computeFingerprint(): Promise<string> {
  const parts = [
    navigator.language || '',
    (navigator.languages || []).slice(0, 4).join(','),
    Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    `${screen.width}x${screen.height}x${screen.colorDepth}@${window.devicePixelRatio || 1}`,
    String(navigator.hardwareConcurrency ?? ''),
    String((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? ''),
    navigator.platform || '',
    collectWebGLSignature(),
    collectCanvasSignature(),
  ];
  const raw = parts.join('||');
  try {
    if (crypto?.subtle?.digest) {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 32);
    }
  } catch {
    // Fallback to deterministic FNV-1a when SubtleCrypto is unavailable on insecure origins.
  }
  let h = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

export function getDeviceFingerprintHash(): Promise<string> {
  if (!cachedFingerprint) {
    cachedFingerprint = computeFingerprint();
  }
  return cachedFingerprint;
}
