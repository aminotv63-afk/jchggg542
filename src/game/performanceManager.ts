import * as THREE from 'three';

export type QualityTier = 'low' | 'medium' | 'high';

export interface PerformanceProfile {
  tier: QualityTier;
  maxDpr: number;
  mobileMaxDpr: number;
  shadowsEnabled: boolean;
  allowFillLight: boolean;
  allowPointLights: boolean;
  allowCharShadows: boolean;
  shadowMapSize: number;
  mobileShadowMapSize: number;
  shadowUpdateInterval: number;
  shadowMinIntervalMs: number;
  shadowIdleIntervalMs: number;
  shadowFrustumHalfExtent: number;
  shadowDistance: number;
  fogNear: number;
  fogFar: number;
  chunkLoadRadius: number;
  chunkUnloadRadius: number;
  maxLoadedChunks: number;
  lodMidDist: number;
  lodFarDist: number;
  npcFullAnimDist: number;
  npcMidAnimDist: number;
  npcCullDist: number;
  maxVisibleNpcs: number;
  weatherDensityRatio: number;
  detailCullDist: number;
  animalStrideBase: number;
}

const TIER_ORDER: QualityTier[] = ['low', 'medium', 'high'];

const TIER_PROFILES: Record<QualityTier, PerformanceProfile> = {
  low: {
    tier: 'low',
    maxDpr: 0.84,
    mobileMaxDpr: 0.68,
    shadowsEnabled: false,
    allowFillLight: false,
    allowPointLights: false,
    allowCharShadows: false,
    shadowMapSize: 512,
    mobileShadowMapSize: 512,
    shadowUpdateInterval: 4,
    shadowMinIntervalMs: 140,
    shadowIdleIntervalMs: 1200,
    shadowFrustumHalfExtent: 14,
    shadowDistance: 24,
    fogNear: 24,
    fogFar: 52,
    chunkLoadRadius: 42,
    chunkUnloadRadius: 56,
    maxLoadedChunks: 8,
    lodMidDist: 18,
    lodFarDist: 34,
    npcFullAnimDist: 10,
    npcMidAnimDist: 18,
    npcCullDist: 32,
    maxVisibleNpcs: 16,
    weatherDensityRatio: 0.25,
    detailCullDist: 30,
    animalStrideBase: 4,
  },
  medium: {
    tier: 'medium',
    maxDpr: 1.2,
    mobileMaxDpr: 0.98,
    shadowsEnabled: true,
    allowFillLight: true,
    allowPointLights: false,
    allowCharShadows: true,
    shadowMapSize: 1024,
    mobileShadowMapSize: 640,
    shadowUpdateInterval: 2,
    shadowMinIntervalMs: 65,
    shadowIdleIntervalMs: 700,
    shadowFrustumHalfExtent: 18,
    shadowDistance: 36,
    fogNear: 38,
    fogFar: 82,
    chunkLoadRadius: 64,
    chunkUnloadRadius: 82,
    maxLoadedChunks: 16,
    lodMidDist: 28,
    lodFarDist: 52,
    npcFullAnimDist: 15,
    npcMidAnimDist: 28,
    npcCullDist: 56,
    maxVisibleNpcs: 28,
    weatherDensityRatio: 0.65,
    detailCullDist: 56,
    animalStrideBase: 2,
  },
  high: {
    tier: 'high',
    maxDpr: 1.75,
    mobileMaxDpr: 1.42,
    shadowsEnabled: true,
    allowFillLight: true,
    allowPointLights: true,
    allowCharShadows: true,
    shadowMapSize: 1536,
    mobileShadowMapSize: 1024,
    shadowUpdateInterval: 1,
    shadowMinIntervalMs: 32,
    shadowIdleIntervalMs: 420,
    shadowFrustumHalfExtent: 26,
    shadowDistance: 58,
    fogNear: 56,
    fogFar: 132,
    chunkLoadRadius: 104,
    chunkUnloadRadius: 132,
    maxLoadedChunks: 32,
    lodMidDist: 44,
    lodFarDist: 82,
    npcFullAnimDist: 24,
    npcMidAnimDist: 46,
    npcCullDist: 105,
    maxVisibleNpcs: 999,
    weatherDensityRatio: 1.0,
    detailCullDist: 104,
    animalStrideBase: 1,
  },
};

export interface HardwareCapability {
  rendererString: string;
  isSoftwareGl: boolean;
  isMobile: boolean;
  isLowEndMobileGpu: boolean;
  cores: number;
  deviceMemoryGb: number;
  recommendedTier: QualityTier;
}

export function detectHardwareCapability(renderer: THREE.WebGLRenderer): HardwareCapability {
  let rendererString = '';
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      rendererString = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
    }
    if (!rendererString) {
      rendererString = String(gl.getParameter(gl.RENDERER) || '');
    }
  } catch {
    rendererString = '';
  }

  const lower = rendererString.toLowerCase();
  const isSoftwareGl =
    lower.includes('swiftshader') ||
    lower.includes('llvmpipe') ||
    lower.includes('software') ||
    lower.includes('microsoft basic');

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const hasTouch =
    typeof window !== 'undefined' &&
    ('ontouchstart' in window || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0));
  const isMobile =
    /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
    (hasTouch && (typeof window !== 'undefined' ? window.innerWidth <= 1024 : false));

  const isLowEndMobileGpu =
    /adreno\s*\(?(?:tm)?\)?\s*(3\d\d|4\d\d|5\d\d|61\d|62\d)|mali-g(31|51|52|57|61|71|72)|mali-t|powervr|immortalis.*mc1|tegra|videocore/i.test(
      lower
    );

  const cores =
    typeof navigator !== 'undefined' && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 4;
  const deviceMemoryGb =
    typeof navigator !== 'undefined' && (navigator as { deviceMemory?: number }).deviceMemory
      ? Number((navigator as { deviceMemory?: number }).deviceMemory)
      : isMobile
        ? 4
        : 8;

  // Balanced Medium default; ultra-weak hardware starts at Low, strong desktop/flagship at High
  let recommendedTier: QualityTier = 'medium';
  if (isSoftwareGl || (isMobile && (deviceMemoryGb <= 3 || cores <= 4) && isLowEndMobileGpu)) {
    recommendedTier = 'low';
  } else if (!isMobile && !isLowEndMobileGpu && cores >= 8 && deviceMemoryGb >= 8) {
    recommendedTier = 'high';
  }

  return {
    rendererString,
    isSoftwareGl,
    isMobile,
    isLowEndMobileGpu,
    cores,
    deviceMemoryGb,
    recommendedTier,
  };
}

export class PerformanceManager {
  public readonly capability: HardwareCapability;
  private selectedTier: QualityTier;
  private activeTier: QualityTier;
  private manualOverride: boolean = false;

  // Gradual adaptive relief (only active when manualOverride is false)
  public adaptiveDprScale: number = 1.0;
  public adaptiveStreamingScale: number = 1.0;
  public adaptiveNpcBias: number = 1.0;
  public emergencyShadowRelief: boolean = false;

  private emaFrameMs = 16.6;
  private warmupRemainingMs = 900;
  private evalAccumulatorMs = 0;
  private stableFastAccumMs = 0;
  private tierChangeCooldownMs = 0;
  private version = 1;

  constructor(renderer: THREE.WebGLRenderer, initialPreset?: QualityTier) {
    this.capability = detectHardwareCapability(renderer);
    this.selectedTier = initialPreset ?? 'medium';
    this.manualOverride = initialPreset !== undefined;
    this.activeTier = initialPreset ?? (this.capability.isSoftwareGl ? 'low' : 'medium');
  }

  public get profile(): PerformanceProfile {
    return TIER_PROFILES[this.activeTier];
  }

  public get profileVersion(): number {
    return this.version;
  }

  public get currentTier(): QualityTier {
    return this.activeTier;
  }

  public get preferredTier(): QualityTier {
    return this.selectedTier;
  }

  public get averageFrameMs(): number {
    return this.emaFrameMs;
  }

  public setPreset(tier: QualityTier, isManual = true): boolean {
    const prevActive = this.activeTier;
    const prevSelected = this.selectedTier;
    this.selectedTier = tier;
    this.manualOverride = isManual;
    this.activeTier = tier;
    this.adaptiveDprScale = 1.0;
    this.adaptiveStreamingScale = 1.0;
    this.adaptiveNpcBias = 1.0;
    this.emergencyShadowRelief = false;
    this.stableFastAccumMs = 0;
    this.evalAccumulatorMs = 0;
    this.tierChangeCooldownMs = 0;
    if (prevActive !== this.activeTier || prevSelected !== this.selectedTier) {
      this.version++;
      return true;
    }
    return false;
  }

  public setManualLowQuality(enabled: boolean): boolean {
    return this.setPreset(enabled ? 'low' : 'medium', true);
  }

  /**
   * Monitors frame wall time and relieves GPU/CPU pressure when auto-managed.
   * When manualOverride is true (user explicitly chose Low/Medium/High in Settings),
   * never silently switches tier or strips shadows away from the selected preset.
   */
  public recordFrameMs(rawFrameMs: number): boolean {
    const clampedMs = Math.min(250, Math.max(4, rawFrameMs));
    this.emaFrameMs = this.emaFrameMs * 0.92 + clampedMs * 0.08;

    if (this.manualOverride) {
      return false;
    }

    if (this.warmupRemainingMs > 0) {
      this.warmupRemainingMs -= clampedMs;
      return false;
    }

    if (this.tierChangeCooldownMs > 0) {
      this.tierChangeCooldownMs -= clampedMs;
    }

    this.evalAccumulatorMs += clampedMs;
    if (this.emaFrameMs < 21.0) {
      this.stableFastAccumMs += clampedMs;
    } else {
      this.stableFastAccumMs = Math.max(0, this.stableFastAccumMs - clampedMs * 0.45);
    }

    if (this.evalAccumulatorMs < 1000 || this.tierChangeCooldownMs > 0) {
      return false;
    }
    this.evalAccumulatorMs = 0;

    let changed = false;

    if (this.emaFrameMs > 35.5) {
      if (this.adaptiveStreamingScale > 0.82) {
        this.adaptiveStreamingScale = Math.max(0.82, this.adaptiveStreamingScale - 0.1);
        this.adaptiveNpcBias = Math.min(1.45, this.adaptiveNpcBias + 0.22);
        this.tierChangeCooldownMs = 1200;
        changed = true;
      } else if (this.adaptiveDprScale > 0.78) {
        this.adaptiveDprScale = Math.max(0.78, this.adaptiveDprScale - 0.11);
        this.tierChangeCooldownMs = 1400;
        changed = true;
      } else {
        const idx = TIER_ORDER.indexOf(this.activeTier);
        if (idx > 0) {
          this.activeTier = TIER_ORDER[idx - 1];
          this.tierChangeCooldownMs = 2200;
          this.stableFastAccumMs = 0;
          this.version++;
          changed = true;
        } else if (!this.emergencyShadowRelief && this.emaFrameMs > 41) {
          this.emergencyShadowRelief = true;
          this.tierChangeCooldownMs = 3000;
          this.version++;
          changed = true;
        }
      }
      return changed;
    }

    if (this.emaFrameMs < 24 && this.stableFastAccumMs >= 4000) {
      if (this.emergencyShadowRelief) {
        this.emergencyShadowRelief = false;
        this.tierChangeCooldownMs = 4500;
        this.stableFastAccumMs = 0;
        this.version++;
        return true;
      }
      if (this.adaptiveDprScale < 1.0) {
        this.adaptiveDprScale = Math.min(1.0, this.adaptiveDprScale + 0.11);
        this.tierChangeCooldownMs = 2500;
        this.stableFastAccumMs = 0;
        return true;
      }
      if (this.adaptiveStreamingScale < 1.0) {
        this.adaptiveStreamingScale = Math.min(1.0, this.adaptiveStreamingScale + 0.1);
        this.adaptiveNpcBias = Math.max(1.0, this.adaptiveNpcBias - 0.22);
        this.tierChangeCooldownMs = 2500;
        this.stableFastAccumMs = 0;
        return true;
      }
      const idx = TIER_ORDER.indexOf(this.activeTier);
      const ceilingIdx = TIER_ORDER.indexOf(this.selectedTier);
      if (idx < ceilingIdx) {
        this.activeTier = TIER_ORDER[idx + 1];
        this.tierChangeCooldownMs = 5000;
        this.stableFastAccumMs = 0;
        this.version++;
        return true;
      }
    }

    return false;
  }

  /**
   * Distance-, LOD-, and frustum-aware NPC animation update stride.
   * Priority NPCs (interacting, executing, nearby) always update at stride 1.
   */
  public computeNpcStride(distSq: number, inFrustum: boolean, isPriority: boolean): number {
    if (isPriority) return 1;
    const p = this.profile;
    const invBias = 1 / this.adaptiveNpcBias;
    const fullDist = p.npcFullAnimDist * invBias;
    const midDist = p.npcMidAnimDist * invBias;
    const cullDist = p.npcCullDist * invBias;
    const fullSq = fullDist * fullDist;
    const midSq = midDist * midDist;
    const cullSq = cullDist * cullDist;

    if (!inFrustum) {
      if (distSq > cullSq) return 10;
      if (distSq > midSq) return 8;
      return this.activeTier === 'low' ? 6 : 5;
    }

    if (distSq <= fullSq) return 1;
    if (distSq <= midSq) return this.activeTier === 'low' ? 3 : 2;
    if (distSq <= cullSq) return this.activeTier === 'low' ? 6 : 4;
    return 8;
  }
}
