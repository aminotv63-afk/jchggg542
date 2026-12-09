import * as THREE from 'three';
import { CylinderCollider } from './kingdomVillage';
import type { ResourceMemoryManager } from './memoryManager';
import {
  ChunkLodLevel,
  STREAM_CHUNK_SIZE,
  WorldChunkManager,
  getChunkKey,
  worldToChunkCoord,
} from './worldStreaming';

export type TreeKind = 'pine' | 'oak' | 'blossom' | 'olive';

export interface TreeSpot {
  x: number;
  z: number;
  scale: number;
  kind: TreeKind;
}

export interface ForestPropSpot {
  x: number;
  z: number;
  scale: number;
  rotY: number;
  kind: 'bush' | 'boulder' | 'log';
}

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

/**
 * Chunk-Streamed, LOD-aware Instanced Kingdom & Forest Trees (Pines, Oaks, Orchards, Olives)
 * plus instanced woodland undergrowth (bushes, boulders, fallen logs).
 * Trunk colliders stay permanently resident in CPU memory while GPU InstancedMeshes stream per 30m chunk.
 */
export class KingdomTrees {
  public group: THREE.Group;
  public colliders: CylinderCollider[] = [];
  private spots: TreeSpot[];
  private forestProps: ForestPropSpot[];
  private mem: ResourceMemoryManager | null = null;
  private sharedKeys: string[] = [];
  private disposables: { dispose: () => void }[] = [];

  constructor(spots: TreeSpot[], forestProps: ForestPropSpot[] = []) {
    this.group = new THREE.Group();
    this.group.name = 'KingdomTrees';
    this.spots = spots;
    this.forestProps = forestProps;

    // Register all tree & woodland colliders permanently in CPU memory once
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      this.colliders.push({
        x: s.x,
        z: s.z,
        radius: (s.kind === 'olive' ? 0.4 : 0.34) * s.scale,
        topY: (s.kind === 'olive' ? 4.2 : 4.5) * s.scale,
        allowStand: false,
      });
    }

    for (let i = 0; i < forestProps.length; i++) {
      const p = forestProps[i];
      if (p.kind === 'boulder') {
        this.colliders.push({
          x: p.x,
          z: p.z,
          radius: 0.72 * p.scale,
          topY: 0.8 * p.scale,
          allowStand: false,
        });
      } else if (p.kind === 'log') {
        const cosR = Math.cos(p.rotY);
        const sinR = Math.sin(p.rotY);
        for (const offset of [-0.7, 0, 0.7]) {
          this.colliders.push({
            x: p.x + offset * cosR * p.scale,
            z: p.z - offset * sinR * p.scale,
            radius: 0.34 * p.scale,
            topY: 0.45 * p.scale,
            allowStand: false,
          });
        }
      }
    }
  }

  private getSharedAssets(mem: ResourceMemoryManager) {
    this.mem = mem;
    const acqMat = (k: string, f: () => THREE.MeshStandardMaterial) => {
      this.sharedKeys.push(k);
      return mem.acquireMaterial(k, f);
    };
    const acqGeo = (k: string, f: () => THREE.BufferGeometry) => {
      this.sharedKeys.push(k);
      return mem.acquireGeometry(k, f);
    };

    const trunkMat = acqMat(
      'trees:mat:trunk',
      () => new THREE.MeshStandardMaterial({ color: 0x5c3c22, roughness: 0.9, metalness: 0.02 })
    );
    const oliveBarkMat = acqMat(
      'trees:mat:oliveBark',
      () => new THREE.MeshStandardMaterial({ color: 0x6b5640, roughness: 0.94, metalness: 0.02 })
    );
    const pineMat = acqMat(
      'trees:mat:pine',
      () => new THREE.MeshStandardMaterial({ color: 0x265c36, roughness: 0.86, metalness: 0.02 })
    );
    const oakMat = acqMat(
      'trees:mat:oak',
      () => new THREE.MeshStandardMaterial({ color: 0x3b7a3e, roughness: 0.85, metalness: 0.02 })
    );
    const blossomMat = acqMat(
      'trees:mat:blossom',
      () => new THREE.MeshStandardMaterial({ color: 0x4b8f3e, roughness: 0.84, metalness: 0.02 })
    );
    const oliveLeafMat = acqMat(
      'trees:mat:oliveLeaf',
      () => new THREE.MeshStandardMaterial({ color: 0x668449, roughness: 0.86, metalness: 0.02 })
    );
    const oliveFruitMat = acqMat(
      'trees:mat:oliveFruit',
      () => new THREE.MeshStandardMaterial({ color: 0x2a301c, roughness: 0.48, metalness: 0.08 })
    );
    const bushMat = acqMat(
      'trees:mat:bush',
      () => new THREE.MeshStandardMaterial({ color: 0x3f7836, roughness: 0.9, metalness: 0.01 })
    );
    const rockMat = acqMat(
      'trees:mat:rock',
      () => new THREE.MeshStandardMaterial({ color: 0x73776f, roughness: 0.94, metalness: 0.03 })
    );
    const logMat = acqMat(
      'trees:mat:log',
      () => new THREE.MeshStandardMaterial({ color: 0x563b24, roughness: 0.95, metalness: 0.02 })
    );

    const trunkGeo = acqGeo('trees:geo:trunk', () => new THREE.CylinderGeometry(0.18, 0.28, 2.2, 7));
    const coneGeo = acqGeo('trees:geo:cone', () => new THREE.ConeGeometry(1.3, 2.1, 8));
    const oakCrownGeo = acqGeo('trees:geo:oakCrown', () => new THREE.DodecahedronGeometry(1.18, 1));
    const blossomCrownGeo = acqGeo(
      'trees:geo:blossomCrown',
      () => new THREE.DodecahedronGeometry(1.05, 1)
    );
    const oliveBaseTrunkGeo = acqGeo(
      'trees:geo:oliveTrunk',
      () => new THREE.CylinderGeometry(0.24, 0.38, 1.45, 7)
    );
    const oliveBranchGeo = acqGeo(
      'trees:geo:oliveBranch',
      () => new THREE.CylinderGeometry(0.11, 0.19, 1.35, 6)
    );
    const oliveCrownGeo = acqGeo(
      'trees:geo:oliveCrown',
      () => new THREE.DodecahedronGeometry(1.12, 1)
    );
    const oliveFruitGeo = acqGeo('trees:geo:oliveFruit', () => {
      const g = new THREE.SphereGeometry(0.085, 6, 5);
      g.scale(0.85, 1.25, 0.85);
      return g;
    });
    const bushGeo = acqGeo('trees:geo:bush', () => new THREE.DodecahedronGeometry(0.48, 0));
    const rockGeo = acqGeo('trees:geo:rock', () => new THREE.DodecahedronGeometry(0.72, 0));
    const logGeo = acqGeo('trees:geo:log', () => {
      const g = new THREE.CylinderGeometry(0.22, 0.27, 2.6, 7);
      g.rotateZ(Math.PI / 2);
      return g;
    });

    return {
      trunkMat,
      oliveBarkMat,
      pineMat,
      oakMat,
      blossomMat,
      oliveLeafMat,
      oliveFruitMat,
      bushMat,
      rockMat,
      logMat,
      trunkGeo,
      coneGeo,
      oakCrownGeo,
      blossomCrownGeo,
      oliveBaseTrunkGeo,
      oliveBranchGeo,
      oliveCrownGeo,
      oliveFruitGeo,
      bushGeo,
      rockGeo,
      logGeo,
    };
  }

  /**
   * Registers 30m x 30m spatial chunks into the WorldChunkManager so far trees & props
   * dynamically load/unload and switch LOD with zero visual gaps.
   */
  public registerStreamingChunks(streaming: WorldChunkManager, mem: ResourceMemoryManager): void {
    const assets = this.getSharedAssets(mem);

    const chunkBuckets = new Map<
      string,
      { cx: number; cz: number; trees: TreeSpot[]; props: ForestPropSpot[] }
    >();

    const ensureBucket = (wx: number, wz: number) => {
      const cx = worldToChunkCoord(wx);
      const cz = worldToChunkCoord(wz);
      const key = getChunkKey(cx, cz);
      let b = chunkBuckets.get(key);
      if (!b) {
        b = { cx, cz, trees: [], props: [] };
        chunkBuckets.set(key, b);
      }
      return b;
    };

    for (let i = 0; i < this.spots.length; i++) {
      ensureBucket(this.spots[i].x, this.spots[i].z).trees.push(this.spots[i]);
    }
    for (let i = 0; i < this.forestProps.length; i++) {
      ensureBucket(this.forestProps[i].x, this.forestProps[i].z).props.push(this.forestProps[i]);
    }

    for (const [key, bucket] of chunkBuckets) {
      const anchorX = (bucket.cx + 0.5) * STREAM_CHUNK_SIZE;
      const anchorZ = (bucket.cz + 0.5) * STREAM_CHUNK_SIZE;

      streaming.registerUnitAt(anchorX, anchorZ, {
        id: `trees_chunk_${key}`,
        mount: (chunkGroup, resMem) => {
          const retainedKeys = [
            'trees:mat:trunk',
            'trees:mat:oliveBark',
            'trees:mat:pine',
            'trees:mat:oak',
            'trees:mat:blossom',
            'trees:mat:oliveLeaf',
            'trees:mat:oliveFruit',
            'trees:mat:bush',
            'trees:mat:rock',
            'trees:mat:log',
            'trees:geo:trunk',
            'trees:geo:cone',
            'trees:geo:oakCrown',
            'trees:geo:blossomCrown',
            'trees:geo:oliveTrunk',
            'trees:geo:oliveBranch',
            'trees:geo:oliveCrown',
            'trees:geo:oliveFruit',
            'trees:geo:bush',
            'trees:geo:rock',
            'trees:geo:log',
          ];
          for (let i = 0; i < retainedKeys.length; i++) {
            resMem.retain(retainedKeys[i]);
          }

          const createdMeshes: THREE.InstancedMesh[] = [];
          const shadowCasters: THREE.InstancedMesh[] = [];
          const detailMeshes: THREE.InstancedMesh[] = [];

          const addInst = (mesh: THREE.InstancedMesh, hasColor: boolean, castShadow: boolean, isDetail = false) => {
            mesh.instanceMatrix.needsUpdate = true;
            if (hasColor && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
            mesh.computeBoundingSphere();
            mesh.castShadow = castShadow;
            mesh.receiveShadow = true;
            mesh.matrixAutoUpdate = false;
            mesh.updateMatrix();
            chunkGroup.add(mesh);
            createdMeshes.push(mesh);
            if (castShadow) shadowCasters.push(mesh);
            if (isDetail) detailMeshes.push(mesh);
          };

          const qSpots = bucket.trees;
          const standardTrunks = qSpots.filter((s) => s.kind !== 'olive');
          const pines = qSpots.filter((s) => s.kind === 'pine');
          const oaks = qSpots.filter((s) => s.kind === 'oak');
          const blossoms = qSpots.filter((s) => s.kind === 'blossom');
          const olives = qSpots.filter((s) => s.kind === 'olive');

          if (standardTrunks.length > 0) {
            const trunkMesh = new THREE.InstancedMesh(assets.trunkGeo, assets.trunkMat, standardTrunks.length);
            for (let i = 0; i < standardTrunks.length; i++) {
              const s = standardTrunks[i];
              const hScale = s.kind === 'pine' ? s.scale * 1.15 : s.scale;
              _dummy.position.set(s.x, 1.05 * hScale, s.z);
              _dummy.rotation.set(0, ((i * 1.37) % (Math.PI * 2)), 0);
              _dummy.scale.set(s.scale, hScale, s.scale);
              _dummy.updateMatrix();
              trunkMesh.setMatrixAt(i, _dummy.matrix);
            }
            addInst(trunkMesh, false, true);
          }

          if (pines.length > 0) {
            const pineMesh = new THREE.InstancedMesh(assets.coneGeo, assets.pineMat, pines.length * 3);
            let idx = 0;
            const tiers = [
              { y: 2.55, r: 1.05, h: 1.05 },
              { y: 3.7, r: 0.84, h: 0.98 },
              { y: 4.75, r: 0.58, h: 0.88 },
            ];
            for (let pIdx = 0; pIdx < pines.length; pIdx++) {
              const p = pines[pIdx];
              const shade = 0.88 + (pIdx % 4) * 0.06;
              _color.setRGB(shade * 0.92, shade, shade * 0.94);
              for (let tIdx = 0; tIdx < tiers.length; tIdx++) {
                const t = tiers[tIdx];
                _dummy.position.set(p.x, t.y * p.scale, p.z);
                _dummy.rotation.set(0, pIdx * 0.7, 0);
                _dummy.scale.set(t.r * p.scale, t.h * p.scale, t.r * p.scale);
                _dummy.updateMatrix();
                pineMesh.setMatrixAt(idx, _dummy.matrix);
                pineMesh.setColorAt(idx, _color);
                idx++;
              }
            }
            addInst(pineMesh, true, true);
          }

          if (oaks.length > 0) {
            const oakMesh = new THREE.InstancedMesh(assets.oakCrownGeo, assets.oakMat, oaks.length * 3);
            let idx = 0;
            const puffs = [
              { ox: 0, oy: 3.15, oz: 0, s: 1.12 },
              { ox: 0.55, oy: 2.75, oz: 0.32, s: 0.82 },
              { ox: -0.52, oy: 2.8, oz: -0.3, s: 0.84 },
            ];
            for (let oIdx = 0; oIdx < oaks.length; oIdx++) {
              const o = oaks[oIdx];
              const ang = (oIdx * 1.9) % (Math.PI * 2);
              const cosA = Math.cos(ang);
              const sinA = Math.sin(ang);
              const shade = 0.9 + (oIdx % 5) * 0.05;
              _color.setRGB(shade, shade * 1.04, shade * 0.9);
              for (let p = 0; p < puffs.length; p++) {
                const pf = puffs[p];
                const rx = pf.ox * cosA - pf.oz * sinA;
                const rz = pf.ox * sinA + pf.oz * cosA;
                _dummy.position.set(o.x + rx * o.scale, pf.oy * o.scale, o.z + rz * o.scale);
                _dummy.rotation.set(0, ang, 0);
                _dummy.scale.setScalar(pf.s * o.scale);
                _dummy.updateMatrix();
                oakMesh.setMatrixAt(idx, _dummy.matrix);
                oakMesh.setColorAt(idx, _color);
                idx++;
              }
            }
            addInst(oakMesh, true, true);
          }

          if (blossoms.length > 0) {
            const blossomMesh = new THREE.InstancedMesh(
              assets.blossomCrownGeo,
              assets.blossomMat,
              blossoms.length * 3
            );
            let idx = 0;
            const puffs = [
              { ox: 0, oy: 2.95, oz: 0, s: 1.08 },
              { ox: 0.48, oy: 2.6, oz: -0.25, s: 0.78 },
              { ox: -0.45, oy: 2.65, oz: 0.28, s: 0.8 },
            ];
            for (let bIdx = 0; bIdx < blossoms.length; bIdx++) {
              const b = blossoms[bIdx];
              const ang = (bIdx * 2.3) % (Math.PI * 2);
              const cosA = Math.cos(ang);
              const sinA = Math.sin(ang);
              const shade = 0.88 + (bIdx % 5) * 0.05;
              _color.setRGB(shade * 0.94, shade * 1.05, shade * 0.88);
              for (let p = 0; p < puffs.length; p++) {
                const pf = puffs[p];
                const rx = pf.ox * cosA - pf.oz * sinA;
                const rz = pf.ox * sinA + pf.oz * cosA;
                _dummy.position.set(b.x + rx * b.scale, pf.oy * b.scale, b.z + rz * b.scale);
                _dummy.rotation.set(0, ang, 0);
                _dummy.scale.setScalar(pf.s * b.scale);
                _dummy.updateMatrix();
                blossomMesh.setMatrixAt(idx, _dummy.matrix);
                blossomMesh.setColorAt(idx, _color);
                idx++;
              }
            }
            addInst(blossomMesh, true, true);
          }

          if (olives.length > 0) {
            const baseTrunkMesh = new THREE.InstancedMesh(
              assets.oliveBaseTrunkGeo,
              assets.oliveBarkMat,
              olives.length
            );
            const branchMesh = new THREE.InstancedMesh(
              assets.oliveBranchGeo,
              assets.oliveBarkMat,
              olives.length * 2
            );
            const crownMesh = new THREE.InstancedMesh(
              assets.oliveCrownGeo,
              assets.oliveLeafMat,
              olives.length * 4
            );
            const fruitMesh = new THREE.InstancedMesh(
              assets.oliveFruitGeo,
              assets.oliveFruitMat,
              olives.length * 8
            );

            let bIdx = 0;
            let cIdx = 0;
            let fIdx = 0;
            const puffs = [
              { ox: 0.0, oy: 2.72, oz: 0.0, sx: 1.32, sy: 0.78, sz: 1.28 },
              { ox: 0.68, oy: 2.38, oz: 0.25, sx: 0.96, sy: 0.68, sz: 0.94 },
              { ox: -0.66, oy: 2.42, oz: -0.22, sx: 0.98, sy: 0.68, sz: 0.92 },
              { ox: 0.08, oy: 2.45, oz: -0.62, sx: 0.88, sy: 0.64, sz: 0.86 },
            ];

            for (let oIdx = 0; oIdx < olives.length; oIdx++) {
              const ol = olives[oIdx];
              const ang = (oIdx * 2.13) % (Math.PI * 2);
              const cosA = Math.cos(ang);
              const sinA = Math.sin(ang);

              _dummy.position.set(ol.x, 0.72 * ol.scale, ol.z);
              _dummy.rotation.set(0.08, ang, -0.07);
              _dummy.scale.set(ol.scale, ol.scale, ol.scale);
              _dummy.updateMatrix();
              baseTrunkMesh.setMatrixAt(oIdx, _dummy.matrix);

              for (const side of [-1, 1]) {
                const bx = side * 0.28;
                _dummy.position.set(ol.x + bx * cosA * ol.scale, 1.72 * ol.scale, ol.z + bx * sinA * ol.scale);
                _dummy.rotation.set(0, ang, -side * 0.44);
                _dummy.scale.set(ol.scale, ol.scale, ol.scale);
                _dummy.updateMatrix();
                branchMesh.setMatrixAt(bIdx++, _dummy.matrix);
              }

              for (let pSub = 0; pSub < puffs.length; pSub++) {
                const pf = puffs[pSub];
                const rx = pf.ox * cosA - pf.oz * sinA;
                const rz = pf.ox * sinA + pf.oz * cosA;
                _dummy.position.set(ol.x + rx * ol.scale, pf.oy * ol.scale, ol.z + rz * ol.scale);
                _dummy.rotation.set(0, ang + pSub * 0.6, 0);
                _dummy.scale.set(pf.sx * ol.scale, pf.sy * ol.scale, pf.sz * ol.scale);
                _dummy.updateMatrix();
                crownMesh.setMatrixAt(cIdx, _dummy.matrix);

                const shade = 0.88 + ((oIdx + pSub) % 5) * 0.045;
                _color.setRGB(shade * 0.97, shade * 1.04, shade * 0.86);
                crownMesh.setColorAt(cIdx, _color);
                cIdx++;
              }

              for (let k = 0; k < 8; k++) {
                const fAng = ang + (k / 8) * Math.PI * 2;
                const rad = (0.72 + (k % 2) * 0.36) * ol.scale;
                const fy = (2.02 + (k % 3) * 0.22) * ol.scale;
                _dummy.position.set(ol.x + Math.cos(fAng) * rad, fy, ol.z + Math.sin(fAng) * rad);
                _dummy.rotation.set(0.2, fAng, 0.15);
                _dummy.scale.setScalar(ol.scale * (0.9 + (k % 2) * 0.25));
                _dummy.updateMatrix();
                fruitMesh.setMatrixAt(fIdx, _dummy.matrix);
                _color.setHex(k % 3 === 0 ? 0x6e8c33 : 0x282b1d);
                fruitMesh.setColorAt(fIdx, _color);
                fIdx++;
              }
            }

            addInst(baseTrunkMesh, false, true);
            addInst(branchMesh, false, false);
            addInst(crownMesh, true, true);
            addInst(fruitMesh, true, false, true);
          }

          const qProps = bucket.props;
          const bushes = qProps.filter((p) => p.kind === 'bush');
          const boulders = qProps.filter((p) => p.kind === 'boulder');
          const logs = qProps.filter((p) => p.kind === 'log');

          if (bushes.length > 0) {
            const bushMesh = new THREE.InstancedMesh(assets.bushGeo, assets.bushMat, bushes.length * 3);
            let idx = 0;
            const lobes = [
              { ox: 0, oy: 0.34, oz: 0, s: 1.0 },
              { ox: 0.34, oy: 0.26, oz: 0.18, s: 0.76 },
              { ox: -0.32, oy: 0.25, oz: -0.15, s: 0.72 },
            ];
            for (let bIdx = 0; bIdx < bushes.length; bIdx++) {
              const b = bushes[bIdx];
              const cosR = Math.cos(b.rotY);
              const sinR = Math.sin(b.rotY);
              for (let lIdx = 0; lIdx < lobes.length; lIdx++) {
                const lb = lobes[lIdx];
                const rx = lb.ox * cosR - lb.oz * sinR;
                const rz = lb.ox * sinR + lb.oz * cosR;
                _dummy.position.set(b.x + rx * b.scale, lb.oy * b.scale, b.z + rz * b.scale);
                _dummy.rotation.set(0, b.rotY, 0);
                _dummy.scale.set(lb.s * b.scale, lb.s * b.scale * 0.82, lb.s * b.scale);
                _dummy.updateMatrix();
                bushMesh.setMatrixAt(idx, _dummy.matrix);
                const shade = 0.85 + ((bIdx + idx) % 5) * 0.06;
                _color.setRGB(shade * 0.92, shade * 1.06, shade * 0.88);
                bushMesh.setColorAt(idx, _color);
                idx++;
              }
            }
            addInst(bushMesh, true, false, true);
          }

          if (boulders.length > 0) {
            const rockMesh = new THREE.InstancedMesh(assets.rockGeo, assets.rockMat, boulders.length);
            for (let rIdx = 0; rIdx < boulders.length; rIdx++) {
              const r = boulders[rIdx];
              _dummy.position.set(r.x, 0.36 * r.scale, r.z);
              _dummy.rotation.set(0.18 * (rIdx % 3), r.rotY, 0.12 * ((rIdx + 1) % 3));
              _dummy.scale.set(r.scale * 1.15, r.scale * 0.74, r.scale * 0.95);
              _dummy.updateMatrix();
              rockMesh.setMatrixAt(rIdx, _dummy.matrix);
              const shade = 0.84 + (rIdx % 4) * 0.07;
              _color.setRGB(shade * 0.96, shade * 1.02, shade * 0.94);
              rockMesh.setColorAt(rIdx, _color);
            }
            addInst(rockMesh, true, false);
          }

          if (logs.length > 0) {
            const logMesh = new THREE.InstancedMesh(assets.logGeo, assets.logMat, logs.length);
            for (let lIdx = 0; lIdx < logs.length; lIdx++) {
              const l = logs[lIdx];
              _dummy.position.set(l.x, 0.2 * l.scale, l.z);
              _dummy.rotation.set(0, l.rotY, 0);
              _dummy.scale.setScalar(l.scale);
              _dummy.updateMatrix();
              logMesh.setMatrixAt(lIdx, _dummy.matrix);
            }
            addInst(logMesh, false, false);
          }

          let currentLod: ChunkLodLevel = 0;
          let lastShadowOn = true;

          return {
            setLod: (lod: ChunkLodLevel, dSq: number, shadowActiveRadiusSq: number) => {
              const shadowOn = dSq <= shadowActiveRadiusSq;
              if (shadowOn !== lastShadowOn) {
                lastShadowOn = shadowOn;
                for (let i = 0; i < shadowCasters.length; i++) {
                  shadowCasters[i].castShadow = shadowOn;
                }
              }
              if (lod !== currentLod) {
                currentLod = lod;
                const showDetail = lod === 0;
                for (let i = 0; i < detailMeshes.length; i++) {
                  detailMeshes[i].visible = showDetail;
                }
              }
            },
            dispose: (resMem2) => {
              for (let i = 0; i < createdMeshes.length; i++) {
                createdMeshes[i].parent?.remove(createdMeshes[i]);
                createdMeshes[i].dispose();
              }
              for (let i = 0; i < retainedKeys.length; i++) {
                resMem2.release(retainedKeys[i]);
              }
            },
          };
        },
      });
    }
  }

  public dispose() {
    if (this.mem && this.sharedKeys.length > 0) {
      this.mem.releaseMany(this.sharedKeys);
      this.sharedKeys.length = 0;
    }
    this.disposables.forEach((d) => d.dispose());
    this.disposables.length = 0;
  }
}
