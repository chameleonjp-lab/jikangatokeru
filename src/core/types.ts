import type * as THREE from 'three/webgpu';

export type ZoneId = 0 | 1 | 2 | 3 | 4;

export interface InputSnapshot {
  /** 正規化された移動入力ベクトル (-1..1, カメラ基準変換前) */
  moveX: number;
  moveZ: number;
  /** 入力の大きさ (0.0 = 完全静止, 0.01..0.7 = 歩行, 0.71..1.0 = ダッシュ) */
  magnitude: number;
  /** カメラ水平回転のデルタ（静止中でも安全に見渡し可能） */
  cameraYawDelta: number;
  /** リセット要求フラグ（1フレームのみ true） */
  resetRequested: boolean;
  /** 初回ユーザー操作済みか（AudioContext起動トリガー） */
  hasInteracted: boolean;
}

export interface TimeMeltSnapshot {
  /** 連続経過時間（静止時は更新停止） */
  activeTime: number;
  /** 現在の正規化移動速度 (0.0 = 完全凍結, 0.0..1.0) */
  velocity: number;
  /** ゾーン別累積融解時間（不可逆、局所リセットで該当ゾーンのみ 0.0） */
  meltTimes: [number, number, number, number, number];
  /** 連続移動による没入・忘我深度 (0.0..1.0) */
  flow: number;
  /** 現在の滞在ゾーンID */
  currentZone: ZoneId;
  /** 5空間のシームレス補間重み（合計 1.0） */
  zoneWeights: [number, number, number, number, number];
  /** アバターのワールド座標・進行方向 */
  playerPos: THREE.Vector3;
  playerDir: THREE.Vector3;
  /** 解放済み時間核の数 (0..3) */
  unlockedCores: number;
}

export interface IShadowEmitter {
  /** 柱の根元ワールド座標 (x, z) */
  originX: number;
  originZ: number;
  /** 初期影の長さ・半径 */
  baseLength: number;
  baseRadius: number;
  /** 融解時の伸び率・方向オフセット */
  meltGrowLength: number;
  meltGrowRadius: number;
  dirAngleOffset: number;
}

export interface IShadowPillarVisual extends IShadowEmitter {
  readonly id: string;
  readonly height: number;
  readonly width: number;
}

export interface IZoneModule {
  readonly id: ZoneId;
  readonly group: THREE.Group;
  readonly anchorPosition: THREE.Vector3;
  /** 毎フレームの更新（CPU側ロジック・アニメーション） */
  update(dt: number, state: Readonly<TimeMeltSnapshot>): void;
  /** 当たり判定：移動先座標 (x, z) が通行可能か（不可なら補正座標を返す） */
  resolveMovement(
    currentPos: THREE.Vector3,
    nextPos: THREE.Vector3,
    state: Readonly<TimeMeltSnapshot>
  ): THREE.Vector3;
  /** ゾーン局所リセット時の処理 */
  onZoneReset(): void;
  dispose(): void;
}

export interface IAudioEngine {
  /** 初回ユーザー入力で AudioContext を resume して起動 */
  unlock(): Promise<void>;
  /** 毎フレーム、TimeMeltState の値でフィルタ・ピッチ・フリーズを同期 */
  update(state: Readonly<TimeMeltSnapshot>): void;
  /** 局所リセット時の「再結晶化」ワンショット音 */
  playResetCrystal(): void;
  /** 時間核解放時の共鳴ワンショット音 */
  playCoreUnlock(): void;
  /** バックグラウンド移行時のサスペンド */
  suspend(): void;
}

export interface WorldProgressionState {
  /** 各エリアの時間核解放フラグ（局所リセットの影響を受けない永続状態） */
  coresUnlocked: {
    zone1Mercury: boolean;
    zone2Monolith: boolean;
    zone3Mirage: boolean;
  };
  /** 北門（Zone 4入口）の開放状態（3つすべて true で自動 true） */
  northGateOpen: boolean;
  /** Zone 4 最終特異点到達済み（自由鑑賞モード移行済み） */
  endingReached: boolean;
}
