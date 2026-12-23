// GPU capability detection: which rendering backends this browser offers, what the GPU is, and a
// rough performance tier used to pick the first graphics preset. Everything here is probed once
// and cached; nothing is sent anywhere.

export type BackendPref = 'auto' | 'webgpu' | 'webgl';
export type Backend = 'webgpu' | 'webgl2';
/** software: no GPU (SwiftShader, llvmpipe); low: phones, old iGPUs; mid: modern iGPUs; high: Apple Pro/Max, dedicated GPUs. */
export type GpuTier = 'software' | 'low' | 'mid' | 'high';

export interface GpuCaps {
  webgpu: boolean;
  webgl2: boolean;
  /** Adapter or WebGL renderer string, as reported by the browser (may be masked). */
  name: string;
  vendor: string;
  software: boolean;
  mobile: boolean;
  tier: GpuTier;
  /** WebGPU only: GPU timer queries are available, so the overlay can show measured GPU time. */
  timestampQuery: boolean;
  /** WebGPU adapter limits that matter for compute (0 when WebGPU is absent). */
  maxStorageBuffers: number;
  maxComputeInvocations: number;
}

let cached: Promise<GpuCaps> | null = null;
let known: GpuCaps | null = null;

/** The last probe's result (null until probeGpu() has resolved). */
export function gpuCaps() { return known; }

export function probeGpu(): Promise<GpuCaps> {
  cached ??= (async () => {
    const mobile = typeof navigator !== 'undefined' && (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && innerWidth < 1100));
    let webgl2 = false, glName = '', glVendor = '';
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (gl) {
        webgl2 = true;
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        glName = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
        glVendor = info ? String(gl.getParameter(info.UNMASKED_VENDOR_WEBGL)) : String(gl.getParameter(gl.VENDOR));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    } catch { /* no WebGL */ }
    let webgpu = false, ts = false, maxSB = 0, maxInv = 0, gpuName = '', gpuVendor = '', gpuArch = '';
    try {
      const nav = navigator as Navigator & { gpu?: { requestAdapter(o?: object): Promise<GPUAdapterLike | null> } };
      const adapter = await nav.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      if (adapter && !adapter.isFallbackAdapter && !adapter.info?.isFallbackAdapter) {
        webgpu = true;
        ts = adapter.features.has('timestamp-query');
        maxSB = adapter.limits.maxStorageBuffersPerShaderStage ?? 0;
        maxInv = adapter.limits.maxComputeInvocationsPerWorkgroup ?? 0;
        gpuVendor = adapter.info?.vendor ?? '';
        gpuArch = adapter.info?.architecture ?? '';
        gpuName = adapter.info?.description || [gpuVendor, gpuArch].filter(Boolean).join(' ');
      }
    } catch { /* no WebGPU */ }
    const name = glName || gpuName || 'unknown';
    const software = /swiftshader|llvmpipe|software|basic render|microsoft basic/i.test(glName);
    const caps: GpuCaps = { webgpu, webgl2, name, vendor: gpuVendor || glVendor, software, mobile, tier: 'mid', timestampQuery: ts, maxStorageBuffers: maxSB, maxComputeInvocations: maxInv };
    caps.tier = classify(caps, `${glName} ${gpuName} ${gpuArch}`);
    known = caps;
    return caps;
  })();
  return cached;
}

interface GPUAdapterLike {
  isFallbackAdapter?: boolean;
  info?: { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean };
  features: { has(f: string): boolean };
  limits: { maxStorageBuffersPerShaderStage?: number; maxComputeInvocationsPerWorkgroup?: number };
}

/** A coarse guess from the GPU's name. It only picks the first preset; adaptive quality does the rest. */
export function classify(c: Pick<GpuCaps, 'software' | 'mobile'>, name: string): GpuTier {
  if (c.software) return 'software';
  if (c.mobile) return 'low';
  const n = name.toLowerCase();
  // Dedicated GPUs and Apple's larger chips.
  if (/geforce|rtx|gtx|quadro|radeon (rx|pro)|rx \d{4}|arc a\d|apple m\d (pro|max|ultra)|m\d (pro|max|ultra)/.test(n)) return 'high';
  // Integrated GPUs that cope with Medium/High at 1080p.
  if (/apple|iris xe|radeon(tm)? graphics|radeon 7\d0m|metal-3|intel arc/.test(n)) return 'mid';
  if (/intel|uhd|hd graphics|mali|adreno|powervr/.test(n)) return 'low';
  return 'mid';
}

/** The backend to ask for, given the player's choice and what the browser offers. */
export function pickBackend(pref: BackendPref, caps: GpuCaps | null): Backend {
  if (pref === 'webgl') return 'webgl2';
  if (!caps) return pref === 'webgpu' ? 'webgpu' : 'webgl2';
  if (!caps.webgpu) return 'webgl2';
  // Auto: WebGPU wherever a real adapter exists. Software adapters are skipped above.
  return 'webgpu';
}
