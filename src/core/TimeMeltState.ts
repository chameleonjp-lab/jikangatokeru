import * as THREE from 'three/webgpu';
import { PHYSICS, ZONE0_LAYOUT } from './constants';
import type { TimeMeltSnapshot, WorldProgressionState, ZoneId } from './types';
import { syncSharedUniforms } from '../world/shaders/sharedUniforms';

/**
 * 単一ソース状態管理（TimeMeltState）。
 * ビジュアル（TSL Uniform）・物理判定（CPU）・音響（Web Audio）の完全一致を保証する。
 */
export class TimeMeltState {
  private readonly _snapshot: TimeMeltSnapshot = {
    activeTime: 0.0,
    velocity: 0.0,
    meltTimes: [0.0, 0.0, 0.0, 0.0, 0.0],
    flow: 0.0,
    currentZone: 0,
    zoneWeights: [1.0, 0.0, 0.0, 0.0, 0.0],
    playerPos: new THREE.Vector3(ZONE0_LAYOUT.ANCHOR_X, 0, ZONE0_LAYOUT.ANCHOR_Z),
    playerDir: new THREE.Vector3(0, 0, -1),
    unlockedCores: 0,
  };

  public readonly progression: WorldProgressionState = {
    coresUnlocked: {
      zone1Mercury: false,
      zone2Monolith: false,
      zone3Mirage: false,
    },
    northGateOpen: false,
    endingReached: false,
  };

  private _meltTimeOverrideLock = false;

  public get snapshot(): Readonly<TimeMeltSnapshot> {
    return this._snapshot;
  }

  public setMeltTimeOverrideLock(locked: boolean): void {
    this._meltTimeOverrideLock = locked;
  }

  public setZoneMeltTime(zone: ZoneId, value: number): void {
    this._snapshot.meltTimes[zone] = Math.max(0.0, value);
    syncSharedUniforms(this._snapshot);
  }

  public setPlayerPosition(x: number, z: number): void {
    this._snapshot.playerPos.set(x, 0, z);
    syncSharedUniforms(this._snapshot);
  }

  public setPlayerDirection(dx: number, dz: number): void {
    const len = Math.hypot(dx, dz);
    if (len > 1e-5) {
      this._snapshot.playerDir.set(dx / len, 0, dz / len);
    }
  }

  public setCurrentZone(zone: ZoneId): void {
    this._snapshot.currentZone = zone;
    this._snapshot.zoneWeights = [0, 0, 0, 0, 0];
    this._snapshot.zoneWeights[zone] = 1.0;
    syncSharedUniforms(this._snapshot);
  }

  /**
   * ゲート補間区間での滑らかな5空間重み更新（WorldManager から毎フレーム呼び出し）。
   */
  public setZoneWeights(
    weights: [number, number, number, number, number],
    dominantZone: ZoneId
  ): void {
    this._snapshot.zoneWeights = weights;
    this._snapshot.currentZone = dominantZone;
    syncSharedUniforms(this._snapshot);
  }

  public syncProgression(): void {
    const { zone1Mercury, zone2Monolith, zone3Mirage } = this.progression.coresUnlocked;
    const count = (zone1Mercury ? 1 : 0) + (zone2Monolith ? 1 : 0) + (zone3Mirage ? 1 : 0);
    this._snapshot.unlockedCores = count;
    if (count >= 3) {
      this.progression.northGateOpen = true;
    }
  }

  /**
   * 毎フレーム更新。
   * magnitude < INPUT_DEADZONE のとき、慣性ゼロで即時 velocity = 0.0（完全凍結）。
   */
  public update(dt: number, normalizedVelocity: number): void {
    const v = normalizedVelocity < PHYSICS.INPUT_DEADZONE ? 0.0 : Math.min(1.0, normalizedVelocity);
    this._snapshot.velocity = v;

    if (v > 0.0) {
      this._snapshot.activeTime += dt * v;
      if (!this._meltTimeOverrideLock) {
        const zone = this._snapshot.currentZone;
        this._snapshot.meltTimes[zone] += dt * v * PHYSICS.MELT_TIME_RATE;
      }

      if (v >= PHYSICS.FLOW_THRESHOLD_VEL) {
        this._snapshot.flow = Math.min(1.0, this._snapshot.flow + dt / PHYSICS.FLOW_CHARGE_SEC);
      } else {
        this._snapshot.flow = Math.max(0.0, this._snapshot.flow - dt / (PHYSICS.FLOW_DECAY_SEC * 2.0));
      }
    } else {
      this._snapshot.flow = Math.max(0.0, this._snapshot.flow - dt / PHYSICS.FLOW_DECAY_SEC);
    }

    syncSharedUniforms(this._snapshot);
  }

  /**
   * 局所リセット：現在滞在ゾーンの融解時間のみ 0.0 へ戻し、他ゾーンの meltTime や解放済み時間核は保持。
   */
  public resetZone(zone: ZoneId, anchor: THREE.Vector3): void {
    this._snapshot.meltTimes[zone] = 0.0;
    this._snapshot.velocity = 0.0;
    this._snapshot.flow = 0.0;
    this._snapshot.playerPos.set(anchor.x, 0, anchor.z);
    this._snapshot.playerDir.set(zone === 1 ? -1 : 0, 0, zone === 1 ? 0 : -1);
    this.setCurrentZone(zone);
  }

  public freezeImmediate(): void {
    this._snapshot.velocity = 0.0;
    syncSharedUniforms(this._snapshot);
  }
}
