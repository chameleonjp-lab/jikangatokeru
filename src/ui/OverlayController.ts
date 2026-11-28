import { RESET_CONFIG } from '../core/constants';
import type { VirtualStickState } from '../core/InputController';

const RING_CIRCUMFERENCE = 2 * Math.PI * 17;

/**
 * 最小限の DOM オーバーレイ制御（設計書 04・08・09・10 完全版）。
 */
export class OverlayController {
  private readonly appRoot: HTMLElement;
  private readonly titleOverlay: HTMLElement;
  private readonly endingTitleOverlay: HTMLElement;
  private readonly resetButton: HTMLButtonElement;
  private readonly hudToggleButton: HTMLButtonElement;
  private readonly resetHoldRing: SVGCircleElement;
  private readonly virtualStick: HTMLElement;
  private readonly virtualStickKnob: HTMLElement;
  private readonly whiteFlash: HTMLElement;
  private readonly contextLostNotice: HTMLElement;

  private titleDismissed = false;
  private flashActive = false;
  private flashElapsedMs = 0;
  private flashPeakTriggered = false;
  private flashPeakCallback: (() => void) | null = null;
  private freeRoamEnabled = false;
  private hudHidden = false;

  constructor() {
    this.appRoot = document.getElementById('app')!;
    this.titleOverlay = document.getElementById('title-overlay')!;
    this.endingTitleOverlay = document.getElementById('ending-title-overlay')!;
    this.resetButton = document.getElementById('reset-button') as HTMLButtonElement;
    this.hudToggleButton = document.getElementById('hud-toggle-button') as HTMLButtonElement;
    this.resetHoldRing = document.getElementById('reset-hold-ring') as unknown as SVGCircleElement;
    this.virtualStick = document.getElementById('virtual-stick')!;
    this.virtualStickKnob = document.getElementById('virtual-stick-knob')!;
    this.whiteFlash = document.getElementById('white-flash')!;
    this.contextLostNotice = document.getElementById('context-lost-notice')!;

    // 自由鑑賞モードのHUDオフトグル（モバイル左上タップ＆PC Hキー）
    this.hudToggleButton.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.toggleMinimalHud();
    });
    window.addEventListener('keydown', (e) => {
      if (!this.freeRoamEnabled) return;
      if ((e.key === 'h' || e.key === 'H') && !e.repeat) {
        this.toggleMinimalHud();
      }
    });
  }

  public meltTitleAway(): void {
    if (this.titleDismissed) return;
    this.titleDismissed = true;
    this.titleOverlay.classList.add('melting-out');
    window.setTimeout(() => {
      this.titleOverlay.classList.add('hidden');
    }, 620);
  }

  /** エンディング用純白タイトルの表示／融解消滅制御 */
  public setEndingTitleState(mode: 'hidden' | 'visible' | 'melting-out'): void {
    this.endingTitleOverlay.classList.remove('visible', 'melting-out');
    if (mode === 'visible') {
      this.endingTitleOverlay.classList.add('visible');
    } else if (mode === 'melting-out') {
      this.endingTitleOverlay.classList.add('melting-out');
    }
  }

  /** 自由鑑賞モード有効化：左上極小HUDトグルとHキー操作を解禁 */
  public setFreeRoamEnabled(enabled: boolean): void {
    this.freeRoamEnabled = enabled;
    this.hudToggleButton.hidden = !enabled;
    if (!enabled && this.hudHidden) {
      this.hudHidden = false;
      this.appRoot.classList.remove('hud-hidden');
    }
  }

  public toggleMinimalHud(): void {
    if (!this.freeRoamEnabled) return;
    this.hudHidden = !this.hudHidden;
    this.appRoot.classList.toggle('hud-hidden', this.hudHidden);
  }

  /** 暗所空間（Zone 3/4）では極小アイコン色を白へ切替えて視認性を維持 */
  public setDarkSpaceIcons(isDark: boolean): void {
    this.resetButton.classList.toggle('light-tone', isDark);
    this.hudToggleButton.classList.toggle('light-tone', isDark);
  }

  public setResetHoldProgress(progress: number): void {
    const clamped = Math.max(0, Math.min(1, progress));
    const offset = RING_CIRCUMFERENCE * (1 - clamped);
    this.resetHoldRing.style.strokeDashoffset = offset.toFixed(2);
  }

  public updateVirtualStick(stick: VirtualStickState): void {
    if (!stick.active) {
      this.virtualStick.classList.remove('active');
      return;
    }
    this.virtualStick.classList.add('active');
    this.virtualStick.style.left = `${stick.originX}px`;
    this.virtualStick.style.top = `${stick.originY}px`;
    this.virtualStickKnob.style.transform = `translate(${stick.offsetX.toFixed(1)}px, ${stick.offsetY.toFixed(1)}px)`;
  }

  public triggerWhiteFlash(onPeak: () => void): void {
    this.flashActive = true;
    this.flashElapsedMs = 0;
    this.flashPeakTriggered = false;
    this.flashPeakCallback = onPeak;
    this.whiteFlash.style.opacity = '0.85';
  }

  public get isFlashing(): boolean {
    return this.flashActive;
  }

  public update(dt: number): void {
    if (!this.flashActive) return;

    this.flashElapsedMs += dt * 1000;
    const peakMs = RESET_CONFIG.FLASH_PEAK_MS;
    const totalMs = RESET_CONFIG.FLASH_TOTAL_MS;

    if (!this.flashPeakTriggered && this.flashElapsedMs >= peakMs) {
      this.flashPeakTriggered = true;
      this.flashPeakCallback?.();
      this.flashPeakCallback = null;
    }

    if (this.flashElapsedMs <= peakMs) {
      this.whiteFlash.style.opacity = '0.85';
    } else if (this.flashElapsedMs < totalMs) {
      const t = (this.flashElapsedMs - peakMs) / (totalMs - peakMs);
      const eased = 1 - (1 - t) * (1 - t);
      this.whiteFlash.style.opacity = ((1 - eased) * 0.85).toFixed(3);
    } else {
      this.whiteFlash.style.opacity = '0';
      this.flashActive = false;
    }
  }

  public setContextLostVisible(visible: boolean): void {
    this.contextLostNotice.hidden = !visible;
  }
}
