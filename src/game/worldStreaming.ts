import * as THREE from 'three';
import type { ResourceMemoryManager } from './memoryManager';
import type { PerformanceProfile } from './performanceManager';

export const STREAM_CHUNK_SIZE = 30;

export type ChunkLodLevel = 0 | 1 | 2;

export interface StreamUnitHandle {
  setLod?: (lod: ChunkLodLevel, distSq: number, shadowActiveRadiusSq: number) => void;
  dispose: (mem: ResourceMemoryManager) => void;
}

export interface StreamUnit {
  id: string;
  mount: (chunkGroup: THREE.Group, mem: ResourceMemoryManager) => StreamUnitHandle;
}

export interface StreamingChunk {
  key: string;
  cx: number;
  cz: number;
  centerX: number;
  centerZ: number;
  state: 'unloaded' | 'loaded';
  lod: ChunkLodLevel;
  group: THREE.Group | null;
  units: StreamUnit[];
  handles: StreamUnitHandle[];
  lastAccessedAt: number;
  hasLoadedOnce: boolean;
}

export interface WorldStreamingStats {
  totalChunks: number;
  loadedChunks: number;
  unloadedChunks: number;
  pendingQueue: number;
  totalLoads: number;
  totalUnloads: number;
  totalReloads: number;
  lod0Count: number;
  lod1Count: number;
  lod2Count: number;
}

export function getChunkKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

export function worldToChunkCoord(val: number): number {
  return Math.floor(val / STREAM_CHUNK_SIZE);
}

/**
 * Chunk-based Dynamic Open-World Streaming & LOD Manager.
 * - Divides the kingdom into 30m x 30m spatial chunks.
 * - Preloads upcoming chunks ahead of player velocity & camera heading.
 * - Budgets per-frame chunk construction (time-sliced) to avoid frame hitches.
 * - Unloads distant chunks & releases GPU memory via ref-counted ResourceMemoryManager
 *   while preserving 100% of CPU colliders, missions, NPCs & save state.
 */
export class WorldChunkManager {
  public readonly rootGroup: THREE.Group;
  private readonly mem: ResourceMemoryManager;
  private chunks = new Map<string, StreamingChunk>();
  private chunkList: StreamingChunk[] = [];
  private loadQueue: { chunk: StreamingChunk; score: number }[] = [];

  private totalLoads = 0;
  private totalUnloads = 0;
  private totalReloads = 0;

  constructor(mem: ResourceMemoryManager, name = 'StreamedWorldChunks') {
    this.mem = mem;
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = name;
  }

  public registerUnitAt(worldX: number, worldZ: number, unit: StreamUnit): void {
    const cx = worldToChunkCoord(worldX);
    const cz = worldToChunkCoord(worldZ);
    const key = getChunkKey(cx, cz);

    let chunk = this.chunks.get(key);
    if (!chunk) {
      chunk = {
        key,
        cx,
        cz,
        centerX: (cx + 0.5) * STREAM_CHUNK_SIZE,
        centerZ: (cz + 0.5) * STREAM_CHUNK_SIZE,
        state: 'unloaded',
        lod: 0,
        group: null,
        units: [],
        handles: [],
        lastAccessedAt: 0,
        hasLoadedOnce: false,
      };
      this.chunks.set(key, chunk);
      this.chunkList.push(chunk);
    }

    // Prevent registering the exact same unit id twice
    for (let i = 0; i < chunk.units.length; i++) {
      if (chunk.units[i].id === unit.id) return;
    }
    chunk.units.push(unit);
  }

  private mountChunk(chunk: StreamingChunk, nowMs: number): void {
    if (chunk.state === 'loaded') {
      chunk.lastAccessedAt = nowMs;
      return;
    }

    const group = new THREE.Group();
    group.name = `chunk_${chunk.key}`;
    group.matrixAutoUpdate = false;
    group.updateMatrix();

    const handles: StreamUnitHandle[] = [];
    for (let i = 0; i < chunk.units.length; i++) {
      const h = chunk.units[i].mount(group, this.mem);
      handles.push(h);
    }

    chunk.group = group;
    chunk.handles = handles;
    chunk.state = 'loaded';
    chunk.lod = 0;
    chunk.lastAccessedAt = nowMs;

    this.rootGroup.add(group);
    this.totalLoads++;
    if (chunk.hasLoadedOnce) {
      this.totalReloads++;
    }
    chunk.hasLoadedOnce = true;
  }

  private unloadChunk(chunk: StreamingChunk): void {
    if (chunk.state !== 'loaded') return;

    for (let i = 0; i < chunk.handles.length; i++) {
      chunk.handles[i].dispose(this.mem);
    }
    chunk.handles.length = 0;

    if (chunk.group) {
      this.rootGroup.remove(chunk.group);
      chunk.group = null;
    }

    chunk.state = 'unloaded';
    this.totalUnloads++;
  }

  /**
   * Synchronously ensures chunks within `radius` of (anchorX, anchorZ) are loaded
   * (used only at spawn / teleport).
   */
  public preloadAround(
    anchorX: number,
    anchorZ: number,
    radius: number,
    profile: PerformanceProfile
  ): void {
    const nowMs = performance.now();
    const rSq = radius * radius;
    const candidates: { chunk: StreamingChunk; distSq: number }[] = [];

    for (let i = 0; i < this.chunkList.length; i++) {
      const c = this.chunkList[i];
      const dx = c.centerX - anchorX;
      const dz = c.centerZ - anchorZ;
      const dSq = dx * dx + dz * dz;
      if (dSq <= rSq) {
        candidates.push({ chunk: c, distSq: dSq });
      }
    }

    candidates.sort((a, b) => a.distSq - b.distSq);
    const cap = Math.min(candidates.length, profile.maxLoadedChunks);
    for (let i = 0; i < cap; i++) {
      this.mountChunk(candidates[i].chunk, nowMs);
    }

    this.updateLoadedLods(anchorX, anchorZ, profile);
  }

  /**
   * Per-frame predictive streaming update with strict CPU build time budget (default ~3.2ms)
   * so chunk loads ahead of movement and unloads far behind with zero frame freezes.
   */
  public update(
    playerX: number,
    playerZ: number,
    velX: number,
    velZ: number,
    camDirX: number,
    camDirZ: number,
    profile: PerformanceProfile,
    streamingScale: number = 1.0,
    buildBudgetMs: number = 3.2
  ): void {
    const nowMs = performance.now();
    const effectiveLoadR = Math.max(40, profile.chunkLoadRadius * streamingScale);
    const effectiveUnloadR = Math.max(effectiveLoadR + 14, profile.chunkUnloadRadius * streamingScale);
    const loadRSq = effectiveLoadR * effectiveLoadR;
    const unloadRSq = effectiveUnloadR * effectiveUnloadR;

    // Predictive lookahead point along velocity & camera gaze so chunks load BEFORE player arrives
    const lookOffsetX = Math.max(-28, Math.min(28, velX * 2.1 + camDirX * 12));
    const lookOffsetZ = Math.max(-28, Math.min(28, velZ * 2.1 + camDirZ * 12));
    const lookX = playerX + lookOffsetX;
    const lookZ = playerZ + lookOffsetZ;

    this.loadQueue.length = 0;
    let loadedCount = 0;

    for (let i = 0; i < this.chunkList.length; i++) {
      const c = this.chunkList[i];
      const dxP = c.centerX - playerX;
      const dzP = c.centerZ - playerZ;
      const distPlayerSq = dxP * dxP + dzP * dzP;

      const dxL = c.centerX - lookX;
      const dzL = c.centerZ - lookZ;
      const distLookSq = dxL * dxL + dzL * dzL;

      const minDistSq = distLookSq * 0.9 < distPlayerSq ? distLookSq * 0.9 : distPlayerSq;

      if (c.state === 'loaded') {
        if (distPlayerSq > unloadRSq) {
          this.unloadChunk(c);
        } else {
          if (distPlayerSq <= loadRSq) {
            c.lastAccessedAt = nowMs;
          }
          loadedCount++;
        }
      } else if (minDistSq <= loadRSq) {
        this.loadQueue.push({ chunk: c, score: minDistSq });
      }
    }

    // Enforce strict maxLoadedChunks cap via distance-weighted LRU eviction
    if (loadedCount > profile.maxLoadedChunks) {
      const loadedArr: { chunk: StreamingChunk; distSq: number }[] = [];
      for (let i = 0; i < this.chunkList.length; i++) {
        const c = this.chunkList[i];
        if (c.state === 'loaded') {
          const dx = c.centerX - playerX;
          const dz = c.centerZ - playerZ;
          loadedArr.push({ chunk: c, distSq: dx * dx + dz * dz });
        }
      }
      loadedArr.sort((a, b) => b.distSq - a.distSq);
      let toDrop = loadedCount - profile.maxLoadedChunks;
      for (let i = 0; i < loadedArr.length && toDrop > 0; i++) {
        // Never evict chunks immediately adjacent to the player
        if (loadedArr[i].distSq > 32 * 32) {
          this.unloadChunk(loadedArr[i].chunk);
          toDrop--;
          loadedCount--;
        }
      }
    }

    // Build queued chunks within strict millisecond budget (up to 2 chunks/frame)
    if (this.loadQueue.length > 0 && loadedCount < profile.maxLoadedChunks) {
      this.loadQueue.sort((a, b) => a.score - b.score);
      const tStart = performance.now();
      let built = 0;
      for (let i = 0; i < this.loadQueue.length; i++) {
        if (loadedCount >= profile.maxLoadedChunks) break;
        const item = this.loadQueue[i];
        // Make space by evicting an outer chunk if a closer chunk needs loading
        this.mountChunk(item.chunk, nowMs);
        loadedCount++;
        built++;
        if (built >= 2 || performance.now() - tStart >= buildBudgetMs) {
          break;
        }
      }
    }

    this.updateLoadedLods(playerX, playerZ, profile);
  }

  private updateLoadedLods(
    playerX: number,
    playerZ: number,
    profile: PerformanceProfile
  ): void {
    const midSq = profile.lodMidDist * profile.lodMidDist;
    const farSq = profile.lodFarDist * profile.lodFarDist;
    const shadowActiveSq = profile.shadowsEnabled
      ? (profile.shadowFrustumHalfExtent + 5) ** 2
      : 0;

    for (let i = 0; i < this.chunkList.length; i++) {
      const c = this.chunkList[i];
      if (c.state !== 'loaded') continue;

      const dx = c.centerX - playerX;
      const dz = c.centerZ - playerZ;
      const dSq = dx * dx + dz * dz;

      const nextLod: ChunkLodLevel = dSq <= midSq ? 0 : dSq <= farSq ? 1 : 2;
      c.lod = nextLod;

      for (let h = 0; h < c.handles.length; h++) {
        c.handles[h].setLod?.(nextLod, dSq, shadowActiveSq);
      }
    }
  }

  public getStats(): WorldStreamingStats {
    let loadedChunks = 0;
    let lod0Count = 0;
    let lod1Count = 0;
    let lod2Count = 0;

    for (let i = 0; i < this.chunkList.length; i++) {
      const c = this.chunkList[i];
      if (c.state === 'loaded') {
        loadedChunks++;
        if (c.lod === 0) lod0Count++;
        else if (c.lod === 1) lod1Count++;
        else lod2Count++;
      }
    }

    return {
      totalChunks: this.chunkList.length,
      loadedChunks,
      unloadedChunks: this.chunkList.length - loadedChunks,
      pendingQueue: this.loadQueue.length,
      totalLoads: this.totalLoads,
      totalUnloads: this.totalUnloads,
      totalReloads: this.totalReloads,
      lod0Count,
      lod1Count,
      lod2Count,
    };
  }

  public dispose(): void {
    for (let i = 0; i < this.chunkList.length; i++) {
      if (this.chunkList[i].state === 'loaded') {
        this.unloadChunk(this.chunkList[i]);
      }
    }
    this.chunks.clear();
    this.chunkList.length = 0;
    this.loadQueue.length = 0;
  }
}
