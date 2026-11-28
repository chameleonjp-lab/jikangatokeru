import './style.css';
import * as THREE from 'three/webgpu';
import { CAMERA_CONFIG, PHYSICS, RESET_CONFIG, ZONE0_LAYOUT } from './core/constants';
import { TimeMeltState } from './core/TimeMeltState';
import { InputController } from './core/InputController';
import { AudioEngine } from './core/AudioEngine';
import { EnvironmentController } from './core/EnvironmentController';
import { PlayerCore } from './entities/PlayerCore';
import { WorldManager } from './world/WorldManager';
import { MeltPostProcessing } from './postprocess/MeltPostProcessing';
import { OverlayController } from './ui/OverlayController';
import { DebugPanel } from './ui/DebugPanel';
import type { ZoneId } from './core/types';

async function bootstrap(): Promise<void> {
  const isMobile =
    window.matchMedia('(pointer: coarse)').matches ||
    /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  const isDebug = new URLSearchParams(window.location.search).get('debug') === '1';

  const renderer = new THREE.WebGPURenderer({
    antialias: !isMobile,
    powerPreference: 'high-performance',
  });
  const maxDpr = isMobile ? 1.5 : 2.0;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const appContainer = document.getElementById('app')!;
  appContainer.prepend(renderer.domElement);

  await renderer.init();

  const backendName =
    (renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend
      ? 'WebGPU'
      : 'WebGL2';

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    CAMERA_CONFIG.FOV_BASE,
    window.innerWidth / window.innerHeight,
    0.5,
    400
  );

  let cameraYaw = 0;
  const camTarget = new THREE.Vector3(ZONE0_LAYOUT.ANCHOR_X, 0.85, ZONE0_LAYOUT.ANCHOR_Z);
  const desiredCamPos = new THREE.Vector3();

  const computeDesiredCameraPosition = (
    target: THREE.Vector3,
    yaw: number,
    dist: number,
    out: THREE.Vector3
  ): THREE.Vector3 => {
    const horiz = Math.cos(CAMERA_CONFIG.PITCH_RAD) * dist;
    const vert = Math.sin(CAMERA_CONFIG.PITCH_RAD) * dist;
    out.set(
      target.x + Math.sin(yaw) * horiz,
      target.y + vert,
      target.z + Math.cos(yaw) * horiz
    );
    return out;
  };

  computeDesiredCameraPosition(camTarget, cameraYaw, CAMERA_CONFIG.DISTANCE, camera.position);
  camera.lookAt(camTarget);

  const state = new TimeMeltState();
  const audio = new AudioEngine();
  const env = new EnvironmentController(scene, renderer, isMobile);
  const overlay = new OverlayController();

  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    state.freezeImmediate();
    overlay.setContextLostVisible(true);
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    overlay.setContextLostVisible(false);
  });

  const player = new PlayerCore();
  scene.add(player.root);
  player.attachTrailsToScene(scene);

  let endingTimer = -1;
  let northGateSoundPlayed = false;

  const onAnyCoreUnlocked = (): void => {
    state.syncProgression();
    audio.playCoreUnlock();
    if (navigator.vibrate) navigator.vibrate([20, 60, 40]);
    if (state.progression.northGateOpen && !northGateSoundPlayed) {
      northGateSoundPlayed = true;
      audio.playNorthGateUnseal();
    }
  };

  const world = new WorldManager(isMobile, {
    onZone0GoalReached: () => {
      audio.playCoreUnlock();
      if (navigator.vibrate) navigator.vibrate([20, 60, 40]);
    },
    onCore1Unlocked: () => {
      state.progression.coresUnlocked.zone1Mercury = true;
      onAnyCoreUnlocked();
    },
    onCore2Unlocked: () => {
      state.progression.coresUnlocked.zone2Monolith = true;
      onAnyCoreUnlocked();
    },
    onCore3Unlocked: () => {
      state.progression.coresUnlocked.zone3Mirage = true;
      onAnyCoreUnlocked();
    },
    onSingularityReached: () => {
      if (endingTimer < 0) {
        endingTimer = 0.0;
        state.freezeImmediate();
        audio.playEndingConvergence();
        if (navigator.vibrate) navigator.vibrate([30, 80, 50]);
      }
    },
  });
  scene.add(world.root);

  const postProcess = new MeltPostProcessing(renderer, scene, camera);

  let firstStepTriggered = false;
  const input = new InputController(
    renderer.domElement,
    document.getElementById('reset-button') as HTMLButtonElement,
    {
      onFirstGestureSync: () => {
        void audio.unlock();
      },
      onResetHoldProgress: (p) => overlay.setResetHoldProgress(p),
      onVirtualStickUpdate: (stick) => overlay.updateVirtualStick(stick),
      onVisibilityHidden: () => {
        state.freezeImmediate();
        audio.suspend();
      },
    }
  );

  let isResetting = false;
  let overmeltGraceTimer = 0;

  const triggerLocalZoneReset = (): void => {
    if (isResetting || (endingTimer >= 0 && endingTimer < 8.0)) return;
    isResetting = true;
    overmeltGraceTimer = 0;
    const resetTargetZone = state.snapshot.currentZone;
    const anchor = world.getAnchorPosition(resetTargetZone);

    state.freezeImmediate();
    audio.playResetCrystal();
    if (navigator.vibrate) navigator.vibrate(15);

    overlay.triggerWhiteFlash(() => {
      state.resetZone(resetTargetZone, anchor);
      world.onZoneReset(resetTargetZone);
      player.resetVisualPose(anchor);
      camTarget.set(anchor.x, 0.85, anchor.z);
      computeDesiredCameraPosition(camTarget, cameraYaw, CAMERA_CONFIG.DISTANCE, camera.position);
      camera.lookAt(camTarget);
      isResetting = false;
    });
  };

  // デバッグワープ時：07仕様の初期向き(Yaw)へカメラも自然に整列
  const ZONE_INITIAL_YAW: Record<ZoneId, number> = {
    0: 0,
    1: Math.PI / 2,
    2: -Math.PI / 2,
    3: Math.PI,
    4: 0,
  };

  const debugPanel = isDebug
    ? new DebugPanel(state, backendName, {
        onWarpZone: (zone: ZoneId, x: number, z: number) => {
          overmeltGraceTimer = 0;
          state.setCurrentZone(zone);
          state.setPlayerPosition(x, z);
          player.resetVisualPose(new THREE.Vector3(x, 0, z));
          cameraYaw = ZONE_INITIAL_YAW[zone];
          camTarget.set(x, 0.85, z);
          computeDesiredCameraPosition(camTarget, cameraYaw, CAMERA_CONFIG.DISTANCE, camera.position);
          camera.lookAt(camTarget);
        },
        onToggleCollisionOverlay: (visible) => {
          world.setDebugOverlayVisible(visible, state.snapshot.meltTimes[0]);
        },
      })
    : null;

  window.addEventListener('resize', () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    renderer.setSize(w, h);
  });

  let lastTimeMs = performance.now();
  const nextPos = new THREE.Vector3();

  const tick = (nowMs: number): void => {
    requestAnimationFrame(tick);

    const rawDt = (nowMs - lastTimeMs) / 1000;
    lastTimeMs = nowMs;
    const dt = Math.min(Math.max(rawDt, 0), 0.05);

    const snapInput = input.sample(dt);

    if (snapInput.cameraYawDelta !== 0) {
      cameraYaw += snapInput.cameraYawDelta;
    }

    if (snapInput.resetRequested && !isResetting) {
      triggerLocalZoneReset();
    }

    if (!firstStepTriggered && snapInput.magnitude >= PHYSICS.INPUT_DEADZONE) {
      firstStepTriggered = true;
      overlay.meltTitleAway();
      void audio.unlock();
    }

    let sinkOffset = 0;
    let endingCamPull = 0;
    const isEndingCutscene = endingTimer >= 0 && endingTimer < 8.0;

    if (isEndingCutscene) {
      endingTimer += dt;
      state.freezeImmediate();

      if (endingTimer <= 0.5) {
        player.setSatelliteAbsorbProgress(endingTimer / 0.5);
      } else {
        player.setSatelliteAbsorbProgress(1.0);
      }

      if (endingTimer >= 0.5) {
        const phaseT = Math.min(1.0, (endingTimer - 0.5) / 4.0);
        world.zone4.setEndingCutsceneState(true, phaseT);
      }

      if (endingTimer >= 4.5 && endingTimer < 6.8) {
        overlay.setEndingTitleState('visible');
      } else if (endingTimer >= 6.8 && endingTimer < 8.0) {
        overlay.setEndingTitleState('melting-out');
      }

      if (endingTimer >= 3.5) {
        const pullT = Math.min(1.0, (endingTimer - 3.5) / 3.0);
        endingCamPull = Math.sin(pullT * Math.PI * 0.5) * 8.0;
      }

      if (endingTimer >= 8.0) {
        overlay.setEndingTitleState('hidden');
        state.progression.endingReached = true;
        world.zone4.setEndingCutsceneState(false, 1.0);
        world.zone4.setPermanentAurora(true);
      }
    } else if (!isResetting && overmeltGraceTimer <= 0) {
      const activeMag = snapInput.magnitude < PHYSICS.INPUT_DEADZONE ? 0.0 : snapInput.magnitude;

      let speedMps = 0;
      if (activeMag > 0) {
        if (activeMag <= 0.7) {
          speedMps = (activeMag / 0.7) * PHYSICS.WALK_MAX_SPEED;
        } else {
          const dashT = (activeMag - 0.7) / 0.3;
          speedMps =
            PHYSICS.WALK_MAX_SPEED +
            dashT * (PHYSICS.DASH_MAX_SPEED - PHYSICS.WALK_MAX_SPEED);
        }
      }

      state.update(dt, activeMag);

      if (speedMps > 0) {
        const cosY = Math.cos(cameraYaw);
        const sinY = Math.sin(cameraYaw);
        const worldDirX = snapInput.moveX * cosY + snapInput.moveZ * sinY;
        const worldDirZ = -snapInput.moveX * sinY + snapInput.moveZ * cosY;

        state.setPlayerDirection(worldDirX, worldDirZ);

        nextPos.set(
          state.snapshot.playerPos.x + worldDirX * speedMps * dt,
          0,
          state.snapshot.playerPos.z + worldDirZ * speedMps * dt
        );

        const resolved = world.resolveMovement(state.snapshot.playerPos, nextPos, state.snapshot);
        state.setPlayerPosition(resolved.x, resolved.z);

        const { weights, dominantZone } = world.computeZoneWeights(resolved.x, resolved.z);
        state.setZoneWeights(weights, dominantZone);
      }

      if (!state.progression.endingReached && world.isPlayerStranded(state.snapshot)) {
        overmeltGraceTimer = 0.0001;
        state.freezeImmediate();
      }
    } else if (overmeltGraceTimer > 0 && !isResetting) {
      overmeltGraceTimer += dt;
      const graceRatio = Math.min(1.0, overmeltGraceTimer / RESET_CONFIG.OVERMELT_GRACE_SEC);
      sinkOffset = graceRatio * 0.42;
      state.freezeImmediate();

      if (overmeltGraceTimer >= RESET_CONFIG.OVERMELT_GRACE_SEC) {
        triggerLocalZoneReset();
      }
    }

    const freeRoam = state.progression.endingReached;
    const { zone1Mercury, zone2Monolith, zone3Mirage } = state.progression.coresUnlocked;
    world.zone1.setSettled(zone1Mercury || freeRoam);
    world.zone2.setSettled(zone2Monolith || freeRoam);
    world.zone3.setSettled(zone3Mirage || freeRoam);
    world.zone4.setPermanentAurora(freeRoam);
    world.zone0.setCoreStreams(zone1Mercury || freeRoam, zone2Monolith || freeRoam, zone3Mirage || freeRoam);
    world.zone0.setNorthGateOpen(state.progression.northGateOpen || freeRoam);
    overlay.setFreeRoamEnabled(freeRoam);

    if (state.progression.northGateOpen && !northGateSoundPlayed) {
      northGateSoundPlayed = true;
      audio.playNorthGateUnseal();
    } else if (!state.progression.northGateOpen) {
      northGateSoundPlayed = false;
    }

    const currentSnap = state.snapshot;
    overlay.setDarkSpaceIcons(currentSnap.zoneWeights[4] > 0.45 || currentSnap.zoneWeights[3] > 0.6);

    world.update(dt, currentSnap);
    player.update(dt, currentSnap, sinkOffset);
    env.update(currentSnap);
    audio.update(currentSnap, world.zone4.phase);
    overlay.update(dt);

    const dampAlpha = 1 - Math.exp(-CAMERA_CONFIG.FOLLOW_DAMP * dt);
    camTarget.x += (currentSnap.playerPos.x - camTarget.x) * dampAlpha;
    camTarget.z += (currentSnap.playerPos.z - camTarget.z) * dampAlpha;

    const targetFov =
      CAMERA_CONFIG.FOV_BASE +
      (CAMERA_CONFIG.FOV_FLOW_MAX - CAMERA_CONFIG.FOV_BASE) *
        Math.max(currentSnap.flow, currentSnap.velocity * 0.45);
    if (Math.abs(camera.fov - targetFov) > 0.01) {
      camera.fov += (targetFov - camera.fov) * dampAlpha;
      camera.updateProjectionMatrix();
    }

    const targetDist =
      CAMERA_CONFIG.DISTANCE +
      CAMERA_CONFIG.DISTANCE_FLOW_EXTRA * Math.max(currentSnap.flow, currentSnap.velocity * 0.5) +
      endingCamPull;
    computeDesiredCameraPosition(camTarget, cameraYaw, targetDist, desiredCamPos);
    camera.position.lerp(desiredCamPos, dampAlpha);
    camera.lookAt(camTarget);

    postProcess.render();

    if (debugPanel) {
      const draws = renderer.info?.render?.calls ?? 0;
      debugPanel.update(dt, draws);
    }
  };

  player.update(0, state.snapshot);
  env.update(state.snapshot);
  postProcess.render();
  requestAnimationFrame(tick);
}

void bootstrap();
