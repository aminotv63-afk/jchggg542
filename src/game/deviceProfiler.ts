import type { QualityTier } from './performanceManager';
import type { TargetFpsCap } from './saveData';

export interface DeviceHardwareReport {
  platformType: 'apk' | 'mobile_browser' | 'desktop_browser';
  platformLabelAr: string;
  deviceModelAr: string;
  cpuCores: number;
  ramGb: number | null;
  gpuRenderer: string;
  gpuShortName: string;
  isSoftwareGl: boolean;
  isMobile: boolean;
  isApkOrWebView: boolean;
  maxTextureSize: number;
  webglVersion: 2 | 1 | 0;
  displayHzEstimate: number;
  cpuScore: number;
  gpuScore: number;
  overallScore: number;
  tierLabelAr: 'قوي' | 'متوسط' | 'اقتصادي';
  recommendedQuality: QualityTier;
  recommendedQualityLabelAr: 'عالية' | 'متوسطة' | 'منخفضة';
  recommendedFps: TargetFpsCap;
  reasonAr: string;
}

function cleanGpuName(raw: string): string {
  if (!raw) return 'معالج رسوميات قياسي';
  let cleaned = raw.trim();
  const angleMatch = cleaned.match(/^ANGLE\s*\((.+)\)$/i);
  if (angleMatch && angleMatch[1]) {
    const parts = angleMatch[1].split(',').map((s) => s.trim());
    // Pick the part mentioning GPU model (Adreno, Mali, Apple, RTX, GTX, Radeon, Iris, UHD, SwiftShader, etc.)
    const modelPart =
      parts.find((p) =>
        /Adreno|Mali|Immortalis|PowerVR|Apple|Xclipse|GeForce|RTX|GTX|Radeon|Intel|UHD|Iris|SwiftShader|llvmpipe/i.test(
          p
        )
      ) || parts[1] || parts[0];
    cleaned = modelPart
      .replace(/Direct3D11.*|vs_\d+_\d+.*|ps_\d+_\d+.*/gi, '')
      .replace(/\s*\(0x[0-9A-Fa-f]+\)/g, '')
      .trim();
  }
  return cleaned.length > 42 ? `${cleaned.slice(0, 39)}...` : cleaned;
}

function detectPlatformInfo(): {
  platformType: 'apk' | 'mobile_browser' | 'desktop_browser';
  platformLabelAr: string;
  deviceModelAr: string;
  isMobile: boolean;
  isApkOrWebView: boolean;
} {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const win = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
  };

  const capNative = Boolean(win.Capacitor?.isNativePlatform?.());
  const capPlatform = win.Capacitor?.getPlatform?.();
  const isCapacitorRuntime =
    capNative ||
    capPlatform === 'android' ||
    capPlatform === 'ios' ||
    window.location.protocol === 'capacitor:' ||
    window.location.protocol === 'file:';

  const isAndroidWebView = /Android/i.test(ua) && /;\s*wv\b|\bVersion\/\d+\.\d+/i.test(ua);
  const isApkOrWebView = isCapacitorRuntime || isAndroidWebView;

  const hasCoarsePointer =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const hasTouch =
    typeof window !== 'undefined' &&
    ('ontouchstart' in window || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0));
  const isMobile =
    isApkOrWebView ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
    (hasCoarsePointer && hasTouch && window.innerWidth <= 1024);

  const platformType: 'apk' | 'mobile_browser' | 'desktop_browser' = isApkOrWebView
    ? 'apk'
    : isMobile
      ? 'mobile_browser'
      : 'desktop_browser';

  const platformLabelAr =
    platformType === 'apk'
      ? 'تطبيق الهاتف (APK)'
      : platformType === 'mobile_browser'
        ? 'متصفح الهاتف'
        : 'متصفح الحاسوب';

  let deviceModelAr = isMobile ? 'هاتف ذكي' : 'حاسوب مكتبي';
  if (/iPhone/i.test(ua)) {
    deviceModelAr = 'iPhone';
  } else if (/iPad/i.test(ua)) {
    deviceModelAr = 'iPad';
  } else {
    const androidMatch = ua.match(/Android\s+([\d.]+)(?:;\s*([^;)]+))?/i);
    if (androidMatch) {
      const ver = androidMatch[1];
      const modelRaw = (androidMatch[2] || '').replace(/\s*Build\/.*/i, '').trim();
      if (modelRaw && modelRaw.toLowerCase() !== 'k' && modelRaw.length >= 2) {
        deviceModelAr = `${modelRaw} (Android ${ver})`;
      } else {
        deviceModelAr = `جهاز Android ${ver}`;
      }
    } else if (/Windows/i.test(ua)) {
      deviceModelAr = 'حاسوب Windows';
    } else if (/Macintosh|Mac OS/i.test(ua)) {
      deviceModelAr = 'حاسوب Mac';
    } else if (/Linux/i.test(ua)) {
      deviceModelAr = 'حاسوب Linux';
    }
  }

  return {
    platformType,
    platformLabelAr,
    deviceModelAr,
    isMobile,
    isApkOrWebView,
  };
}

function nextFrame(): Promise<number> {
  return new Promise((resolve) => {
    requestAnimationFrame((ts) => resolve(ts || performance.now()));
  });
}

function runCpuMicroBenchmark(): number {
  const start = performance.now();
  const iterations = 180000;
  let acc = 1.0001;
  for (let i = 1; i <= iterations; i++) {
    acc = (acc * 1.000003 + Math.sin(i * 0.013) * 0.25) % 97.3;
  }
  const elapsedMs = Math.max(0.4, performance.now() - start);
  // Prevent dead-code elimination
  if (acc < -99999) console.log(acc);
  // Desktop / flagship phones typically finish in ~2.5 - 9 ms; weak CPUs ~25 - 65 ms
  const score = Math.round(Math.max(12, Math.min(100, (14 / elapsedMs) * 72)));
  return score;
}

function runWebGlBenchmarkAndProbe(): {
  gpuRenderer: string;
  gpuShortName: string;
  isSoftwareGl: boolean;
  maxTextureSize: number;
  webglVersion: 2 | 1 | 0;
  gpuScore: number;
} {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;

    let gl: WebGL2RenderingContext | WebGLRenderingContext | null = canvas.getContext('webgl2', {
      antialias: false,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;
    let webglVersion: 2 | 1 | 0 = 2;

    if (!gl) {
      gl = canvas.getContext('webgl', {
        antialias: false,
        powerPreference: 'high-performance',
      }) as WebGLRenderingContext | null;
      webglVersion = gl ? 1 : 0;
    }

    if (!gl) {
      return {
        gpuRenderer: 'WebGL غير متاح',
        gpuShortName: 'WebGL غير مدعوم',
        isSoftwareGl: true,
        maxTextureSize: 1024,
        webglVersion: 0,
        gpuScore: 10,
      };
    }

    let gpuRenderer = '';
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      gpuRenderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
    }
    if (!gpuRenderer) {
      gpuRenderer = String(gl.getParameter(gl.RENDERER) || '');
    }

    const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048);
    const lower = gpuRenderer.toLowerCase();
    const isSoftwareGl =
      lower.includes('swiftshader') ||
      lower.includes('llvmpipe') ||
      lower.includes('softpipe') ||
      lower.includes('software') ||
      lower.includes('microsoft basic');

    // Quick offscreen shader + triangle draw stress test
    let gpuScore = isSoftwareGl ? 15 : 55;
    try {
      const vsSrc = `
        attribute vec2 aPos;
        varying vec2 vUv;
        void main() {
          vUv = aPos * 0.5 + 0.5;
          gl_Position = vec4(aPos, 0.0, 1.0);
        }
      `;
      const fsSrc = `
        precision mediump float;
        varying vec2 vUv;
        uniform float uSeed;
        void main() {
          vec3 col = vec3(vUv.x, vUv.y, 0.5);
          for (int i = 0; i < 6; i++) {
            float f = float(i) * 0.35 + uSeed;
            col = abs(sin(col * 3.14159 + f)) * 0.85 + 0.1;
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `;

      const compile = (type: number, src: string) => {
        const sh = gl!.createShader(type);
        if (!sh) return null;
        gl!.shaderSource(sh, src);
        gl!.compileShader(sh);
        return sh;
      };

      const vs = compile(gl.VERTEX_SHADER, vsSrc);
      const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
      const prog = gl.createProgram();
      if (vs && fs && prog) {
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        gl.useProgram(prog);

        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(
          gl.ARRAY_BUFFER,
          new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
          gl.STATIC_DRAW
        );
        const loc = gl.getAttribLocation(prog, 'aPos');
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

        const seedLoc = gl.getUniformLocation(prog, 'uSeed');
        const t0 = performance.now();
        for (let pass = 0; pass < 36; pass++) {
          if (seedLoc) gl.uniform1f(seedLoc, pass * 0.17);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
        }
        gl.finish();
        const px = new Uint8Array(4);
        gl.readPixels(128, 128, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const gpuMs = Math.max(0.8, performance.now() - t0);

        if (isSoftwareGl) {
          gpuScore = 14;
        } else {
          // Fast hardware GPUs finish in 2-12ms; slower mobile tiles take 25-80ms+
          gpuScore = Math.round(Math.max(20, Math.min(100, (18 / gpuMs) * 68)));
        }

        gl.deleteBuffer(buf);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        gl.deleteProgram(prog);
      }
    } catch {
      // keep fallback score
    }

    // Apply GPU model family calibration alongside live benchmark
    if (!isSoftwareGl) {
      if (
        /Adreno.*(7[3-9]\d|8\d\d|6[6-9]\d)|Immortalis|Mali-G7(8|10|15|20)|Xclipse 9|Apple (M|A1[4-9])|RTX|GTX|Radeon RX/i.test(
          gpuRenderer
        )
      ) {
        gpuScore = Math.max(gpuScore, 78);
      } else if (
        /Adreno.*(5\d\d|61[0-5])|Mali-(G51|G52|T\d+|4\d\d|400|450)|PowerVR.*(GE81|GE8300|SGX)/i.test(
          gpuRenderer
        )
      ) {
        gpuScore = Math.min(gpuScore, 42);
      }
    }

    gl.getExtension('WEBGL_lose_context')?.loseContext();

    return {
      gpuRenderer: gpuRenderer || 'WebGL GPU',
      gpuShortName: cleanGpuName(gpuRenderer),
      isSoftwareGl,
      maxTextureSize,
      webglVersion,
      gpuScore,
    };
  } catch {
    return {
      gpuRenderer: 'WebGL GPU',
      gpuShortName: 'معالج رسوميات قياسي',
      isSoftwareGl: false,
      maxTextureSize: 2048,
      webglVersion: 1,
      gpuScore: 45,
    };
  }
}

export async function scanAndBenchmarkDevice(opts?: {
  signal?: AbortSignal;
  onProgress?: (progress: number, label: string) => void;
}): Promise<DeviceHardwareReport> {
  const report = (pct: number, label: string) => {
    if (!opts?.signal?.aborted) {
      opts?.onProgress?.(pct, label);
    }
  };

  const platform = detectPlatformInfo();
  const cpuCores =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4;
  const rawMem =
    typeof navigator !== 'undefined'
      ? (navigator as unknown as { deviceMemory?: number }).deviceMemory
      : undefined;
  const ramGb = typeof rawMem === 'number' && Number.isFinite(rawMem) ? rawMem : null;

  report(3, `فحص النظام (${platform.platformLabelAr}) والمعالج...`);
  await nextFrame();

  // Quick 5-frame refresh rate sample (~50-85ms) + CPU micro-benchmark
  const frameDeltas: number[] = [];
  let prevTs = await nextFrame();
  const cpuScoreRaw = runCpuMicroBenchmark();
  const coreBonus = cpuCores >= 8 ? 10 : cpuCores >= 6 ? 5 : cpuCores <= 2 ? -15 : 0;
  const cpuScore = Math.max(10, Math.min(100, cpuScoreRaw + coreBonus));

  report(6, `اختبار سرعة المعالج (${cpuCores} أنوية) وشاشة العرض...`);
  for (let i = 0; i < 4; i++) {
    if (opts?.signal?.aborted) break;
    const ts = await nextFrame();
    const dt = ts - prevTs;
    prevTs = ts;
    if (dt >= 4 && dt <= 60) {
      frameDeltas.push(dt);
    }
  }

  let displayHzEstimate = 60;
  if (frameDeltas.length > 0) {
    frameDeltas.sort((a, b) => a - b);
    const medianMs = frameDeltas[Math.floor(frameDeltas.length / 2)];
    const rawHz = 1000 / Math.max(4, medianMs);
    if (rawHz >= 105) displayHzEstimate = 120;
    else if (rawHz >= 80) displayHzEstimate = 90;
    else if (rawHz <= 40) displayHzEstimate = 30;
    else displayHzEstimate = 60;
  }

  report(9, 'فحص كرت الشاشة (GPU) وتحديد أنسب جودة وفريمات...');
  await nextFrame();
  const gpuProbe = runWebGlBenchmarkAndProbe();

  // Compute composite score weighted toward GPU (62%) + CPU (28%) + RAM (10%)
  const ramScore =
    ramGb === null ? (platform.isMobile ? 55 : 75) : ramGb >= 8 ? 90 : ramGb >= 6 ? 72 : ramGb >= 4 ? 54 : 30;

  const overallScore = gpuProbe.isSoftwareGl
    ? 15
    : Math.round(gpuProbe.gpuScore * 0.62 + cpuScore * 0.28 + ramScore * 0.1);

  let recommendedQuality: QualityTier = 'medium';
  let recommendedFps: TargetFpsCap = 60;
  let tierLabelAr: 'قوي' | 'متوسط' | 'اقتصادي' = 'متوسط';

  if (
    gpuProbe.isSoftwareGl ||
    overallScore < 42 ||
    (ramGb !== null && ramGb <= 3) ||
    gpuProbe.maxTextureSize < 2048
  ) {
    recommendedQuality = 'low';
    recommendedFps = 30;
    tierLabelAr = 'اقتصادي';
  } else if (overallScore >= 74 && (!platform.isMobile || (ramGb === null || ramGb >= 6))) {
    recommendedQuality = 'high';
    recommendedFps =
      displayHzEstimate >= 90 && overallScore >= 82 && !platform.isMobile
        ? 120
        : displayHzEstimate >= 100 && overallScore >= 86
          ? 120
          : 60;
    tierLabelAr = 'قوي';
  } else if (overallScore >= 52) {
    recommendedQuality = 'medium';
    recommendedFps = 60;
    tierLabelAr = 'متوسط';
  } else {
    recommendedQuality = 'medium';
    recommendedFps = 30;
    tierLabelAr = 'متوسط';
  }

  const recommendedQualityLabelAr: 'عالية' | 'متوسطة' | 'منخفضة' =
    recommendedQuality === 'high' ? 'عالية' : recommendedQuality === 'medium' ? 'متوسطة' : 'منخفضة';

  const ramPart = ramGb ? ` • ذاكرة ${ramGb}GB` : '';
  const reasonAr = gpuProbe.isSoftwareGl
    ? 'تم رصد معالج رسومي برمجي — تم ضبط الجودة المنخفضة و30 FPS لضمان الاستقرار'
    : `${cpuCores} أنوية${ramPart} • ${gpuProbe.gpuShortName} ← الأنسب جودة ${recommendedQualityLabelAr} بمعدل ${recommendedFps} FPS`;

  report(12, `اكتمل الفحص: جهاز ${tierLabelAr} — جودة ${recommendedQualityLabelAr} (${recommendedFps} FPS)`);

  return {
    platformType: platform.platformType,
    platformLabelAr: platform.platformLabelAr,
    deviceModelAr: platform.deviceModelAr,
    cpuCores,
    ramGb,
    gpuRenderer: gpuProbe.gpuRenderer,
    gpuShortName: gpuProbe.gpuShortName,
    isSoftwareGl: gpuProbe.isSoftwareGl,
    isMobile: platform.isMobile,
    isApkOrWebView: platform.isApkOrWebView,
    maxTextureSize: gpuProbe.maxTextureSize,
    webglVersion: gpuProbe.webglVersion,
    displayHzEstimate,
    cpuScore,
    gpuScore: gpuProbe.gpuScore,
    overallScore,
    tierLabelAr,
    recommendedQuality,
    recommendedQualityLabelAr,
    recommendedFps,
    reasonAr,
  };
}
