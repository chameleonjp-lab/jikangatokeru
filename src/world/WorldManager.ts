import * as THREE from 'three/webgpu';
import {
  EAST_GATE_CONFIG,
  NORTH_GATE_CONFIG,
  SOUTH_GATE_CONFIG,
  WEST_GATE_CONFIG,
} from '../core/constants';
import type { TimeMeltSnapshot, ZoneId } from '../core/types';
import { Zone0Plaza } from './zones/Zone0_Plaza';
import { Zone1Mercury } from './zones/Zone1_Mercury';
import { Zone2Monolith } from './zones/Zone2_Monolith';
import { Zone3Mirage } from './zones/Zone3_Mirage';
import { Zone4GridFluid } from './zones/Zone4_GridFluid';
import { createWestGateFloorMaterial } from './shaders/mercuryMorphNode';
import { createEastGateFloorMaterial } from './shaders/monolithPeelNode';
import { createSouthGateFloorMaterial } from './shaders/mirageHeatNode';
import { createNorthGateFloorMaterial } from './shaders/gridFluidNode';

export interface WorldManagerCallbacks {
  onZone0GoalReached: () => void;
  onCore1Unlocked: () => void;
  onCore2Unlocked: () => void;
  onCore3Unlocked: () => void;
  onSingularityReached: () => void;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

/**
 * 全5空間シームレス・オーケストレーター（境界ワープバグ修正済み完全版）。
 */
export class WorldManager {
  public readonly root = new THREE.Group();
  public readonly zone0: Zone0Plaza;
  public readonly zone1: Zone1Mercury;
  public readonly zone2: Zone2Monolith;
  public readonly zone3: Zone3Mirage;
  public readonly zone4: Zone4GridFluid;

  constructor(isMobile: boolean, callbacks: WorldManagerCallbacks) {
    this.zone0 = new Zone0Plaza({ onGoalReached: callbacks.onZone0GoalReached });
    this.zone1 = new Zone1Mercury({ onCore1Unlocked: callbacks.onCore1Unlocked });
    this.zone2 = new Zone2Monolith({ onCore2Unlocked: callbacks.onCore2Unlocked });
    this.zone3 = new Zone3Mirage({ onCore3Unlocked: callbacks.onCore3Unlocked });
    this.zone4 = new Zone4GridFluid(isMobile, {
      onSingularityReached: callbacks.onSingularityReached,
    });

    this.root.add(
      this.zone0.group,
      this.zone1.group,
      this.zone2.group,
      this.zone3.group,
      this.zone4.group
    );

    this.buildGateCorridors();
  }

  private buildGateCorridors(): void {
    const wallMat = new THREE.MeshStandardNodeMaterial({
      color: 0xe8e5de,
      roughness: 0.65,
      metalness: 0.08,
    });

    // 1. 西門 (x: -38..-30)
    {
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(8.4, 11.0).rotateX(-Math.PI / 2),
        createWestGateFloorMaterial()
      );
      floor.position.set(-34, 0.005, 0);
      floor.receiveShadow = true;
      const wN = new THREE.Mesh(new THREE.BoxGeometry(8, 11.5, 1.4), wallMat);
      wN.position.set(-34, 5.75, -5.7);
      const wS = new THREE.Mesh(new THREE.BoxGeometry(8, 11.5, 1.4), wallMat);
      wS.position.set(-34, 5.75, 5.7);
      this.root.add(floor, wN, wS);
    }

    // 2. 東門 (x: 30..38)
    {
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(8.4, 11.0).rotateX(-Math.PI / 2),
        createEastGateFloorMaterial()
      );
      floor.position.set(34, 0.005, 0);
      floor.receiveShadow = true;
      const wN = new THREE.Mesh(new THREE.BoxGeometry(8, 11.5, 1.4), wallMat);
      wN.position.set(34, 5.75, -5.7);
      const wS = new THREE.Mesh(new THREE.BoxGeometry(8, 11.5, 1.4), wallMat);
      wS.position.set(34, 5.75, 5.7);
      this.root.add(floor, wN, wS);
    }

    // 3. 南階段 (z: 30..38)
    {
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(13.0, 8.4).rotateX(-Math.PI / 2),
        createSouthGateFloorMaterial()
      );
      floor.position.set(0, 0.005, 34);
      floor.receiveShadow = true;
      const wW = new THREE.Mesh(new THREE.BoxGeometry(1.4, 11.5, 8), wallMat);
      wW.position.set(-6.7, 5.75, 34);
      const wE = new THREE.Mesh(new THREE.BoxGeometry(1.4, 11.5, 8), wallMat);
      wE.position.set(6.7, 5.75, 34);
      this.root.add(floor, wW, wE);
    }

    // 4. 北門 (z: -30..-38)
    {
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(11.0, 8.4).rotateX(-Math.PI / 2),
        createNorthGateFloorMaterial()
      );
      floor.position.set(0, 0.005, -34);
      floor.receiveShadow = true;
      const darkWallMat = new THREE.MeshStandardNodeMaterial({
        color: 0x161820,
        roughness: 0.45,
        metalness: 0.35,
      });
      const wW = new THREE.Mesh(new THREE.BoxGeometry(1.4, 11.5, 8), darkWallMat);
      wW.position.set(-5.7, 5.75, -34);
      const wE = new THREE.Mesh(new THREE.BoxGeometry(1.4, 11.5, 8), darkWallMat);
      wE.position.set(5.7, 5.75, -34);
      this.root.add(floor, wW, wE);
    }
  }

  public computeZoneWeights(x: number, z: number): {
    weights: [number, number, number, number, number];
    dominantZone: ZoneId;
  } {
    if (x <= WEST_GATE_CONFIG.X_END) return { weights: [0, 1, 0, 0, 0], dominantZone: 1 };
    if (x < WEST_GATE_CONFIG.X_START) {
      const w1 = smoothstep01((WEST_GATE_CONFIG.X_START - x) / 8.0);
      return { weights: [1 - w1, w1, 0, 0, 0], dominantZone: w1 >= 0.5 ? 1 : 0 };
    }

    if (x >= EAST_GATE_CONFIG.X_END) return { weights: [0, 0, 1, 0, 0], dominantZone: 2 };
    if (x > EAST_GATE_CONFIG.X_START) {
      const w2 = smoothstep01((x - EAST_GATE_CONFIG.X_START) / 8.0);
      return { weights: [1 - w2, 0, w2, 0, 0], dominantZone: w2 >= 0.5 ? 2 : 0 };
    }

    if (z >= SOUTH_GATE_CONFIG.Z_END) return { weights: [0, 0, 0, 1, 0], dominantZone: 3 };
    if (z > SOUTH_GATE_CONFIG.Z_START) {
      const w3 = smoothstep01((z - SOUTH_GATE_CONFIG.Z_START) / 8.0);
      return { weights: [1 - w3, 0, 0, w3, 0], dominantZone: w3 >= 0.5 ? 3 : 0 };
    }

    if (z <= NORTH_GATE_CONFIG.Z_END) return { weights: [0, 0, 0, 0, 1], dominantZone: 4 };
    if (z < NORTH_GATE_CONFIG.Z_START) {
      const w4 = smoothstep01((NORTH_GATE_CONFIG.Z_START - z) / 8.0);
      return { weights: [1 - w4, 0, 0, 0, w4], dominantZone: w4 >= 0.5 ? 4 : 0 };
    }

    return { weights: [1, 0, 0, 0, 0], dominantZone: 0 };
  }

  public getAnchorPosition(zone: ZoneId): THREE.Vector3 {
    if (zone === 1) return this.zone1.anchorPosition;
    if (zone === 2) return this.zone2.anchorPosition;
    if (zone === 3) return this.zone3.anchorPosition;
    if (zone === 4) return this.zone4.anchorPosition;
    return this.zone0.anchorPosition;
  }

  /**
   * 厳密なゲート開口アライメント検証付き移動解決。
   * 外周壁に当たったプレイヤーが横方向へゲート内へワープする不具合を完全に防止する。
   */
  public resolveMovement(
    currentPos: THREE.Vector3,
    nextPos: THREE.Vector3,
    state: Readonly<TimeMeltSnapshot>
  ): THREE.Vector3 {
    // すでに Zone 1 内部 (x <= -34.5)
    if (currentPos.x <= -34.5) {
      if (nextPos.x > -34.5 && Math.abs(currentPos.z) <= WEST_GATE_CONFIG.Z_HALF_WIDTH) {
        const c = nextPos.clone();
        c.z = Math.max(-WEST_GATE_CONFIG.Z_HALF_WIDTH, Math.min(WEST_GATE_CONFIG.Z_HALF_WIDTH, c.z));
        return c;
      }
      return this.zone1.resolveMovement(currentPos, nextPos, state);
    }

    // すでに Zone 2 内部 (x >= 34.5)
    if (currentPos.x >= 34.5) {
      if (nextPos.x < 34.5 && Math.abs(currentPos.z) <= EAST_GATE_CONFIG.Z_HALF_WIDTH) {
        const c = nextPos.clone();
        c.z = Math.max(-EAST_GATE_CONFIG.Z_HALF_WIDTH, Math.min(EAST_GATE_CONFIG.Z_HALF_WIDTH, c.z));
        return c;
      }
      return this.zone2.resolveMovement(currentPos, nextPos, state);
    }

    // すでに Zone 3 内部 (z >= 34.5)
    if (currentPos.z >= 34.5) {
      if (nextPos.z < 34.5 && Math.abs(currentPos.x) <= SOUTH_GATE_CONFIG.X_HALF_WIDTH) {
        const c = nextPos.clone();
        c.x = Math.max(-SOUTH_GATE_CONFIG.X_HALF_WIDTH, Math.min(SOUTH_GATE_CONFIG.X_HALF_WIDTH, c.x));
        return c;
      }
      return this.zone3.resolveMovement(currentPos, nextPos, state);
    }

    // すでに Zone 4 内部 (z <= -37.0)
    if (currentPos.z <= -37.0) {
      if (nextPos.z > -37.0 && Math.abs(currentPos.x) <= NORTH_GATE_CONFIG.X_HALF_WIDTH) {
        const c = nextPos.clone();
        c.x = Math.max(-NORTH_GATE_CONFIG.X_HALF_WIDTH, Math.min(NORTH_GATE_CONFIG.X_HALF_WIDTH, c.x));
        return c;
      }
      return this.zone4.resolveMovement(currentPos, nextPos, state);
    }

    // ゲート回廊内にいる場合（西・東・南・北）
    if (currentPos.x < -28.5 && currentPos.x > -34.5) {
      if (nextPos.x <= -34.5) return this.zone1.resolveMovement(currentPos, nextPos, state);
      if (nextPos.x >= -28.5) return this.zone0.resolveMovement(currentPos, nextPos, state);
      const c = nextPos.clone();
      c.z = Math.max(-WEST_GATE_CONFIG.Z_HALF_WIDTH, Math.min(WEST_GATE_CONFIG.Z_HALF_WIDTH, c.z));
      return c;
    }
    if (currentPos.x > 28.5 && currentPos.x < 34.5) {
      if (nextPos.x >= 34.5) return this.zone2.resolveMovement(currentPos, nextPos, state);
      if (nextPos.x <= 28.5) return this.zone0.resolveMovement(currentPos, nextPos, state);
      const c = nextPos.clone();
      c.z = Math.max(-EAST_GATE_CONFIG.Z_HALF_WIDTH, Math.min(EAST_GATE_CONFIG.Z_HALF_WIDTH, c.z));
      return c;
    }
    if (currentPos.z > 28.5 && currentPos.z < 34.5) {
      if (nextPos.z >= 34.5) return this.zone3.resolveMovement(currentPos, nextPos, state);
      if (nextPos.z <= 28.5) return this.zone0.resolveMovement(currentPos, nextPos, state);
      const c = nextPos.clone();
      c.x = Math.max(-SOUTH_GATE_CONFIG.X_HALF_WIDTH, Math.min(SOUTH_GATE_CONFIG.X_HALF_WIDTH, c.x));
      return c;
    }
    if (currentPos.z < -28.5 && currentPos.z > -37.0) {
      if (nextPos.z <= -37.0) return this.zone4.resolveMovement(currentPos, nextPos, state);
      if (nextPos.z >= -28.5) return this.zone0.resolveMovement(currentPos, nextPos, state);
      const c = nextPos.clone();
      c.x = Math.max(-NORTH_GATE_CONFIG.X_HALF_WIDTH, Math.min(NORTH_GATE_CONFIG.X_HALF_WIDTH, c.x));
      return c;
    }

    // Zone 0 内部にいる場合：開口幅内にいる時だけ回廊へ進入許可、それ以外は Zone 0 外周壁でブロック
    return this.zone0.resolveMovement(currentPos, nextPos, state);
  }

  public isPlayerStranded(state: Readonly<TimeMeltSnapshot>): boolean {
    if (state.currentZone === 0) return this.zone0.isStrandedInChasm(state.playerPos, state.meltTimes[0]);
    if (state.currentZone === 1) return this.zone1.isStrandedInChasm(state.playerPos, state.meltTimes[1]);
    if (state.currentZone === 2) return this.zone2.isStrandedInChasm(state.playerPos, state.meltTimes[2]);
    if (state.currentZone === 3) return this.zone3.isStrandedInChasm(state.playerPos, state.meltTimes[3]);
    return false;
  }

  public update(dt: number, state: Readonly<TimeMeltSnapshot>): void {
    this.zone0.update(dt, state);
    this.zone1.update(dt, state);
    this.zone2.update(dt, state);
    this.zone3.update(dt, state);
    this.zone4.update(dt, state);
  }

  public onZoneReset(zone: ZoneId): void {
    if (zone === 0) this.zone0.onZoneReset();
    else if (zone === 1) this.zone1.onZoneReset();
    else if (zone === 2) this.zone2.onZoneReset();
    else if (zone === 3) this.zone3.onZoneReset();
    else if (zone === 4) this.zone4.onZoneReset();
  }

  public setDebugOverlayVisible(visible: boolean, meltTime0: number): void {
    this.zone0.setDebugOverlayVisible(visible, meltTime0);
    this.zone1.setDebugOverlayVisible(visible);
    this.zone2.setDebugOverlayVisible(visible);
    this.zone3.setDebugOverlayVisible(visible);
  }

  public dispose(): void {
    this.zone0.dispose();
    this.zone1.dispose();
    this.zone2.dispose();
    this.zone3.dispose();
    this.zone4.dispose();
  }
}
