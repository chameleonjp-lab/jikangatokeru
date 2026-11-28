import * as THREE from 'three/webgpu';
import { PHYSICS } from '../core/constants';
import type { TimeMeltSnapshot } from '../core/types';

/**
 * 「絶対に溶けない核（観測者）」アバター（設計書 04・05・07・08 完全版）。
 * - 純白の正八面体＋極細漆黒エッジ＋2本ジャイロリング＋真円接地影
 * - Zone 4 越境時: Emissive 0.15 -> 0.85 ブースト＆足元の白リング光が鮮明発光
 * - エンディング 0.0..0.5s: 3つの公転サテライトが最終特異点へ収束・吸入される演出対応
 */
export class PlayerCore {
  public readonly root = new THREE.Group();
  private readonly bodyPivot = new THREE.Group();
  private readonly coreMat: THREE.MeshStandardNodeMaterial;
  private readonly ringOuter: THREE.Mesh;
  private readonly ringInner: THREE.Mesh;
  private readonly dropShadowMat: THREE.MeshBasicMaterial;
  private readonly shadowRimMat: THREE.MeshBasicMaterial;
  private readonly satellites: THREE.Mesh[] = [];

  private readonly trailMeshes: THREE.Mesh[] = [];
  private readonly trailPositions: THREE.Vector3[] = [];
  private trailTimer = 0;

  private floatPhase = 0;
  private gyroAngle = 0;
  private orbitAngle = 0;
  private satelliteAbsorbT = 0; // 0 = 通常公転, 0..1 = 最終特異点へ収束吸入

  constructor() {
    const octGeo = new THREE.OctahedronGeometry(PHYSICS.CORE_RADIUS, 0);
    this.coreMat = new THREE.MeshStandardNodeMaterial({
      color: 0xffffff,
      roughness: 0.25,
      metalness: 0.05,
      flatShading: true,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.15,
    });
    const coreMesh = new THREE.Mesh(octGeo, this.coreMat);
    coreMesh.scale.set(0.88, 1.48, 0.88);
    coreMesh.castShadow = true;
    this.bodyPivot.add(coreMesh);

    const edgesGeo = new THREE.EdgesGeometry(octGeo);
    const edgesMat = new THREE.LineBasicMaterial({ color: 0x0c0b10 });
    const edgesLine = new THREE.LineSegments(edgesGeo, edgesMat);
    edgesLine.scale.copy(coreMesh.scale).multiplyScalar(1.008);
    this.bodyPivot.add(edgesLine);

    const ringMat = new THREE.MeshStandardNodeMaterial({
      color: 0x0c0b10,
      roughness: 0.2,
      metalness: 0.85,
    });

    this.ringOuter = new THREE.Mesh(new THREE.TorusGeometry(0.76, 0.016, 10, 48), ringMat);
    this.ringOuter.rotation.set(Math.PI * 0.34, 0.2, 0.4);
    this.bodyPivot.add(this.ringOuter);

    this.ringInner = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.012, 10, 40), ringMat);
    this.ringInner.rotation.set(-Math.PI * 0.38, 0.7, -0.3);
    this.bodyPivot.add(this.ringInner);

    this.bodyPivot.position.y = PHYSICS.CORE_FLOAT_HEIGHT;
    this.root.add(this.bodyPivot);

    // 真下の硬質な接地影（Zone 4 では白リング光へ切り替わり視認性100%担保）
    const shadowGeo = new THREE.CircleGeometry(0.46, 32);
    shadowGeo.rotateX(-Math.PI / 2);
    this.dropShadowMat = new THREE.MeshBasicMaterial({
      color: 0x0c0b10,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    const dropShadow = new THREE.Mesh(shadowGeo, this.dropShadowMat);
    dropShadow.position.y = 0.025;
    this.root.add(dropShadow);

    const shadowRimGeo = new THREE.RingGeometry(0.46, 0.53, 32);
    shadowRimGeo.rotateX(-Math.PI / 2);
    this.shadowRimMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const shadowRim = new THREE.Mesh(shadowRimGeo, this.shadowRimMat);
    shadowRim.position.y = 0.028;
    this.root.add(shadowRim);

    // 公転サテライト（Zone 1: 水銀銀 / Zone 2: プリズム白 / Zone 3: 残照アンバー）
    const satColors = [0xd4dde8, 0xffffff, 0xffb35c];
    const satGeo = new THREE.OctahedronGeometry(0.11, 0);
    for (let i = 0; i < 3; i++) {
      const satMat = new THREE.MeshStandardNodeMaterial({
        color: satColors[i],
        roughness: i === 0 ? 0.08 : 0.2,
        metalness: i === 0 ? 0.95 : 0.2,
        emissive: new THREE.Color(satColors[i]),
        emissiveIntensity: 0.45,
        flatShading: true,
      });
      const sat = new THREE.Mesh(satGeo, satMat);
      sat.visible = false;
      this.satellites.push(sat);
      this.bodyPivot.add(sat);
    }

    const trailGeo = new THREE.OctahedronGeometry(PHYSICS.CORE_RADIUS * 0.82, 0);
    for (let i = 0; i < 3; i++) {
      const tMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        wireframe: true,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(trailGeo, tMat);
      mesh.scale.set(0.88, 1.48, 0.88);
      mesh.visible = false;
      this.trailMeshes.push(mesh);
      this.trailPositions.push(new THREE.Vector3(0, PHYSICS.CORE_FLOAT_HEIGHT, 22));
    }
  }

  public attachTrailsToScene(scene: THREE.Scene): void {
    for (const m of this.trailMeshes) scene.add(m);
  }

  public setSatelliteAbsorbProgress(t: number): void {
    this.satelliteAbsorbT = Math.max(0, Math.min(1, t));
  }

  public update(dt: number, state: Readonly<TimeMeltSnapshot>, sinkOffset = 0): void {
    this.root.position.set(state.playerPos.x, 0, state.playerPos.z);

    const v = state.velocity;
    const f = state.flow;
    const z4 = state.zoneWeights[4];

    if (v > 0 || (this.satelliteAbsorbT > 0 && this.satelliteAbsorbT < 1)) {
      const speedMult = v > 0 ? v : 1.0;
      this.floatPhase += dt * (2.6 + 2.4 * speedMult);
      this.gyroAngle += dt * (1.8 + 7.2 * speedMult);
      this.orbitAngle += dt * (1.2 + 2.6 * speedMult + this.satelliteAbsorbT * 10.0);

      if (v > 0) {
        const yaw = Math.atan2(state.playerDir.x, state.playerDir.z);
        this.bodyPivot.rotation.set(0, yaw, 0);
        this.bodyPivot.rotateX((12 * Math.PI * v) / 180);

        this.trailTimer += dt;
        if (this.trailTimer >= 0.055) {
          this.trailTimer = 0;
          for (let i = this.trailPositions.length - 1; i > 0; i--) {
            this.trailPositions[i].copy(this.trailPositions[i - 1]);
          }
          this.trailPositions[0].set(state.playerPos.x, this.bodyPivot.position.y, state.playerPos.z);
        }
      }
    }

    const bob = Math.sin(this.floatPhase) * 0.09;
    this.bodyPivot.position.y = Math.max(0.15, PHYSICS.CORE_FLOAT_HEIGHT + bob - sinkOffset);

    this.ringOuter.rotation.z = 0.4 + this.gyroAngle;
    this.ringOuter.rotation.y = 0.2 + this.gyroAngle * 0.45;
    this.ringInner.rotation.x = -Math.PI * 0.38 - this.gyroAngle * 1.35;
    this.ringInner.rotation.z = -0.3 + this.gyroAngle * 0.65;

    // 04仕様 1-2: Zone 4 越境時 Emissive 0.15 -> 0.85 ブースト & 白リング光強調
    this.coreMat.emissiveIntensity = 0.15 + f * 0.55 + z4 * 0.7;
    this.dropShadowMat.opacity = 0.78 * (1.0 - z4 * 0.85);
    this.shadowRimMat.opacity = 0.55 + z4 * 0.45;

    // 公転サテライト（エンディング時は 0..0.5s で中心へ収束吸入）
    const orbitRadius = 1.05 * (1.0 - this.satelliteAbsorbT);
    const satScale = 1.0 - this.satelliteAbsorbT;
    for (let i = 0; i < this.satellites.length; i++) {
      const sat = this.satellites[i];
      sat.visible = i < state.unlockedCores && satScale > 0.02;
      if (sat.visible) {
        const angle = this.orbitAngle + (i * Math.PI * 2) / 3;
        sat.position.set(
          Math.cos(angle) * orbitRadius,
          Math.sin(angle * 1.3) * 0.22 * (1.0 - this.satelliteAbsorbT) + this.satelliteAbsorbT * 1.5,
          Math.sin(angle) * orbitRadius
        );
        sat.scale.setScalar(satScale);
      }
    }

    for (let i = 0; i < this.trailMeshes.length; i++) {
      const mesh = this.trailMeshes[i];
      const mat = mesh.material as THREE.MeshBasicMaterial;
      if (f > 0.25) {
        mesh.visible = true;
        mesh.position.copy(this.trailPositions[i]);
        mat.opacity = ((f - 0.25) / 0.75) * (0.36 - i * 0.1);
      } else {
        mesh.visible = false;
      }
    }
  }

  public resetVisualPose(pos: THREE.Vector3): void {
    this.floatPhase = 0;
    this.bodyPivot.rotation.set(0, 0, 0);
    this.bodyPivot.position.y = PHYSICS.CORE_FLOAT_HEIGHT;
    this.root.position.set(pos.x, 0, pos.z);
    for (const tp of this.trailPositions) tp.set(pos.x, PHYSICS.CORE_FLOAT_HEIGHT, pos.z);
    for (const tm of this.trailMeshes) tm.visible = false;
  }

  public dispose(): void {
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
    for (const tm of this.trailMeshes) {
      tm.geometry.dispose();
      (tm.material as THREE.Material).dispose();
    }
  }
}
