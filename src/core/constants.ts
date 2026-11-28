import type { IShadowEmitter, IShadowPillarVisual, ZoneId } from './types';

export const PHYSICS = {
  WALK_MAX_SPEED: 4.5,
  DASH_MAX_SPEED: 8.0,
  INPUT_DEADZONE: 0.05,
  CORE_FLOAT_HEIGHT: 0.85,
  CORE_RADIUS: 0.45,
  COLLISION_RADIUS: 0.4,
  MELT_TIME_RATE: 1.0,
  FLOW_THRESHOLD_VEL: 0.45,
  FLOW_CHARGE_SEC: 3.5,
  FLOW_DECAY_SEC: 0.4,
} as const;

export const CAMERA_CONFIG = {
  DISTANCE: 18.0,
  DISTANCE_FLOW_EXTRA: 1.5,
  PITCH_RAD: (45 * Math.PI) / 180,
  FOV_BASE: 42.0,
  FOV_FLOW_MAX: 47.0,
  FOLLOW_DAMP: 6.0,
} as const;

export const RESET_CONFIG = {
  TOUCH_HOLD_SEC: 0.35,
  FLASH_PEAK_MS: 150,
  FLASH_TOTAL_MS: 450,
  OVERMELT_GRACE_SEC: 0.15,
} as const;

export const ZONE0_SHADOW_CONFIG = {
  SUN_DIR_X: 0.451,
  SUN_DIR_Z: -0.892,
  SMIN_K: 1.8,
  GROW_MAX_TIME: 5.5,
  OVERMELT_START: 11.0,
  OVERMELT_END: 14.5,
  CHASM_Z_MIN: -6.0,
  CHASM_Z_MAX: 2.0,
  CHASM_X_LIMIT: 26.0,
} as const;

export const ZONE0_LAYOUT = {
  PLAZA_SIZE: 60.0,
  PLAYABLE_HALF_EXTENT: 28.5,
  ANCHOR_X: 0.0,
  ANCHOR_Z: 22.0,
  GOAL_X: 0.0,
  GOAL_Z: -18.0,
  GOAL_RADIUS: 2.2,
} as const;

export const WEST_GATE_CONFIG = {
  X_START: -30.0,
  X_END: -38.0,
  Z_HALF_WIDTH: 4.5,
  ARCH_Z_HALF: 5.0,
} as const;

export const EAST_GATE_CONFIG = {
  X_START: 30.0,
  X_END: 38.0,
  Z_HALF_WIDTH: 4.5,
  ARCH_Z_HALF: 5.0,
} as const;

export const SOUTH_GATE_CONFIG = {
  Z_START: 30.0,
  Z_END: 38.0,
  X_HALF_WIDTH: 5.5,
  ARCH_X_HALF: 6.0,
} as const;

export const NORTH_GATE_CONFIG = {
  Z_START: -30.0,
  Z_END: -38.0,
  X_HALF_WIDTH: 4.5,
  ARCH_X_HALF: 5.0,
} as const;

export const ZONE1_LAYOUT = {
  X_MIN: -94.0,
  X_MAX: -34.0,
  Z_MIN: -24.0,
  Z_MAX: 24.0,
  PLAYABLE_X_MIN: -92.5,
  PLAYABLE_X_MAX: -34.0,
  PLAYABLE_Z_HALF: 22.5,
  ANCHOR_X: -39.0,
  ANCHOR_Z: 0.0,
  CORE_X: -86.0,
  CORE_Z: 0.0,
  CORE_RADIUS: 2.2,
  CHASM1_X_MIN: -58.0,
  CHASM1_X_MAX: -48.0,
  CHASM2_X_MIN: -76.0,
  CHASM2_X_MAX: -66.0,
  OVERMELT_LIMIT: 12.5,
} as const;

export const ZONE2_LAYOUT = {
  X_MIN: 34.0,
  X_MAX: 94.0,
  Z_MIN: -24.0,
  Z_MAX: 24.0,
  PLAYABLE_X_MIN: 34.0,
  PLAYABLE_X_MAX: 92.5,
  PLAYABLE_Z_HALF: 22.5,
  ANCHOR_X: 39.0,
  ANCHOR_Z: 0.0,
  CORE_X: 86.0,
  CORE_Z: 0.0,
  CORE_RADIUS: 2.2,
  CHASM_X_MIN: 56.0,
  CHASM_X_MAX: 74.0,
  BRIDGE_Z_HALF: 4.0,
  GREEN_THRESHOLD: 0.55,
  OVERMELT_LIMIT: 12.5,
} as const;

export const ZONE3_LAYOUT = {
  X_MIN: -24.0,
  X_MAX: 24.0,
  Z_MIN: 34.0,
  Z_MAX: 110.0,
  PLAYABLE_X_HALF: 22.5,
  PLAYABLE_Z_MIN: 34.0,
  PLAYABLE_Z_MAX: 108.5,
  ANCHOR_X: 0.0,
  ANCHOR_Z: 39.0,
  CORE_X: 0.0,
  CORE_Z: 102.0,
  CORE_RADIUS: 2.4,
  SHORE_Z_MAX: 43.5,
  SANCTUARY_Z_MIN: 98.0,
  VIADUCT_X_HALF: 4.2,
  OVERMELT_LIMIT: 13.0,
} as const;

export const ZONE4_LAYOUT = {
  X_MIN: -35.0,
  X_MAX: 35.0,
  Z_MIN: -107.0,
  Z_MAX: -37.0,
  PLAYABLE_X_HALF: 33.5,
  PLAYABLE_Z_MIN: -105.5,
  PLAYABLE_Z_MAX: -37.0,
  ANCHOR_X: 0.0,
  ANCHOR_Z: -39.0,
  SINGULARITY_X: 0.0,
  SINGULARITY_Z: -82.0,
  SINGULARITY_RADIUS: 2.6,
} as const;

export const ZONE_ANCHORS: Record<ZoneId, readonly [number, number]> = {
  0: [0, 22],
  1: [-39, 0],
  2: [39, 0],
  3: [0, 39],
  4: [0, -39],
} as const;

export const ZONE0_PILLARS: readonly IShadowPillarVisual[] = [
  {
    id: 'Pillar_A',
    originX: -5.5,
    originZ: 4.5,
    height: 14.0,
    width: 1.2,
    baseLength: 3.2,
    baseRadius: 1.1,
    meltGrowLength: 5.8,
    meltGrowRadius: 1.0,
    dirAngleOffset: 0.0,
  },
  {
    id: 'Pillar_B',
    originX: -1.0,
    originZ: -1.5,
    height: 18.0,
    width: 1.4,
    baseLength: 2.8,
    baseRadius: 1.0,
    meltGrowLength: 6.5,
    meltGrowRadius: 1.2,
    dirAngleOffset: -0.08,
  },
  {
    id: 'Pillar_C',
    originX: 4.2,
    originZ: -7.5,
    height: 16.0,
    width: 1.3,
    baseLength: 3.0,
    baseRadius: 1.1,
    meltGrowLength: 5.2,
    meltGrowRadius: 0.9,
    dirAngleOffset: 0.12,
  },
  {
    id: 'Pillar_D',
    originX: -14.0,
    originZ: 12.0,
    height: 20.0,
    width: 1.6,
    baseLength: 6.0,
    baseRadius: 1.4,
    meltGrowLength: 7.0,
    meltGrowRadius: 1.2,
    dirAngleOffset: 0.0,
  },
  {
    id: 'Pillar_E',
    originX: 13.5,
    originZ: 10.0,
    height: 15.0,
    width: 1.3,
    baseLength: 4.5,
    baseRadius: 1.2,
    meltGrowLength: 6.0,
    meltGrowRadius: 1.0,
    dirAngleOffset: -0.1,
  },
] as const;

export const ZONE0_EMITTERS: readonly IShadowEmitter[] = ZONE0_PILLARS;
