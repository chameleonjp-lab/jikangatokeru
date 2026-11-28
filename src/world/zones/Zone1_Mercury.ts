import * as THREE from 'three/webgpu';
import { WEST_GATE_CONFIG, ZONE1_LAYOUT } from '../../core/constants';
import type { IZoneModule, TimeMeltSnapshot } from '../../core/types';
import {
  ZONE1_MERCURY_SPECS,
  checkMercuryCollision,
  createMercuryMorphMaterial,
  createZone1MarbleMaterial,
  getZone1MercuryBlobs,
  isPointInsideZone1Chasm,
} from '../shaders/mercuryMorphNode';

export interface Zone1Callbacks {
  onCore1Unlocked: () => void;
}

interface MercuryEntity {
  readonly mesh: THREE.Mesh;
  readonly uMorph: { value: number };
}

/**
 * Zone 1：重力のない「水銀の部屋」（西エリア・Phase 2）。
 * - 3枚の冷たい白大理石プラットフォームと2箇所の底なし鏡面空間（幅10m×2）
 * - 8基の鏡面家具・柱が移動に連動して頂点球体化し、浮遊・合体して鏡面ブリッジを形成
 * - (-86, 0) の時間核1（正十二面体の鏡面結晶）解放で永久定着＆Zone 0へ水銀の細流が流入
 */
export class Zone1Mercury implements IZoneModule {
  public readonly id = 1 as const;
  public readonly group = new THREE.Group();
  public readonly anchorPosition = new THREE.Vector3(
    ZONE1_LAYOUT.ANCHOR_X,
    0,
    ZONE1_LAYOUT.ANCHOR_Z
  );

  private readonly callbacks: Zone1Callbacks;
  private isSettled = false;
  private coreRippleTime = -1;

  private readonly mercuryEntities: MercuryEntity[] = [];
  private readonly coreMesh: THREE.Mesh;
  private readonly coreOuterRing: THREE.Mesh;
  private readonly coreRippleMesh: THREE.Mesh;

  // デバッグオーバーレイ（裂け目枠＋水銀足場円）
  private readonly debugGroup = new THREE.Group();
  private readonly debugBlobRings: THREE.LineLoop[] = [];

  constructor(callbacks: Zone1Callbacks) {
    this.callbacks = callbacks;

    const marbleMat = createZone1MarbleMaterial();
    const trimMarbleMat = new THREE.MeshStandardNodeMaterial({
      color: 0xdce4ed,
      roughness: 0.24,
      metalness: 0.14,
    });

    // 1. 3枚の冷たい白大理石プラットフォーム（y = 0.0 歩行基準面統一）
    this.buildPlatforms(marbleMat, trimMarbleMat);

    // 2. 2箇所の底なし鏡面空間（Chasm 1: -58..-48, Chasm 2: -76..-66）
    this.buildMirrorChasms();

    // 3. 天井のない古典的書斎・回廊列柱（InstancedMesh）
    this.buildColonnade(trimMarbleMat);

    // 4. 8基の頂点球体化クローム家具・柱
    this.buildMercuryFurniture();

    // 5. 時間核 1：正十二面体の鏡面結晶 (-86, 0)
    const coreGroup = new THREE.Group();
    coreGroup.position.set(ZONE1_LAYOUT.CORE_X, 0, ZONE1_LAYOUT.CORE_Z);

    const pedGeo = new THREE.CylinderGeometry(1.3, 1.55, 0.26, 8);
    const ped = new THREE.Mesh(pedGeo, trimMarbleMat);
    ped.position.y = 0.13;
    ped.receiveShadow = true;
    coreGroup.add(ped);

    const coreGeo = new THREE.DodecahedronGeometry(0.82, 0);
    const coreMat = new THREE.MeshPhysicalNodeMaterial({
      color: 0xe6f0fa,
      metalness: 1.0,
      roughness: 0.03,
      emissive: new THREE.Color(0xc8e4ff),
      emissiveIntensity: 0.85,
      flatShading: true,
      envMapIntensity: 1.8,
    });
    this.coreMesh = new THREE.Mesh(coreGeo, coreMat);
    this.coreMesh.position.y = 1.85;
    this.coreMesh.castShadow = true;
    coreGroup.add(this.coreMesh);

    const ringGeo = new THREE.TorusGeometry(1.38, 0.025, 10, 48);
    const ringMat = new THREE.MeshPhysicalNodeMaterial({
      color: 0xd4dde8,
      metalness: 1.0,
      roughness: 0.04,
      envMapIntensity: 1.8,
    });
    this.coreOuterRing = new THREE.Mesh(ringGeo, ringMat);
    this.coreOuterRing.position.y = 1.85;
    this.coreOuterRing.rotation.x = Math.PI * 0.36;
    coreGroup.add(this.coreOuterRing);

    const rippleGeo = new THREE.RingGeometry(0.85, 1.0, 48);
    rippleGeo.rotateX(-Math.PI / 2);
    const rippleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.coreRippleMesh = new THREE.Mesh(rippleGeo, rippleMat);
    this.coreRippleMesh.position.y = 0.06;
    this.coreRippleMesh.visible = false;
    coreGroup.add(this.coreRippleMesh);

    this.group.add(coreGroup);

    // 6. デバッグオーバーレイ
    this.buildDebugOverlay();
    this.debugGroup.visible = false;
    this.group.add(this.debugGroup);

    // 初期配置同期
    this.syncMercuryBlobs(0.0);
  }

  private buildPlatforms(
    marbleMat: THREE.MeshStandardNodeMaterial,
    trimMat: THREE.MeshStandardNodeMaterial
  ): void {
    const zSpan = ZONE1_LAYOUT.Z_MAX - ZONE1_LAYOUT.Z_MIN; // 48m
    const thickness = 1.2;

    const specs: Array<{ xMin: number; xMax: number }> = [
      { xMin: -48, xMax: -34 }, // 入口側 (14m)
      { xMin: -66, xMax: -58 }, // 中央島 (8m)
      { xMin: -94, xMax: -76 }, // 奥の高台・聖域 (18m)
    ];

    for (const s of specs) {
      const w = s.xMax - s.xMin;
      const cx = (s.xMin + s.xMax) * 0.5;
      const geo = new THREE.BoxGeometry(w, thickness, zSpan);
      const mesh = new THREE.Mesh(geo, marbleMat);
      mesh.position.set(cx, -thickness * 0.5, 0);
      mesh.receiveShadow = true;
      this.group.add(mesh);

      // 裂け目に面したエッジに極細のクローム見切り縁
      const edgeMat = trimMat;
      if (s.xMin > -94) {
        const edge = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, zSpan), edgeMat);
        edge.position.set(s.xMin + 0.09, 0.01, 0);
        this.group.add(edge);
      }
      if (s.xMax < -34) {
        const edge = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, zSpan), edgeMat);
        edge.position.set(s.xMax - 0.09, 0.01, 0);
        this.group.add(edge);
      }
    }
  }

  private buildMirrorChasms(): void {
    const zSpan = ZONE1_LAYOUT.Z_MAX - ZONE1_LAYOUT.Z_MIN;
    const mirrorVoidMat = new THREE.MeshPhysicalNodeMaterial({
      color: 0x1c2636,
      metalness: 0.92,
      roughness: 0.06,
      envMapIntensity: 1.4,
    });

    const chasms = [
      { xMin: ZONE1_LAYOUT.CHASM1_X_MIN, xMax: ZONE1_LAYOUT.CHASM1_X_MAX },
      { xMin: ZONE1_LAYOUT.CHASM2_X_MIN, xMax: ZONE1_LAYOUT.CHASM2_X_MAX },
    ];

    for (const c of chasms) {
      const w = c.xMax - c.xMin;
      const cx = (c.xMin + c.xMax) * 0.5;
      // 視覚的に底なしの深い鏡面淵を表現（y = -3.8m）
      const planeGeo = new THREE.PlaneGeometry(w, zSpan);
      planeGeo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(planeGeo, mirrorVoidMat);
      mesh.position.set(cx, -3.8, 0);
      this.group.add(mesh);
    }
  }

  private buildColonnade(trimMat: THREE.MeshStandardNodeMaterial): void {
    const colPositions: Array<[number, number]> = [];
    // 南北の回廊列柱 (z = ±23.5)
    for (let x = -92; x <= -36; x += 6) {
      colPositions.push([x, -23.5], [x, 23.5]);
    }
    // 西奥壁列柱 (x = -93.5)
    for (let z = -20; z <= 20; z += 5) {
      colPositions.push([-93.5, z]);
    }
    // 東側境界列柱 (x = -34.5, 西門開口 z: -5..5 を除く)
    for (let z = -20; z <= 20; z += 5) {
      if (Math.abs(z) > WEST_GATE_CONFIG.ARCH_Z_HALF + 0.5) {
        colPositions.push([-34.5, z]);
      }
    }

    const colGeo = new THREE.CylinderGeometry(0.42, 0.5, 13.0, 12);
    const colInst = new THREE.InstancedMesh(colGeo, trimMat, colPositions.length);
    colInst.castShadow = true;
    colInst.receiveShadow = true;

    const dummy = new THREE.Object3D();
    colPositions.forEach(([x, z], idx) => {
      dummy.position.set(x, 6.5, z);
      dummy.updateMatrix();
      colInst.setMatrixAt(idx, dummy.matrix);
    });
    colInst.instanceMatrix.needsUpdate = true;
    this.group.add(colInst);

    // 上部の長い大理石梁（南北・西奥）
    const northBeam = new THREE.Mesh(new THREE.BoxGeometry(60, 1.4, 1.5), trimMat);
    northBeam.position.set(-64, 13.7, -23.5);
    const southBeam = new THREE.Mesh(new THREE.BoxGeometry(60, 1.4, 1.5), trimMat);
    southBeam.position.set(-64, 13.7, 23.5);
    const westBeam = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.4, 48), trimMat);
    westBeam.position.set(-93.5, 13.7, 0);
    this.group.add(northBeam, southBeam, westBeam);
  }

  private buildMercuryFurniture(): void {
    // 家具種別ごとに頂点分割の十分なジオメトリを用意（球体モーフィングが滑らかに決まる）
    const tableGeo = new THREE.BoxGeometry(2.6, 0.9, 1.4, 12, 6, 8);
    const chairGeo = new THREE.BoxGeometry(1.1, 1.6, 1.1, 8, 10, 8);
    const columnGeo = new THREE.CylinderGeometry(0.55, 0.65, 3.2, 16, 12);
    const pedestalGeo = new THREE.CylinderGeometry(0.95, 1.15, 1.5, 16, 8);

    const geoByKind = {
      table: tableGeo,
      chair: chairGeo,
      column: columnGeo,
      pedestal: pedestalGeo,
    };

    for (const spec of ZONE1_MERCURY_SPECS) {
      const { material, uMorph } = createMercuryMorphMaterial(spec.rBridge * 0.96);
      const mesh = new THREE.Mesh(geoByKind[spec.kind], material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);

      this.mercuryEntities.push({
        mesh,
        uMorph,
      });
    }
  }

  private buildDebugOverlay(): void {
    const zSpan = ZONE1_LAYOUT.Z_MAX - ZONE1_LAYOUT.Z_MIN;
    const redMat = new THREE.LineBasicMaterial({ color: 0xff3b30 });
    for (const [xMin, xMax] of [
      [ZONE1_LAYOUT.CHASM1_X_MIN, ZONE1_LAYOUT.CHASM1_X_MAX],
      [ZONE1_LAYOUT.CHASM2_X_MIN, ZONE1_LAYOUT.CHASM2_X_MAX],
    ]) {
      const w = xMax - xMin;
      const box = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(w, 0.16, zSpan)),
        redMat
      );
      box.position.set((xMin + xMax) * 0.5, 0.14, 0);
      this.debugGroup.add(box);
    }

    // 各水銀塊の水平判定円（緑=通行可能高さ、黄=浮上/待機中）
    const segs = 32;
    const pts: number[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(Math.cos(a), 0.16, Math.sin(a));
    }
    const unitCircleGeo = new THREE.BufferGeometry();
    unitCircleGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));

    for (let i = 0; i < ZONE1_MERCURY_SPECS.length; i++) {
      const mat = new THREE.LineBasicMaterial({ color: 0xffcc00 });
      const loop = new THREE.LineLoop(unitCircleGeo, mat);
      this.debugGroup.add(loop);
      this.debugBlobRings.push(loop);
    }
  }

  public setDebugOverlayVisible(visible: boolean): void {
    this.debugGroup.visible = visible;
  }

  public setSettled(settled: boolean): void {
    this.isSettled = settled;
  }

  private syncMercuryBlobs(meltTime1: number): void {
    const blobs = getZone1MercuryBlobs(meltTime1, this.isSettled);
    for (let i = 0; i < blobs.length; i++) {
      const b = blobs[i];
      const ent = this.mercuryEntities[i];
      ent.mesh.position.set(b.cx, b.cy, b.cz);
      ent.uMorph.value = b.morphFactor;

      if (this.debugGroup.visible) {
        const ring = this.debugBlobRings[i];
        ring.position.set(b.cx, 0, b.cz);
        ring.scale.set(b.r, 1, b.r);
        const mat = ring.material as THREE.LineBasicMaterial;
        mat.color.setHex(Math.abs(b.cy) <= 0.6 ? 0x00e676 : 0xffcc00);
      }
    }
  }

  public isStrandedInChasm(pos: THREE.Vector3, meltTime1: number): boolean {
    if (this.isSettled) return false;
    if (!isPointInsideZone1Chasm(pos.x, pos.z)) return false;
    return !checkMercuryCollision(pos.x, pos.z, meltTime1, false);
  }

  public update(dt: number, state: Readonly<TimeMeltSnapshot>): void {
    const melt1 = state.meltTimes[1];
    this.syncMercuryBlobs(melt1);

    // 時間核1の回転（静止時は凍結）
    if (state.velocity > 0) {
      this.coreMesh.rotation.y += dt * (0.85 + state.velocity * 1.4);
      this.coreMesh.rotation.x += dt * (0.35 + state.velocity * 0.6);
      this.coreOuterRing.rotation.z -= dt * (1.1 + state.velocity * 1.8);
    }

    // 時間核1 接触判定 (-86, 0) 半径 2.2m
    if (!this.isSettled) {
      const distCore = Math.hypot(
        state.playerPos.x - ZONE1_LAYOUT.CORE_X,
        state.playerPos.z - ZONE1_LAYOUT.CORE_Z
      );
      if (distCore <= ZONE1_LAYOUT.CORE_RADIUS) {
        this.isSettled = true;
        this.coreRippleTime = 0;
        this.coreRippleMesh.visible = true;
        this.callbacks.onCore1Unlocked();
      }
    }

    // 解放時の白い光波紋リング演出（2.2秒）
    if (this.coreRippleTime >= 0) {
      this.coreRippleTime += dt;
      const t = Math.min(1.0, this.coreRippleTime / 2.2);
      const s = 1.0 + t * 20.0;
      this.coreRippleMesh.scale.set(s, 1, s);
      (this.coreRippleMesh.material as THREE.MeshBasicMaterial).opacity = (1.0 - t) * 0.9;
      if (t >= 1.0) {
        this.coreRippleTime = -1;
        this.coreRippleMesh.visible = false;
      }
    }
  }

  public resolveMovement(
    currentPos: THREE.Vector3,
    nextPos: THREE.Vector3,
    state: Readonly<TimeMeltSnapshot>
  ): THREE.Vector3 {
    const out = nextPos.clone();

    // 外周クランプ（西奥 -92.5, 南北 ±22.5, 東端は西門開口 z: -4.5..4.5 のみ通過可）
    out.x = Math.max(ZONE1_LAYOUT.PLAYABLE_X_MIN, out.x);
    if (out.x > ZONE1_LAYOUT.PLAYABLE_X_MAX && Math.abs(out.z) > WEST_GATE_CONFIG.Z_HALF_WIDTH) {
      out.x = ZONE1_LAYOUT.PLAYABLE_X_MAX;
    }
    out.z = Math.max(-ZONE1_LAYOUT.PLAYABLE_Z_HALF, Math.min(ZONE1_LAYOUT.PLAYABLE_Z_HALF, out.z));

    const melt1 = state.meltTimes[1];
    const isWalkable = (x: number, z: number): boolean => {
      if (!isPointInsideZone1Chasm(x, z)) return true;
      return checkMercuryCollision(x, z, melt1, this.isSettled);
    };

    if (!isWalkable(out.x, out.z)) {
      if (isWalkable(out.x, currentPos.z)) {
        out.z = currentPos.z;
      } else if (isWalkable(currentPos.x, out.z)) {
        out.x = currentPos.x;
      } else {
        out.x = currentPos.x;
        out.z = currentPos.z;
      }
    }

    return out;
  }

  public onZoneReset(): void {
    this.syncMercuryBlobs(0.0);
  }

  public dispose(): void {
    this.group.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh ||
        obj instanceof THREE.InstancedMesh ||
        obj instanceof THREE.LineSegments ||
        obj instanceof THREE.LineLoop
      ) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
  }
}
