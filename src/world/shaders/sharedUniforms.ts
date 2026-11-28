import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { TimeMeltSnapshot } from '../../core/types';

/**
 * 全シェーダー共通の TSL uniform ノード群。
 * TimeMeltState が毎フレーム単一ソースから同期する。
 */
export const uActiveTime = uniform(0.0);
export const uVelocity = uniform(0.0);
export const uFlow = uniform(0.0);

export const uMeltTime0 = uniform(0.0);
export const uMeltTime1 = uniform(0.0);
export const uMeltTime2 = uniform(0.0);
export const uMeltTime3 = uniform(0.0);
export const uMeltTime4 = uniform(0.0);

export const uPlayerPos = uniform(new THREE.Vector3(0, 0, 22));
export const uPlayerDir = uniform(new THREE.Vector3(0, 0, -1));

export const uZoneWeight0 = uniform(1.0);
export const uZoneWeight1 = uniform(0.0);
export const uZoneWeight2 = uniform(0.0);
export const uZoneWeight3 = uniform(0.0);
export const uZoneWeight4 = uniform(0.0);

export function syncSharedUniforms(state: Readonly<TimeMeltSnapshot>): void {
  uActiveTime.value = state.activeTime;
  uVelocity.value = state.velocity;
  uFlow.value = state.flow;

  uMeltTime0.value = state.meltTimes[0];
  uMeltTime1.value = state.meltTimes[1];
  uMeltTime2.value = state.meltTimes[2];
  uMeltTime3.value = state.meltTimes[3];
  uMeltTime4.value = state.meltTimes[4];

  uPlayerPos.value.copy(state.playerPos);
  uPlayerDir.value.copy(state.playerDir);

  uZoneWeight0.value = state.zoneWeights[0];
  uZoneWeight1.value = state.zoneWeights[1];
  uZoneWeight2.value = state.zoneWeights[2];
  uZoneWeight3.value = state.zoneWeights[3];
  uZoneWeight4.value = state.zoneWeights[4];
}
