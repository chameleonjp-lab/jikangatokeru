import * as THREE from 'three/webgpu';
import { EAST_GATE_CONFIG, ZONE2_LAYOUT } from '../../core/constants';
import type { IZoneModule, TimeMeltSnapshot } from '../../core/types';
import {
  createMonolithPeelMaterial,
  createZone2FloorMaterial,
  evaluateZone2GreenIntensity,
  isPointInsideZone2Chasm,
  isPointOnZone2GreenBridge,
} from '../shaders/monolithPeelNode';

export interface Zone2Callbacks {
  onCore2Unlocked: () => void;
}

/**
 * Zone 2：色が剥がれ落ちるモノリス庭園（東エリア・Phase 3）。
 * - 原色モノリス群（北:青 #1B5BFF / 南:黄 #F5C400 / 西:遅れて剥離する赤 #E62E2D）＋額縁回廊
 * - 移動で色が剥離して床へ流出（Domain Warping）、青＋黄が混ざる uMeltTime2 = 4.0..11.5 に
 *   エメラルドグリーン (#00B87C) の発光石橋が浮上し対岸へ渡れる
 * - 過融解 (> 12.5) で赤が流入し濁り退色、石橋が沈下
 * - (86, 0) の時間核2（無色透明のプリズム柱）解放で虹色マーブリング永久定着
 */
export class Zone2Monolith implements IZoneModule {
  public readonly id = 2 as const;
  public readonly group = new THREE.Group();
  public readonly anchorPosition = new THREE.Vector3(
    ZONE2_LAYOUT.ANCHOR_X,
    0,
    ZONE2_LAYOUT.ANCHOR_Z
  );

  private readonly callbacks: Zone2Callbacks;
  private isSettled = false;
  private coreRippleTime = -1;

  private readonly uFloorSettled: { value: number };
  private readonly bridgeMesh: THREE.Mesh;
  private readonly bridgeMat: THREE.MeshStandardNodeMaterial;
  private readonly coreMesh: THREE.Mesh;
  private readonly coreRing: THREE.Mesh;
  private readonly coreRippleMesh: THREE.Mesh;

  private readonly debugGroup = new THREE.Group();
  private readonly debugBridgeFrame: THREE.LineSegments;

  constructor(callbacks: Zone2Callbacks) {
    this.callbacks = callbacks;

    // 1. マーブリング床マテリアル（入口庭園 x: 34..56 & 聖域 x: 74..94）
    const { material: floorMat, uSettled } = createZone2FloorMaterial();
    this.uFloorSettled = uSettled;

    const zSpan = ZONE2_LAYOUT.Z_MAX - ZONE2_LAYOUT.Z_MIN; // 48m
    const thickness = 1.2;

    const entranceFloor = new THREE.Mesh(new THREE.BoxGeometry(22, thickness, zSpan), floorMat);
    entranceFloor.position.set(45, -thickness * 0.5, 0);
    entranceFloor.receiveShadow = true;
    this.group.add(entranceFloor);

    const sanctuaryFloor = new THREE.Mesh(new THREE.BoxGeometry(20, thickness, zSpan), floorMat);
    sanctuaryFloor.position.set(84, -thickness * 0.5, 0);
    sanctuaryFloor.receiveShadow = true;
    this.group.add(sanctuaryFloor);

    // 白石膏の深溝底面 (x: 56..74)
    const chasmBottomMat = new THREE.MeshStandardNodeMaterial({
      color: 0xf7f7f5,
      roughness: 0.92,
    });
    const chasmBottom = new THREE.Mesh(new THREE.PlaneGeometry(18, zSpan), chasmBottomMat);
    chasmBottom.rotation.x = -Math.PI / 2;
    chasmBottom.position.set(65, -3.6, 0);
    chasmBottom.receiveShadow = true;
    this.group.add(chasmBottom);

    // 2. 緑の発光石橋 (x: 56..74, z: -4..4)
    this.bridgeMat = new THREE.MeshStandardNodeMaterial({
      color: 0x00b87c,
      roughness: 0.18,
      metalness: 0.12,
      emissive: new THREE.Color(0x00b87c),
      emissiveIntensity: 0.65,
    });
    this.bridgeMesh = new THREE.Mesh(
      new THREE.BoxGeometry(18.2, 0.5, ZONE2_LAYOUT.BRIDGE_Z_HALF * 2),
      this.bridgeMat
    );
    this.bridgeMesh.position.set(65, -3.4, 0);
    this.bridgeMesh.receiveShadow = true;
    this.group.add(this.bridgeMesh);

    // 3. 原色モノリス群＋額縁回廊
    this.buildMonolithsAndFrames();

    // 4. 時間核 2：無色透明のプリズム柱 (86, 0)
    const coreGroup = new THREE.Group();
    coreGroup.position.set(ZONE2_LAYOUT.CORE_X, 0, ZONE2_LAYOUT.CORE_Z);

    const pedMat = new THREE.MeshStandardNodeMaterial({
      color: 0xf7f7f5,
      roughness: 0.85,
    });
    const ped = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.5, 0.28, 6), pedMat);
    ped.position.y = 0.14;
    ped.receiveShadow = true;
    coreGroup.add(ped);

    const prismGeo = new THREE.CylinderGeometry(0.62, 0.62, 2.5, 3);
    const prismMat = new THREE.MeshPhysicalNodeMaterial({
      color: 0xffffff,
      roughness: 0.05,
      metalness: 0.1,
      transparent: true,
      opacity: 0.78,
      clearcoat: 1.0,
      emissive: new THREE.Color(0xe6f8ff),
      emissiveIntensity: 0.9,
      flatShading: true,
    });
    this.coreMesh = new THREE.Mesh(prismGeo, prismMat);
    this.coreMesh.position.y = 2.0;
    this.coreMesh.castShadow = true;
    coreGroup.add(this.coreMesh);

    const ringGeo = new THREE.TorusGeometry(1.32, 0.024, 10, 48);
    const ringMat = new THREE.MeshStandardNodeMaterial({
      color: 0x00b87c,
      emissive: new THREE.Color(0x00b87c),
      emissiveIntensity: 0.85,
      roughness: 0.2,
    });
    this.coreRing = new THREE.Mesh(ringGeo, ringMat);
    this.coreRing.position.y = 2.0;
    this.coreRing.rotation.x = Math.PI * 0.35;
    coreGroup.add(this.coreRing);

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

    // 5. デバッグオーバーレイ
    const chasmBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(18, 0.16, zSpan)),
      new THREE.LineBasicMaterial({ color: 0xff3b30 })
    );
    chasmBox.position.set(65, 0.15, 0);
    this.debugGroup.add(chasmBox);

    this.debugBridgeFrame = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(18, 0.2, ZONE2_LAYOUT.BRIDGE_Z_HALF * 2)),
      new THREE.LineBasicMaterial({ color: 0xffcc00 })
    );
    this.debugBridgeFrame.position.set(65, 0.2, 0);
    this.debugGroup.add(this.debugBridgeFrame);
    this.debugGroup.visible = false;
    this.group.add(this.debugGroup);
  }

  private buildMonolithsAndFrames(): void {
    const plasterMat = new THREE.MeshStandardNodeMaterial({
      color: 0xf7f7f5,
      roughness: 0.9,
    });

    // 北側：青モノリス群 (#1B5BFF)
    const blueSpecs: Array<[number, number, number, number, number]> = [
      [48, -14, 3.2, 11.5, 1.4],
      [60, -16, 3.8, 14.0, 1.6],
      [71, -15, 3.4, 12.5, 1.5],
      [82, -14, 3.0, 10.5, 1.4],
    ];
    for (const [x, z, w, h, d] of blueSpecs) {
      const geo = new THREE.BoxGeometry(w, h, d, 4, 20, 2);
      const mat = createMonolithPeelMaterial(0x1b5bff, h, 0.0);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, h * 0.5, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    // 南側：黄モノリス群 (#F5C400)
    const yellowSpecs: Array<[number, number, number, number, number]> = [
      [48, 14, 3.2, 11.5, 1.4],
      [60, 16, 3.8, 14.0, 1.6],
      [71, 15, 3.4, 12.5, 1.5],
      [82, 14, 3.0, 10.5, 1.4],
    ];
    for (const [x, z, w, h, d] of yellowSpecs) {
      const geo = new THREE.BoxGeometry(w, h, d, 4, 20, 2);
      const mat = createMonolithPeelMaterial(0xf5c400, h, 0.0);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, h * 0.5, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    // 西側（入口左右）：遅れて剥離し過融解で流入する赤モノリス群 (#E62E2D, delay = 4.5s)
    const redSpecs: Array<[number, number, number, number, number]> = [
      [40, -13, 2.2, 13.0, 4.2],
      [40, 13, 2.2, 13.0, 4.2],
    ];
    for (const [x, z, w, h, d] of redSpecs) {
      const geo = new THREE.BoxGeometry(w, h, d, 2, 20, 4);
      const mat = createMonolithPeelMaterial(0xe62e2d, h, 4.5);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, h * 0.5, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    // 外周美術館壁＆額縁フレーム（北・南・東）
    const northWall = new THREE.Mesh(new THREE.BoxGeometry(60, 9.5, 1.4), plasterMat);
    northWall.position.set(64, 4.75, -24.0);
    northWall.receiveShadow = true;
    const southWall = new THREE.Mesh(new THREE.BoxGeometry(60, 9.5, 1.4), plasterMat);
    southWall.position.set(64, 4.75, 24.0);
    southWall.receiveShadow = true;
    const eastWall = new THREE.Mesh(new THREE.BoxGeometry(1.4, 9.5, 48), plasterMat);
    eastWall.position.set(94.0, 4.75, 0);
    eastWall.receiveShadow = true;
    this.group.add(northWall, southWall, eastWall);

    // 壁面額縁（InstancedMesh で軽量描画）
    const frameGeo = new THREE.BoxGeometry(5.5, 4.2, 0.4);
    const frameMat = new THREE.MeshStandardNodeMaterial({ color: 0x222028, roughness: 0.4 });
    const frameCoords: Array<[number, number]> = [
      [46, -23.1], [64, -23.1], [82, -23.1],
      [46, 23.1], [64, 23.1], [82, 23.1],
    ];
    const frameInst = new THREE.InstancedMesh(frameGeo, frameMat, frameCoords.length);
    const dummy = new THREE.Object3D();
    frameCoords.forEach(([x, z], idx) => {
      dummy.position.set(x, 4.8, z);
      dummy.updateMatrix();
      frameInst.setMatrixAt(idx, dummy.matrix);
    });
    frameInst.instanceMatrix.needsUpdate = true;
    this.group.add(frameInst);
  }

  public setSettled(settled: boolean): void {
    this.isSettled = settled;
    this.uFloorSettled.value = settled ? 1.0 : 0.0;
  }

  public setDebugOverlayVisible(visible: boolean): void {
    this.debugGroup.visible = visible;
  }

  public isStrandedInChasm(pos: THREE.Vector3, meltTime2: number): boolean {
    if (this.isSettled) return false;
    if (!isPointInsideZone2Chasm(pos.x, pos.z)) return false;
    return !isPointOnZone2GreenBridge(pos.x, pos.z, meltTime2, false);
  }

  public update(dt: number, state: Readonly<TimeMeltSnapshot>): void {
    const melt2 = state.meltTimes[2];
    const green = evaluateZone2GreenIntensity(melt2, this.isSettled);
    const isBridgeUp = green > ZONE2_LAYOUT.GREEN_THRESHOLD;

    // 発光石橋の浮上／沈下
    const targetY = isBridgeUp ? -0.25 : -3.4;
    this.bridgeMesh.position.y += (targetY - this.bridgeMesh.position.y) * Math.min(1, dt * 8.0);
    this.bridgeMat.emissiveIntensity = isBridgeUp ? 0.55 + green * 0.55 : 0.05;

    if (this.debugGroup.visible) {
      (this.debugBridgeFrame.material as THREE.LineBasicMaterial).color.setHex(
        isBridgeUp ? 0x00e676 : 0xffcc00
      );
    }

    // 時間核2の回転（静止時は凍結）
    if (state.velocity > 0) {
      this.coreMesh.rotation.y += dt * (0.9 + state.velocity * 1.4);
      this.coreRing.rotation.z -= dt * (1.1 + state.velocity * 1.8);
    }

    // 時間核2 接触判定 (86, 0)
    if (!this.isSettled) {
      const dist = Math.hypot(
        state.playerPos.x - ZONE2_LAYOUT.CORE_X,
        state.playerPos.z - ZONE2_LAYOUT.CORE_Z
      );
      if (dist <= ZONE2_LAYOUT.CORE_RADIUS) {
        this.setSettled(true);
        this.coreRippleTime = 0;
        this.coreRippleMesh.visible = true;
        this.callbacks.onCore2Unlocked();
      }
    }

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

    out.x = Math.min(ZONE2_LAYOUT.PLAYABLE_X_MAX, out.x);
    if (out.x < ZONE2_LAYOUT.PLAYABLE_X_MIN && Math.abs(out.z) > EAST_GATE_CONFIG.Z_HALF_WIDTH) {
      out.x = ZONE2_LAYOUT.PLAYABLE_X_MIN;
    }
    out.z = Math.max(-ZONE2_LAYOUT.PLAYABLE_Z_HALF, Math.min(ZONE2_LAYOUT.PLAYABLE_Z_HALF, out.z));

    const melt2 = state.meltTimes[2];
    const walkable = (x: number, z: number) =>
      isPointOnZone2GreenBridge(x, z, melt2, this.isSettled);

    if (!walkable(out.x, out.z)) {
      if (walkable(out.x, currentPos.z)) {
        out.z = currentPos.z;
      } else if (walkable(currentPos.x, out.z)) {
        out.x = currentPos.x;
      } else {
        out.x = currentPos.x;
        out.z = currentPos.z;
      }
    }

    return out;
  }

  public onZoneReset(): void {
    this.bridgeMesh.position.y = -3.4;
  }

  public dispose(): void {
    this.group.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh ||
        obj instanceof THREE.InstancedMesh ||
        obj instanceof THREE.LineSegments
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
