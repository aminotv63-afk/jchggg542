import * as THREE from 'three';

export type ResourceKind = 'geometry' | 'material' | 'texture';

interface TrackedEntry {
  kind: ResourceKind;
  resource: THREE.BufferGeometry | THREE.Material | THREE.Texture;
  refCount: number;
  lastTouchedMs: number;
}

export interface MemoryStatsSnapshot {
  cachedGeometries: number;
  cachedMaterials: number;
  cachedTextures: number;
  totalRefCount: number;
  poolCount: number;
  rendererGeometries: number;
  rendererTextures: number;
  jsHeapMB: number | null;
}

/**
 * Generic reusable ObjectPool to eliminate per-frame allocations & GC pauses.
 */
export class ObjectPool<T> {
  private readonly free: T[] = [];
  private readonly factory: () => T;
  private readonly reset?: (item: T) => void;
  private readonly maxCapacity: number;
  public activeCount = 0;

  constructor(factory: () => T, reset?: (item: T) => void, initialPrealloc = 0, maxCapacity = 256) {
    this.factory = factory;
    this.reset = reset;
    this.maxCapacity = maxCapacity;
    for (let i = 0; i < initialPrealloc; i++) {
      this.free.push(factory());
    }
  }

  public acquire(): T {
    this.activeCount++;
    if (this.free.length > 0) {
      return this.free.pop()!;
    }
    return this.factory();
  }

  public release(item: T): void {
    if (this.activeCount > 0) this.activeCount--;
    if (this.reset) this.reset(item);
    if (this.free.length < this.maxCapacity) {
      this.free.push(item);
    }
  }

  public get pooledCount(): number {
    return this.free.length;
  }

  public clear(): void {
    this.free.length = 0;
    this.activeCount = 0;
  }
}

/**
 * Reference-counted GPU & CPU resource registry for open-world chunk streaming.
 * Ensures shared geometries, materials, and textures are reused across chunks and
 * ONLY disposed when refCount reaches zero (never disposing a resource still in use).
 */
export class ResourceMemoryManager {
  private entries = new Map<string, TrackedEntry>();
  private pools = new Map<string, ObjectPool<unknown>>();

  public acquireGeometry<T extends THREE.BufferGeometry>(key: string, factory: () => T): T {
    return this.acquire(key, 'geometry', factory) as T;
  }

  public acquireMaterial<T extends THREE.Material>(key: string, factory: () => T): T {
    return this.acquire(key, 'material', factory) as T;
  }

  public acquireTexture<T extends THREE.Texture>(key: string, factory: () => T): T {
    return this.acquire(key, 'texture', factory) as T;
  }

  private acquire<T extends THREE.BufferGeometry | THREE.Material | THREE.Texture>(
    key: string,
    kind: ResourceKind,
    factory: () => T
  ): T {
    const existing = this.entries.get(key);
    if (existing) {
      existing.refCount++;
      existing.lastTouchedMs = performance.now();
      return existing.resource as T;
    }
    const resource = factory();
    if (resource.userData) {
      resource.userData.shared = true;
      resource.userData.memoryKey = key;
    }
    this.entries.set(key, {
      kind,
      resource,
      refCount: 1,
      lastTouchedMs: performance.now(),
    });
    return resource;
  }

  /**
   * Increments reference count for an already-tracked key (safe no-op if absent).
   */
  public retain(key: string): void {
    const existing = this.entries.get(key);
    if (existing) {
      existing.refCount++;
      existing.lastTouchedMs = performance.now();
    }
  }

  /**
   * Decrements reference count and disposes the GPU resource ONLY when refCount drops to 0.
   */
  public release(key: string): boolean {
    const existing = this.entries.get(key);
    if (!existing) return false;
    existing.refCount--;
    if (existing.refCount <= 0) {
      this.entries.delete(key);
      existing.resource.dispose();
      return true;
    }
    return false;
  }

  public releaseMany(keys: Iterable<string>): number {
    let disposed = 0;
    for (const k of keys) {
      if (this.release(k)) disposed++;
    }
    return disposed;
  }

  public registerPool<T>(name: string, pool: ObjectPool<T>): ObjectPool<T> {
    this.pools.set(name, pool as ObjectPool<unknown>);
    return pool;
  }

  public getPool<T>(name: string): ObjectPool<T> | undefined {
    return this.pools.get(name) as ObjectPool<T> | undefined;
  }

  public getStats(renderer?: THREE.WebGLRenderer): MemoryStatsSnapshot {
    let cachedGeometries = 0;
    let cachedMaterials = 0;
    let cachedTextures = 0;
    let totalRefCount = 0;

    for (const entry of this.entries.values()) {
      totalRefCount += entry.refCount;
      if (entry.kind === 'geometry') cachedGeometries++;
      else if (entry.kind === 'material') cachedMaterials++;
      else cachedTextures++;
    }

    const perfMem =
      typeof performance !== 'undefined'
        ? (performance as { memory?: { usedJSHeapSize: number } }).memory
        : undefined;

    return {
      cachedGeometries,
      cachedMaterials,
      cachedTextures,
      totalRefCount,
      poolCount: this.pools.size,
      rendererGeometries: renderer ? renderer.info.memory.geometries : 0,
      rendererTextures: renderer ? renderer.info.memory.textures : 0,
      jsHeapMB: perfMem ? Math.round(perfMem.usedJSHeapSize / (1024 * 1024)) : null,
    };
  }

  public disposeAll(): void {
    for (const entry of this.entries.values()) {
      entry.resource.dispose();
    }
    this.entries.clear();
    for (const pool of this.pools.values()) {
      pool.clear();
    }
    this.pools.clear();
  }
}
