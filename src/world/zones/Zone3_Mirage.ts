import * as THREE from 'three/webgpu';
import { SOUTH_GATE_CONFIG, ZONE3_LAYOUT } from '../../core/constants';
import type { IZoneModule, TimeMeltSnapshot } from '../../core/types';
import {
  createZone3SaltLakeMaterial,
  getZone3ViaductSegments,
  isPointWalkableInZone3,
} from '../shaders/mirageHeatNode';

export interface Zone3Callbacks {
  onCore3Unlocked: () => void;
}

/**
 * Zone 3：逃げ水と鏡面塩湖のハイウェイ（南エリア・Phase 3）。
 * - 終わらないマジックアワーの浅い完全鏡面塩湖と、分断された3基の高架道路断片
 * - ダッシュ（velocity > 0.7）による残像・空間引きずりで遠方高架を手前へ引き寄せ、
 *   立ち止まった瞬間に硬質凍結させて渡る
 * - uMeltTime3 > 13.0 で過融解崩落、自動白フラッシュリセット
 * - (0, 102) の時間核3（地平線の黒い日食リング）解放で塩湖全体が星と残照の鏡の道へ定着
 */
export class Zone3Mirage implements IZoneModule {
  public readonly id = 3 as const;
  public readonly group = new THREE.Group();
  public readonly anchorPosition = new THREE.Vector3(
    ZONE3_LAYOUT.ANCHOR_X,
    0,
    ZONE3_LAYOUT.ANCHOR_Z
  );

  private readonly callbacks: Zone3Callbacks;
  private isSettled = false;
  private dashPull = 0.0; // ダッシュで蓄積する引き寄せ係数 (0.0..1.0)
  private coreRippleTime = -1;

  private readonly uLakeSettled: { value: number };
  private readonly viaductGroups: THREE.Group[] = [];
  private readonly viaductDecks: THREE.Mesh[] = [];
  private readonly coreEclipseGroup = new THREE.Group();
  private readonly coreRippleMesh: THREE.Mesh;

  private readonly debugGroup = new THREE.Group();
  private readonly debugSegFrames: THREE.LineSegments[] = [];

  constructor(callbacks: Zone3Callbacks) {
    this.callbacks = callbacks;

    // 1. 鏡面塩湖（全面 y = -0.05m、解放後は全面通行可能）
    const { material: lakeMat, uSettled } = createZone3SaltLakeMaterial();
    this.uLakeSettled = uSettled;
    const lakeGeo = new THREE.PlaneGeometry(140, 140);
    lakeGeo.rotateX(-Math.PI / 2);
    const lakeMesh = new THREE.Mesh(lakeGeo, lakeMat);
    lakeMesh.position.set(0, -0.06, 76);
    lakeMesh.receiveShadow = true;
    this.group.add(lakeMesh);

    const asphaltMat = new THREE.MeshStandardNodeMaterial({
      color: 0x1e1a24,
      roughness: 0.72,
      metalness: 0.08,
    });
    const lineMat = new THREE.MeshStandardNodeMaterial({
      color: 0xffb35c,
      emissive: new THREE.Color(0xff6b35),
      emissiveIntensity: 0.55,
      roughness: 0.4,
    });
    const pierMat = new THREE.MeshStandardNodeMaterial({
      color: 0x2b2434,
      roughness: 0.8,
    });

    // 2. 入口岸プラットフォーム (z: 34..43.5) & 聖域プラットフォーム (z: 98..110)
    const shore = new THREE.Mesh(new THREE.BoxGeometry(12, 0.3, 9.5), asphaltMat);
    shore.position.set(0, -0.14, 38.75);
    shore.receiveShadow = true;
    this.group.add(shore);

    const sanctuary = new THREE.Mesh(new THREE.BoxGeometry(14, 0.3, 12.0), asphaltMat);
    sanctuary.position.set(0, -0.14, 104.0);
    sanctuary.receiveShadow = true;
    this.group.add(sanctuary);

    // 3. 分断された3基の高架道路断片（ダッシュで -Z 方向へ引き寄せ＆残像伸長）
    for (let i = 0; i < 3; i++) {
      const segGroup = new THREE.Group();

      const deck = new THREE.Mesh(
        new THREE.BoxGeometry(ZONE3_LAYOUT.VIADUCT_X_HALF * 2, 0.34, 1.0),
        asphaltMat
      );
      deck.position.y = -0.16;
      deck.castShadow = true;
      deck.receiveShadow = true;
      segGroup.add(deck);
      this.viaductDecks.push(deck);

      // 中央の残照イエローライン
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.36, 0.92), lineMat);
      stripe.position.y = -0.15;
      deck.add(stripe);

      // 道路標識・街灯（左右エッジに配置して空間引きずりを視覚強調）
      const poleGeo = new THREE.CylinderGeometry(0.08, 0.1, 6.2, 8);
      const leftPole = new THREE.Mesh(poleGeo, pierMat);
      leftPole.position.set(-ZONE3_LAYOUT.VIADUCT_X_HALF + 0.35, 3.1, 0);
      leftPole.castShadow = true;
      const rightPole = new THREE.Mesh(poleGeo, pierMat);
      rightPole.position.set(ZONE3_LAYOUT.VIADUCT_X_HALF - 0.35, 3.1, 0);
      rightPole.castShadow = true;

      const lampGeo = new THREE.BoxGeometry(0.7, 0.16, 0.25);
      const lampL = new THREE.Mesh(lampGeo, lineMat);
      lampL.position.set(-ZONE3_LAYOUT.VIADUCT_X_HALF + 0.65, 6.1, 0);
      const lampR = new THREE.Mesh(lampGeo, lineMat);
      lampR.position.set(ZONE3_LAYOUT.VIADUCT_X_HALF - 0.65, 6.1, 0);

      segGroup.add(leftPole, rightPole, lampL, lampR);
      this.group.add(segGroup);
      this.viaductGroups.push(segGroup);
    }

    // 4. 時間核 3：地平線の黒い日食リング (0, 102)
    this.coreEclipseGroup.position.set(ZONE3_LAYOUT.CORE_X, 2.3, ZONE3_LAYOUT.CORE_Z);

    const blackDisc = new THREE.Mesh(
      new THREE.SphereGeometry(1.05, 24, 24),
      new THREE.MeshBasicMaterial({ color: 0x050408 })
    );
    const coronaRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.22, 0.08, 12, 64),
      new THREE.MeshStandardNodeMaterial({
        color: 0xff6b35,
        emissive: new THREE.Color(0xff6b35),
        emissiveIntensity: 2.2,
        roughness: 0.2,
      })
    );
    this.coreEclipseGroup.add(blackDisc, coronaRing);
    this.group.add(this.coreEclipseGroup);

    const rippleGeo = new THREE.RingGeometry(0.85, 1.0, 48);
    rippleGeo.rotateX(-Math.PI / 2);
    const rippleMat = new THREE.MeshBasicMaterial({
      color: 0xffb35c,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.coreRippleMesh = new THREE.Mesh(rippleGeo, rippleMat);
    this.coreRippleMesh.position.set(ZONE3_LAYOUT.CORE_X, 0.08, ZONE3_LAYOUT.CORE_Z);
    this.coreRippleMesh.visible = false;
    this.group.add(this.coreRippleMesh);

    // 5. デバッグオーバーレイ
    for (let i = 0; i < 3; i++) {
      const frame = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(ZONE3_LAYOUT.VIADUCT_X_HALF * 2, 0.2, 1.0)),
        new THREE.LineBasicMaterial({ color: 0x00e676 })
      );
      this.debugGroup.add(frame);
      this.debugSegFrames.push(frame);
    }
    this.debugGroup.visible = false;
    this.group.add(this.debugGroup);

    this.syncViaductVisuals(0.0);
  }

  public setSettled(settled: boolean): void {
    this.isSettled = settled;
    this.uLakeSettled.value = settled ? 1.0 : 0.0;
  }

  public setDebugOverlayVisible(visible: boolean): void {
    this.debugGroup.visible = visible;
  }

  private syncViaductVisuals(meltTime3: number): void {
    const segs = getZone3ViaductSegments(this.dashPull, meltTime3, this.isSettled);
    for (let i = 0; i < this.viaductGroups.length; i++) {
      const grp = this.viaductGroups[i];
      const deck = this.viaductDecks[i];
      const frame = this.debugSegFrames[i];
      if (i < segs.length) {
        const s = segs[i];
        grp.visible = true;
        grp.position.set(0, 0, s.centerZ);
        deck.scale.set(1, 1, s.length);
        frame.visible = true;
        frame.position.set(0, 0.16, s.centerZ);
        frame.scale.set(1, 1, s.length);
      } else {
        grp.visible = false;
        frame.visible = false;
      }
    }
  }

  public isStrandedInChasm(pos: THREE.Vector3, meltTime3: number): boolean {
    if (this.isSettled) return false;
    if (pos.z <= ZONE3_LAYOUT.SHORE_Z_MAX || pos.z >= ZONE3_LAYOUT.SANCTUARY_Z_MIN) return false;
    return !isPointWalkableInZone3(pos.x, pos.z, this.dashPull, meltTime3, false);
  }

  public update(dt: number, state: Readonly<TimeMeltSnapshot>): void {
    const melt3 = state.meltTimes[3];

    // デバッグスライダーで melt3 を 0 へ戻した場合は dashPull も同期リセット
    if (!this.isSettled && melt3 <= 0.01 && state.velocity === 0) {
      this.dashPull = 0.0;
    }

    // ダッシュ中 (velocity > 0.7) かつ Zone 3 滞在時のみ遠方高架を引き寄せる（1.47秒で完全接続・静止時は完全凍結）
    if (!this.isSettled && state.currentZone === 3 && state.velocity > 0.7) {
      this.dashPull = Math.min(1.0, this.dashPull + dt * 0.68);
    }

    this.syncViaductVisuals(melt3);

    // 黒い日食リングの微細回転（静止時は凍結）
    if (state.velocity > 0) {
      this.coreEclipseGroup.rotation.z += dt * (0.6 + state.velocity * 1.2);
    }

    // 時間核3 接触判定 (0, 102)
    if (!this.isSettled) {
      const dist = Math.hypot(
        state.playerPos.x - ZONE3_LAYOUT.CORE_X,
        state.playerPos.z - ZONE3_LAYOUT.CORE_Z
      );
      if (dist <= ZONE3_LAYOUT.CORE_RADIUS) {
        this.setSettled(true);
        this.coreRippleTime = 0;
        this.coreRippleMesh.visible = true;
        this.callbacks.onCore3Unlocked();
      }
    }

    if (this.coreRippleTime >= 0) {
      this.coreRippleTime += dt;
      const t = Math.min(1.0, this.coreRippleTime / 2.2);
      const s = 1.0 + t * 24.0;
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

    out.x = Math.max(-ZONE3_LAYOUT.PLAYABLE_X_HALF, Math.min(ZONE3_LAYOUT.PLAYABLE_X_HALF, out.x));
    out.z = Math.min(ZONE3_LAYOUT.PLAYABLE_Z_MAX, out.z);
    if (out.z < ZONE3_LAYOUT.PLAYABLE_Z_MIN && Math.abs(out.x) > SOUTH_GATE_CONFIG.X_HALF_WIDTH) {
      out.z = ZONE3_LAYOUT.PLAYABLE_Z_MIN;
    }

    const melt3 = state.meltTimes[3];
    const walkable = (x: number, z: number) =>
      isPointWalkableInZone3(x, z, this.dashPull, melt3, this.isSettled);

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
    this.dashPull = 0.0;
    this.syncViaductVisuals(0.0);
  }

  public dispose(): void {
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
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
