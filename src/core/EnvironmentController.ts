import * as THREE from 'three/webgpu';
import { float, mix, positionLocal, smoothstep, uniform } from 'three/tsl';
import { ZONE0_SHADOW_CONFIG } from './constants';
import type { TimeMeltSnapshot } from './types';

interface ZoneEnvPreset {
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  fogColor: THREE.Color;
  fogDensity: number;
  bgColor: THREE.Color;
  skyZenith: THREE.Color;
  skyHorizon: THREE.Color;
  envIntensity: number;
}

/**
 * 5空間シームレス環境補間コントローラー（設計書 03・05 準拠）。
 * uZoneWeights[0..4] の加重平均により、西門・東門・南階段・北門の越境時に
 * 太陽角度・色温度・フォグ・スカイドーム・PMREM環境マップ強度をリアルタイム補間する。
 */
export class EnvironmentController {
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly skyDome: THREE.Mesh;

  private readonly scene: THREE.Scene;
  private readonly fog: THREE.FogExp2;
  private readonly uSkyZenith = uniform(new THREE.Color(0x9ec2c6));
  private readonly uSkyHorizon = uniform(new THREE.Color(0xf4c894));
  private readonly envRT: THREE.RenderTarget | null = null;

  private readonly presets: readonly ZoneEnvPreset[];
  private readonly accDir = new THREE.Vector3();
  private readonly accSunCol = new THREE.Color();
  private readonly accHemiSky = new THREE.Color();
  private readonly accHemiGnd = new THREE.Color();
  private readonly accFogCol = new THREE.Color();
  private readonly accBgCol = new THREE.Color();
  private readonly accZenith = new THREE.Color();
  private readonly accHorizon = new THREE.Color();

  constructor(scene: THREE.Scene, renderer: THREE.WebGPURenderer, isMobile: boolean) {
    this.scene = scene;

    // Zone 0: 低角度西日 (15° / 3200K)
    const elev0 = (15 * Math.PI) / 180;
    const sunLen = Math.hypot(ZONE0_SHADOW_CONFIG.SUN_DIR_X, ZONE0_SHADOW_CONFIG.SUN_DIR_Z);
    const z0Dir = new THREE.Vector3(
      (-ZONE0_SHADOW_CONFIG.SUN_DIR_X / sunLen) * Math.cos(elev0),
      Math.sin(elev0),
      (-ZONE0_SHADOW_CONFIG.SUN_DIR_Z / sunLen) * Math.cos(elev0)
    ).normalize();

    // Zone 1: 真上からの冷たい真昼光 (80° / 7500K)
    const elev1 = (80 * Math.PI) / 180;
    const z1Dir = new THREE.Vector3(-0.12 * Math.cos(elev1), Math.sin(elev1), 0.15 * Math.cos(elev1)).normalize();

    // Zone 2: 斜め上の美術館ニュートラル白色光 (55° / 5500K)
    const elev2 = (55 * Math.PI) / 180;
    const z2Dir = new THREE.Vector3(0.42 * Math.cos(elev2), Math.sin(elev2), -0.55 * Math.cos(elev2)).normalize();

    // Zone 3: 地平線ギリギリのマジックアワー残照 (4° / 2400K、南の地平線から差し込む)
    const elev3 = (4 * Math.PI) / 180;
    const z3Dir = new THREE.Vector3(0.08 * Math.cos(elev3), Math.sin(elev3), 0.99 * Math.cos(elev3)).normalize();

    // Zone 4: 無光空間（Phase 4 向けプリセット先行定義）
    const z4Dir = new THREE.Vector3(0, 1, 0);

    this.presets = [
      // Zone 0: 影が溶け出す白い広場
      {
        sunDir: z0Dir,
        sunColor: new THREE.Color(0xffb35c),
        sunIntensity: 3.2,
        hemiSky: new THREE.Color(0x9ec2c6),
        hemiGround: new THREE.Color(0xe8dcc8),
        hemiIntensity: 0.65,
        fogColor: new THREE.Color(0xf4c894),
        fogDensity: 0.012,
        bgColor: new THREE.Color(0xe8c9a0),
        skyZenith: new THREE.Color(0x9ec2c6),
        skyHorizon: new THREE.Color(0xf4c894),
        envIntensity: 0.35,
      },
      // Zone 1: 重力のない「水銀の部屋」
      {
        sunDir: z1Dir,
        sunColor: new THREE.Color(0xebf5ff),
        sunIntensity: 2.6,
        hemiSky: new THREE.Color(0xe6ecf2),
        hemiGround: new THREE.Color(0x4a586b),
        hemiIntensity: 0.85,
        fogColor: new THREE.Color(0xd4dde8),
        fogDensity: 0.0085,
        bgColor: new THREE.Color(0xd4dde8),
        skyZenith: new THREE.Color(0x1c2636),
        skyHorizon: new THREE.Color(0xe6ecf2),
        envIntensity: 1.55,
      },
      // Zone 2: 色が剥がれ落ちるモノリス庭園
      {
        sunDir: z2Dir,
        sunColor: new THREE.Color(0xffffff),
        sunIntensity: 2.8,
        hemiSky: new THREE.Color(0xf5f7fa),
        hemiGround: new THREE.Color(0xdcdfe4),
        hemiIntensity: 0.82,
        fogColor: new THREE.Color(0xe6e8ec),
        fogDensity: 0.0075,
        bgColor: new THREE.Color(0xe6e8ec),
        skyZenith: new THREE.Color(0xc8d4e0),
        skyHorizon: new THREE.Color(0xf2f4f7),
        envIntensity: 0.55,
      },
      // Zone 3: 逃げ水と鏡面塩湖のハイウェイ
      {
        sunDir: z3Dir,
        sunColor: new THREE.Color(0xff6b35),
        sunIntensity: 3.4,
        hemiSky: new THREE.Color(0x462869),
        hemiGround: new THREE.Color(0xff6b35),
        hemiIntensity: 0.65,
        fogColor: new THREE.Color(0xd96b3a),
        fogDensity: 0.0105,
        bgColor: new THREE.Color(0x2c1b47),
        skyZenith: new THREE.Color(0x2c1b47),
        skyHorizon: new THREE.Color(0xff6b35),
        envIntensity: 1.05,
      },
      // Zone 4: 流体へ相転移するグリッド空間（無光）
      {
        sunDir: z4Dir,
        sunColor: new THREE.Color(0x05060a),
        sunIntensity: 0.0,
        hemiSky: new THREE.Color(0x05060a),
        hemiGround: new THREE.Color(0x05060a),
        hemiIntensity: 0.05,
        fogColor: new THREE.Color(0x05060a),
        fogDensity: 0.014,
        bgColor: new THREE.Color(0x05060a),
        skyZenith: new THREE.Color(0x05060a),
        skyHorizon: new THREE.Color(0x05060a),
        envIntensity: 0.05,
      },
    ];

    this.fog = new THREE.FogExp2(0xf4c894, 0.012);
    scene.fog = this.fog;
    scene.background = new THREE.Color(0xe8c9a0);

    this.sunLight = new THREE.DirectionalLight(0xffb35c, 3.2);
    this.sunLight.position.copy(z0Dir).multiplyScalar(65);
    this.sunLight.castShadow = true;
    const shadowRes = isMobile ? 1024 : 2048;
    this.sunLight.shadow.mapSize.set(shadowRes, shadowRes);
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 175;
    const d = 44;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0x9ec2c6, 0xe8dcc8, 0.65);
    scene.add(this.hemiLight);

    const skyGeo = new THREE.SphereGeometry(220, 24, 16);
    const skyMat = new THREE.MeshBasicNodeMaterial();
    skyMat.side = THREE.BackSide;
    skyMat.depthWrite = false;
    skyMat.fog = false;
    const h = smoothstep(float(-0.04), float(0.55), positionLocal.normalize().y);
    skyMat.colorNode = mix(this.uSkyHorizon, this.uSkyZenith, h);

    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    scene.add(this.skyDome);

    this.envRT = this.buildProceduralEnvMap(renderer);
    if (this.envRT) {
      scene.environment = this.envRT.texture;
      scene.environmentIntensity = 0.35;
    }
  }

  private buildProceduralEnvMap(renderer: THREE.WebGPURenderer): THREE.RenderTarget | null {
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const envScene = new THREE.Scene();
      envScene.background = new THREE.Color(0x1c2636);

      const whiteMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      const paleBlueMat = new THREE.MeshBasicMaterial({ color: 0xd8e8f8 });
      const warmMat = new THREE.MeshBasicMaterial({ color: 0xffb380 });

      const topPanel = new THREE.Mesh(new THREE.PlaneGeometry(18, 18), whiteMat);
      topPanel.position.set(0, 12, 0);
      topPanel.rotation.x = Math.PI / 2;
      envScene.add(topPanel);

      for (let i = 0; i < 4; i++) {
        const angle = (i * Math.PI) / 2;
        const strip = new THREE.Mesh(
          new THREE.PlaneGeometry(14, 3.2),
          i % 2 === 0 ? whiteMat : paleBlueMat
        );
        strip.position.set(Math.sin(angle) * 14, 3.5, Math.cos(angle) * 14);
        strip.lookAt(0, 3.5, 0);
        envScene.add(strip);
      }

      const horizonRing = new THREE.Mesh(new THREE.PlaneGeometry(24, 2.5), warmMat);
      horizonRing.position.set(14, -2, -8);
      horizonRing.lookAt(0, -2, 0);
      envScene.add(horizonRing);

      const rt = pmrem.fromScene(envScene, 0.02);
      pmrem.dispose();
      envScene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.geometry.dispose();
      });
      whiteMat.dispose();
      paleBlueMat.dispose();
      warmMat.dispose();
      return rt;
    } catch {
      return null;
    }
  }

  public update(state: Readonly<TimeMeltSnapshot>): void {
    const w = state.zoneWeights;

    this.accDir.set(0, 0, 0);
    this.accSunCol.setRGB(0, 0, 0);
    this.accHemiSky.setRGB(0, 0, 0);
    this.accHemiGnd.setRGB(0, 0, 0);
    this.accFogCol.setRGB(0, 0, 0);
    this.accBgCol.setRGB(0, 0, 0);
    this.accZenith.setRGB(0, 0, 0);
    this.accHorizon.setRGB(0, 0, 0);

    let sunInt = 0;
    let hemiInt = 0;
    let fogDens = 0;
    let envInt = 0;

    for (let i = 0; i < 5; i++) {
      const wi = w[i];
      if (wi <= 0.0001) continue;
      const p = this.presets[i];
      this.accDir.addScaledVector(p.sunDir, wi);
      this.accSunCol.r += p.sunColor.r * wi;
      this.accSunCol.g += p.sunColor.g * wi;
      this.accSunCol.b += p.sunColor.b * wi;
      this.accHemiSky.r += p.hemiSky.r * wi;
      this.accHemiSky.g += p.hemiSky.g * wi;
      this.accHemiSky.b += p.hemiSky.b * wi;
      this.accHemiGnd.r += p.hemiGround.r * wi;
      this.accHemiGnd.g += p.hemiGround.g * wi;
      this.accHemiGnd.b += p.hemiGround.b * wi;
      this.accFogCol.r += p.fogColor.r * wi;
      this.accFogCol.g += p.fogColor.g * wi;
      this.accFogCol.b += p.fogColor.b * wi;
      this.accBgCol.r += p.bgColor.r * wi;
      this.accBgCol.g += p.bgColor.g * wi;
      this.accBgCol.b += p.bgColor.b * wi;
      this.accZenith.r += p.skyZenith.r * wi;
      this.accZenith.g += p.skyZenith.g * wi;
      this.accZenith.b += p.skyZenith.b * wi;
      this.accHorizon.r += p.skyHorizon.r * wi;
      this.accHorizon.g += p.skyHorizon.g * wi;
      this.accHorizon.b += p.skyHorizon.b * wi;
      sunInt += p.sunIntensity * wi;
      hemiInt += p.hemiIntensity * wi;
      fogDens += p.fogDensity * wi;
      envInt += p.envIntensity * wi;
    }

    if (this.accDir.lengthSq() < 1e-6) {
      this.accDir.set(0, 1, 0);
    } else {
      this.accDir.normalize();
    }

    const px = state.playerPos.x;
    const pz = state.playerPos.z;
    this.sunLight.target.position.set(px, 0, pz);
    this.sunLight.position.set(
      px + this.accDir.x * 65,
      this.accDir.y * 65,
      pz + this.accDir.z * 65
    );
    this.sunLight.color.copy(this.accSunCol);
    this.sunLight.intensity = sunInt;

    this.hemiLight.color.copy(this.accHemiSky);
    this.hemiLight.groundColor.copy(this.accHemiGnd);
    this.hemiLight.intensity = hemiInt;

    this.fog.color.copy(this.accFogCol);
    this.fog.density = fogDens;
    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.copy(this.accBgCol);
    }

    this.uSkyZenith.value.copy(this.accZenith);
    this.uSkyHorizon.value.copy(this.accHorizon);
    this.skyDome.position.set(px, 0, pz);

    this.scene.environmentIntensity = envInt;
  }

  public dispose(): void {
    this.skyDome.geometry.dispose();
    (this.skyDome.material as THREE.Material).dispose();
    this.envRT?.dispose();
  }
}
