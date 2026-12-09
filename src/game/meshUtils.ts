import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface MergeStaticOptions {
  /** World-space square cell size for spatial batching (0 = single batch per material/shadow key). */
  cellSize?: number;
  /** Optional set of objects (and all their descendants) to exclude from merging. */
  skipRoots?: Set<THREE.Object3D>;
  /** Optional predicate returning true if this mesh or subtree should not be merged. */
  shouldSkip?: (obj: THREE.Object3D) => boolean;
  /** Optional name prefix for created merged meshes. */
  namePrefix?: string;
}

const _invRoot = new THREE.Matrix4();
const _relMat = new THREE.Matrix4();
const _box = new THREE.Box3();
const _center = new THREE.Vector3();

function isDescendantOfSkipped(
  obj: THREE.Object3D,
  stopAt: THREE.Object3D,
  skipRoots?: Set<THREE.Object3D>
): boolean {
  if (!skipRoots || skipRoots.size === 0) return false;
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (skipRoots.has(cur)) return true;
    if (cur === stopAt) break;
    cur = cur.parent;
  }
  return false;
}

function normalizeGeometryForMerge(
  source: THREE.BufferGeometry,
  relMatrix: THREE.Matrix4,
  needsColor: boolean
): THREE.BufferGeometry | null {
  const posAttr = source.getAttribute('position');
  if (!posAttr || posAttr.count === 0) return null;

  const nonIndexed = source.index ? source.toNonIndexed() : source.clone();

  // Strip mismatched optional attributes before merging
  const keepKeys = new Set<string>(['position', 'normal', 'uv']);
  if (needsColor) keepKeys.add('color');

  for (const attrName of Object.keys(nonIndexed.attributes)) {
    if (!keepKeys.has(attrName)) {
      nonIndexed.deleteAttribute(attrName);
    }
  }

  nonIndexed.applyMatrix4(relMatrix);

  // Flip winding if reflection (negative determinant) occurred
  if (relMatrix.determinant() < 0) {
    const pos = nonIndexed.getAttribute('position');
    const norm = nonIndexed.getAttribute('normal');
    const uv = nonIndexed.getAttribute('uv');
    const col = nonIndexed.getAttribute('color');
    const flipTri = (attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined) => {
      if (!attr) return;
      const itemSize = attr.itemSize;
      const arr = attr.array as Float32Array;
      for (let i = 0; i + 2 < attr.count; i += 3) {
        for (let k = 0; k < itemSize; k++) {
          const i1 = (i + 1) * itemSize + k;
          const i2 = (i + 2) * itemSize + k;
          const tmp = arr[i1];
          arr[i1] = arr[i2];
          arr[i2] = tmp;
        }
      }
      attr.needsUpdate = true;
    };
    flipTri(pos);
    flipTri(norm);
    flipTri(uv);
    flipTri(col);
  }

  const count = nonIndexed.getAttribute('position').count;

  if (!nonIndexed.getAttribute('normal')) {
    nonIndexed.computeVertexNormals();
  }

  if (!nonIndexed.getAttribute('uv')) {
    nonIndexed.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }

  if (needsColor && !nonIndexed.getAttribute('color')) {
    const white = new Float32Array(count * 3);
    white.fill(1);
    nonIndexed.setAttribute('color', new THREE.BufferAttribute(white, 3));
  }

  nonIndexed.clearGroups();
  return nonIndexed;
}

/**
 * Merges static single-material THREE.Mesh descendants of `root` by
 * (material, castShadow, receiveShadow, optional spatial grid cell), slashing draw calls
 * while preserving exact world transforms, materials, shadow flags, and frustum culling.
 */
export function mergeStaticGroupByMaterial(root: THREE.Object3D, opts: MergeStaticOptions = {}): number {
  const cellSize = opts.cellSize ?? 0;
  const skipRoots = opts.skipRoots;
  const shouldSkip = opts.shouldSkip;
  const namePrefix = opts.namePrefix ?? 'merged_static';

  root.updateWorldMatrix(true, true);
  _invRoot.copy(root.matrixWorld).invert();

  const candidates: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (shouldSkip && shouldSkip(obj)) return;
    if (isDescendantOfSkipped(obj, root, skipRoots)) return;
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj instanceof THREE.InstancedMesh || obj instanceof THREE.SkinnedMesh) return;
    if (!obj.visible) return;
    if (obj.userData?.noMerge) return;
    if (Array.isArray(obj.material)) return;
    if (!obj.geometry || !obj.geometry.getAttribute('position')) return;
    if (
      typeof obj.onBeforeRender === 'function' &&
      obj.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender &&
      obj.onBeforeRender !== THREE.Mesh.prototype.onBeforeRender
    ) {
      return;
    }
    candidates.push(obj);
  });

  if (candidates.length <= 1) return 0;

  interface Bucket {
    material: THREE.Material;
    castShadow: boolean;
    receiveShadow: boolean;
    meshes: THREE.Mesh[];
    hasVertexColors: boolean;
  }

  const buckets = new Map<string, Bucket>();

  for (const mesh of candidates) {
    const mat = mesh.material as THREE.Material;
    let cellKey = 'all';
    if (cellSize > 0) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) {
        _box.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
        _box.getCenter(_center);
      } else {
        _center.setFromMatrixPosition(mesh.matrixWorld);
      }
      const cx = Math.floor(_center.x / cellSize);
      const cz = Math.floor(_center.z / cellSize);
      cellKey = `${cx}_${cz}`;
    }

    const key = `${mat.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${cellKey}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        material: mat,
        castShadow: mesh.castShadow,
        receiveShadow: mesh.receiveShadow,
        meshes: [],
        hasVertexColors: false,
      };
      buckets.set(key, bucket);
    }
    if (mesh.geometry.getAttribute('color')) {
      bucket.hasVertexColors = true;
    }
    bucket.meshes.push(mesh);
  }

  let mergedCount = 0;
  const mergedGeosToMaybeDispose = new Set<THREE.BufferGeometry>();

  for (const [key, bucket] of buckets) {
    if (bucket.meshes.length < 2) continue;

    const geos: THREE.BufferGeometry[] = [];
    const consumedMeshes: THREE.Mesh[] = [];

    for (const mesh of bucket.meshes) {
      _relMat.multiplyMatrices(_invRoot, mesh.matrixWorld);
      const normGeo = normalizeGeometryForMerge(mesh.geometry, _relMat, bucket.hasVertexColors);
      if (normGeo) {
        geos.push(normGeo);
        consumedMeshes.push(mesh);
      }
    }

    if (geos.length < 2) {
      for (const g of geos) g.dispose();
      continue;
    }

    const mergedGeo = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!mergedGeo) continue;

    mergedGeo.computeBoundingBox();
    mergedGeo.computeBoundingSphere();

    const mergedMesh = new THREE.Mesh(mergedGeo, bucket.material);
    mergedMesh.name = `${namePrefix}_${key}`;
    mergedMesh.castShadow = bucket.castShadow;
    mergedMesh.receiveShadow = bucket.receiveShadow;
    mergedMesh.matrixAutoUpdate = false;
    mergedMesh.updateMatrix();
    root.add(mergedMesh);

    for (const mesh of consumedMeshes) {
      mergedGeosToMaybeDispose.add(mesh.geometry);
      mesh.parent?.remove(mesh);
      mergedCount++;
    }
  }

  // Only dispose geometries that are NOT marked shared and are no longer referenced in root
  const stillUsed = new Set<THREE.BufferGeometry>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry) {
      stillUsed.add(obj.geometry);
    }
  });
  for (const geo of mergedGeosToMaybeDispose) {
    if (!geo.userData?.shared && !stillUsed.has(geo)) {
      geo.dispose();
    }
  }

  return mergedCount;
}

const _sharedCharacterMatteMat = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  roughness: 0.66,
  metalness: 0.0,
  vertexColors: true,
});
_sharedCharacterMatteMat.userData.shared = true;

const _sharedCharacterMetalMat = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  roughness: 0.34,
  metalness: 0.62,
  envMapIntensity: 1.15,
  vertexColors: true,
});
_sharedCharacterMetalMat.userData.shared = true;

export interface MergeCharacterOptions {
  /** Optional predicate returning true for SkinnedMesh primitives that should stay separate (e.g. animated emissive flame). */
  shouldExclude?: (sm: THREE.SkinnedMesh) => boolean;
}

/**
 * Merges multi-primitive untextured GLB SkinnedMesh children sharing the same bone rig
 * (SkeletonUtils.clone creates a separate Skeleton wrapper per primitive pointing to the
 * same bones array) into 1-2 vertex-colored SkinnedMeshes (matte + metallic), cutting
 * character draw calls ~15-28x and eliminating ~28 redundant 12x12 RGBA32F boneTextures
 * per character while keeping exact skeletal animation, shading, and colors.
 * Optionally uses `geoCache` so characters sharing a palette reuse identical BufferGeometries.
 */
export function mergeCharacterSkinnedMeshes(
  modelRoot: THREE.Object3D,
  cacheKey?: string,
  geoCache?: Map<string, { matte: THREE.BufferGeometry | null; metal: THREE.BufferGeometry | null }>,
  opts?: MergeCharacterOptions
): void {
  const shouldExclude = opts?.shouldExclude;
  const skinnedList: THREE.SkinnedMesh[] = [];
  modelRoot.traverse((node) => {
    if (
      node instanceof THREE.SkinnedMesh &&
      node.visible &&
      !node.morphTargetInfluences?.length &&
      !Array.isArray(node.material) &&
      node.geometry?.getAttribute('position') &&
      node.geometry?.getAttribute('skinIndex') &&
      node.geometry?.getAttribute('skinWeight') &&
      (!shouldExclude || !shouldExclude(node))
    ) {
      skinnedList.push(node);
    }
  });

  if (skinnedList.length <= 2) return;

  const first = skinnedList[0];
  const primarySkeleton = first.skeleton;
  const primaryParent = first.parent;
  const bindMode = first.bindMode;
  const bindMatrix = first.bindMatrix.clone();
  const castShadow = first.castShadow;
  const receiveShadow = first.receiveShadow;

  const firstBones = primarySkeleton?.bones;
  const boneCount = firstBones?.length ?? 0;
  const firstBone0 = boneCount > 0 ? firstBones[0] : null;

  const matching = skinnedList.filter(
    (sm) =>
      sm.parent === primaryParent &&
      (sm.skeleton === primarySkeleton ||
        (boneCount > 0 &&
          sm.skeleton?.bones?.length === boneCount &&
          sm.skeleton.bones[0] === firstBone0))
  );
  if (matching.length <= 2 || !primaryParent) return;

  let cachedEntry = cacheKey && geoCache ? geoCache.get(cacheKey) : undefined;
  if (!cachedEntry) {
    const matteGeos: THREE.BufferGeometry[] = [];
    const metalGeos: THREE.BufferGeometry[] = [];

    for (const sm of matching) {
      const mat = sm.material as THREE.MeshStandardMaterial;
      // Skip textured materials cleanly (if any ever exist)
      if (mat.map) continue;

      const src = sm.geometry;
      const g = src.clone();
      const pos = g.getAttribute('position');
      if (!pos || pos.count === 0) {
        g.dispose();
        continue;
      }

      // Normalize attributes to consistent types across all primitives
      const keep = new Set(['position', 'normal', 'skinIndex', 'skinWeight']);
      for (const attrName of Object.keys(g.attributes)) {
        if (!keep.has(attrName)) {
          g.deleteAttribute(attrName);
        }
      }
      if (!g.getAttribute('normal')) g.computeVertexNormals();

      // Normalize skinIndex & skinWeight to Float32 (primitives may differ: Uint16/Uint8 vs Float32)
      const skinIdx = g.getAttribute('skinIndex');
      if (skinIdx && !(skinIdx.array instanceof Float32Array)) {
        const fArr = new Float32Array(skinIdx.count * skinIdx.itemSize);
        for (let i = 0; i < skinIdx.count; i++) {
          fArr[i * 4] = skinIdx.getX(i);
          if (skinIdx.itemSize > 1) fArr[i * 4 + 1] = skinIdx.getY(i);
          if (skinIdx.itemSize > 2) fArr[i * 4 + 2] = skinIdx.getZ(i);
          if (skinIdx.itemSize > 3) fArr[i * 4 + 3] = skinIdx.getW(i);
        }
        g.setAttribute('skinIndex', new THREE.BufferAttribute(fArr, skinIdx.itemSize));
      }

      const skinWt = g.getAttribute('skinWeight');
      if (skinWt && !(skinWt.array instanceof Float32Array)) {
        const wArr = new Float32Array(skinWt.count * skinWt.itemSize);
        for (let i = 0; i < skinWt.count; i++) {
          wArr[i * 4] = skinWt.getX(i);
          if (skinWt.itemSize > 1) wArr[i * 4 + 1] = skinWt.getY(i);
          if (skinWt.itemSize > 2) wArr[i * 4 + 2] = skinWt.getZ(i);
          if (skinWt.itemSize > 3) wArr[i * 4 + 3] = skinWt.getW(i);
        }
        g.setAttribute('skinWeight', new THREE.BufferAttribute(wArr, skinWt.itemSize));
      }

      // Bake linear working-space material color into vertex color attribute
      const col = mat.color;
      const vCount = pos.count;
      const colArr = new Float32Array(vCount * 3);
      for (let i = 0; i < vCount; i++) {
        colArr[i * 3] = col.r;
        colArr[i * 3 + 1] = col.g;
        colArr[i * 3 + 2] = col.b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
      g.clearGroups();

      const isMetal = typeof mat.metalness === 'number' && mat.metalness > 0.35;
      if (isMetal) {
        metalGeos.push(g);
      } else {
        matteGeos.push(g);
      }
    }

    const mergeBucket = (list: THREE.BufferGeometry[]): THREE.BufferGeometry | null => {
      if (list.length === 0) return null;
      // If mixed indexed / non-indexed, convert all to non-indexed safely
      const hasIndexed = list.some((x) => x.index !== null);
      const hasNonIndexed = list.some((x) => x.index === null);
      let prep = list;
      if (hasIndexed && hasNonIndexed) {
        prep = list.map((x) => (x.index ? x.toNonIndexed() : x));
      }
      const merged = mergeGeometries(prep, false);
      for (const g of prep) {
        if (g !== merged) g.dispose();
      }
      for (const g of list) {
        if (g !== merged) g.dispose();
      }
      if (merged) {
        merged.computeBoundingBox();
        merged.computeBoundingSphere();
        if (cacheKey && geoCache) {
          merged.userData.shared = true;
        }
      }
      return merged;
    };

    cachedEntry = {
      matte: mergeBucket(matteGeos),
      metal: mergeBucket(metalGeos),
    };
    if (cacheKey && geoCache) {
      geoCache.set(cacheKey, cachedEntry);
    }
  }

  if (!cachedEntry.matte && !cachedEntry.metal) return;

  // Remove individual primitives we replaced and free redundant per-primitive Skeleton wrappers
  for (const sm of matching) {
    const mat = sm.material as THREE.MeshStandardMaterial;
    if (mat.map) continue;
    primaryParent.remove(sm);
    if (sm.skeleton && sm.skeleton !== primarySkeleton) {
      sm.skeleton.dispose();
    }
  }

  const addMergedSkinned = (geo: THREE.BufferGeometry | null, mat: THREE.Material) => {
    if (!geo) return;
    const sm = new THREE.SkinnedMesh(geo, mat);
    sm.castShadow = castShadow;
    sm.receiveShadow = receiveShadow;
    sm.bindMode = bindMode;
    sm.bind(primarySkeleton, bindMatrix);
    primaryParent.add(sm);
  };

  addMergedSkinned(cachedEntry.matte, _sharedCharacterMatteMat);
  addMergedSkinned(cachedEntry.metal, _sharedCharacterMetalMat);
}

const _sharedRigidMatteMat = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  roughness: 0.68,
  metalness: 0.04,
  vertexColors: true,
});
_sharedRigidMatteMat.userData.shared = true;

const _sharedRigidMetalMat = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  roughness: 0.35,
  metalness: 0.58,
  envMapIntensity: 1.15,
  vertexColors: true,
});
_sharedRigidMetalMat.userData.shared = true;

/**
 * Merges a rigid sub-hierarchy of untextured colored Meshes (such as a citizen's
 * facial features + hat, animal limbs, or carriage wheels) into 1-2 vertex-colored
 * Meshes (matte + metallic), slashing 10-20 draw calls down to 1-2 while keeping
 * exact bone attachment, animated child pivots (via shouldSkip), and shadows.
 */
export function mergeRigidGroupWithVertexColors(
  root: THREE.Object3D,
  opts?: {
    castShadow?: boolean;
    receiveShadow?: boolean;
    shouldSkip?: (obj: THREE.Object3D) => boolean;
  }
): number {
  root.updateWorldMatrix(true, true);
  _invRoot.copy(root.matrixWorld).invert();

  const shouldSkip = opts?.shouldSkip;
  const matteGeos: THREE.BufferGeometry[] = [];
  const metalGeos: THREE.BufferGeometry[] = [];
  const consumed: THREE.Mesh[] = [];
  let anyCast = opts?.castShadow ?? false;
  let anyReceive = opts?.receiveShadow ?? false;

  const visit = (obj: THREE.Object3D) => {
    if (obj !== root && shouldSkip && shouldSkip(obj)) return;

    if (
      obj instanceof THREE.Mesh &&
      !(obj instanceof THREE.InstancedMesh) &&
      !(obj instanceof THREE.SkinnedMesh) &&
      obj.visible &&
      !Array.isArray(obj.material)
    ) {
      const mat = obj.material as THREE.MeshStandardMaterial;
      const hasEmissive =
        Boolean(mat?.emissiveMap) ||
        (Boolean(mat?.emissive) &&
          (mat.emissive.r > 0.001 || mat.emissive.g > 0.001 || mat.emissive.b > 0.001) &&
          (mat.emissiveIntensity ?? 1) > 0);
      if (
        mat &&
        !mat.map &&
        !mat.transparent &&
        !hasEmissive &&
        obj.geometry?.getAttribute('position')
      ) {
        _relMat.multiplyMatrices(_invRoot, obj.matrixWorld);
        const norm = normalizeGeometryForMerge(obj.geometry, _relMat, false);
        if (norm) {
          const pos = norm.getAttribute('position');
          const col = mat.color ?? new THREE.Color(0xffffff);
          const vCount = pos.count;
          const colArr = new Float32Array(vCount * 3);
          for (let i = 0; i < vCount; i++) {
            colArr[i * 3] = col.r;
            colArr[i * 3 + 1] = col.g;
            colArr[i * 3 + 2] = col.b;
          }
          norm.setAttribute('color', new THREE.BufferAttribute(colArr, 3));

          if (obj.castShadow) anyCast = true;
          if (obj.receiveShadow) anyReceive = true;

          const isMetal = typeof mat.metalness === 'number' && mat.metalness > 0.35;
          if (isMetal) {
            metalGeos.push(norm);
          } else {
            matteGeos.push(norm);
          }
          consumed.push(obj);
        }
      }
    }

    const children = obj.children;
    for (let i = 0; i < children.length; i++) {
      visit(children[i]);
    }
  };

  visit(root);

  if (consumed.length <= 1) {
    for (const g of matteGeos) g.dispose();
    for (const g of metalGeos) g.dispose();
    return 0;
  }

  const geosToMaybeDispose = new Set<THREE.BufferGeometry>();
  for (const m of consumed) {
    geosToMaybeDispose.add(m.geometry);
    m.parent?.remove(m);
  }

  const emitBucket = (list: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
    if (list.length === 0) return;
    const merged = list.length === 1 ? list[0] : mergeGeometries(list, false);
    if (list.length > 1) {
      for (const g of list) {
        if (g !== merged) g.dispose();
      }
    }
    if (!merged) return;
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = name;
    mesh.castShadow = anyCast;
    mesh.receiveShadow = anyReceive;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    root.add(mesh);
  };

  emitBucket(matteGeos, _sharedRigidMatteMat, 'merged_rigid_matte');
  emitBucket(metalGeos, _sharedRigidMetalMat, 'merged_rigid_metal');

  for (const geo of geosToMaybeDispose) {
    if (!geo.userData?.shared) {
      geo.dispose();
    }
  }

  return consumed.length;
}


/**
 * Disables automatic per-frame matrix recomputation for static subtrees.
 */
export function freezeStaticTransforms(root: THREE.Object3D, skipRoots?: Set<THREE.Object3D>): void {
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    if (isDescendantOfSkipped(obj, root, skipRoots)) return;
    obj.matrixAutoUpdate = false;
    obj.updateMatrix();
  });
}

/**
 * Disposes BufferGeometries of merged meshes created by `mergeStaticGroupByMaterial`.
 */
export function disposeMergedStatic(root: THREE.Object3D, prefix: string): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.name.startsWith(prefix) && obj.geometry) {
      obj.geometry.dispose();
    }
  });
}

/**
 * Safely disposes geometries & materials in a hierarchy without breaking shared/cached assets.
 */
export function safeDisposeHierarchy(root: THREE.Object3D): void {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();

  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (obj.geometry && !obj.geometry.userData?.shared) {
        geos.add(obj.geometry);
      }
      const m = obj.material;
      if (Array.isArray(m)) {
        for (const item of m) {
          if (item && !item.userData?.shared) mats.add(item);
        }
      } else if (m && !m.userData?.shared) {
        mats.add(m);
      }
    }
  });

  for (const g of geos) g.dispose();
  for (const m of mats) {
    const anyMat = m as unknown as Record<string, unknown>;
    for (const k of ['map', 'roughnessMap', 'bumpMap', 'normalMap', 'alphaMap', 'emissiveMap']) {
      const tex = anyMat[k];
      if (tex instanceof THREE.Texture && !tex.userData?.shared) {
        tex.dispose();
      }
    }
    m.dispose();
  }
}
