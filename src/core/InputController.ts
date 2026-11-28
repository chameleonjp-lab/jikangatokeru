import { PHYSICS, RESET_CONFIG } from './constants';
import type { InputSnapshot } from './types';

export interface VirtualStickState {
  active: boolean;
  originX: number;
  originY: number;
  offsetX: number;
  offsetY: number;
}

export interface InputControllerCallbacks {
  /** 最初のユーザー操作と同一イベント内で同期発火（iOS Safari AudioContext.resume() 用） */
  onFirstGestureSync: () => void;
  /** リセットアイコン長押し進捗 (0.0..1.0) */
  onResetHoldProgress: (progress: number) => void;
  /** 仮想ジョイスティック表示更新 */
  onVirtualStickUpdate: (stick: VirtualStickState) => void;
  /** visibilitychange で非表示になった瞬間のフック */
  onVisibilityHidden: () => void;
}

const STICK_MAX_RADIUS = 56;
const MOUSE_YAW_SENSITIVITY = 0.0055;
const TOUCH_YAW_SENSITIVITY = 0.007;
const KEY_YAW_SPEED = 1.9;

/**
 * PC（WASD/矢印・Shiftダッシュ・右ドラッグ/Q・Eカメラ回転・Rリセット）と
 * モバイル（任意位置タップ＆ドラッグ仮想スティック・2本指回転・右上0.35s長押しリセット）を統合。
 */
export class InputController {
  private readonly canvas: HTMLCanvasElement;
  private readonly resetButton: HTMLButtonElement;
  private readonly callbacks: InputControllerCallbacks;

  private readonly keysDown = new Set<string>();
  private hasInteracted = false;
  private resetRequested = false;

  // カメラ回転（デルタ蓄積）
  private pendingYawDelta = 0;

  // PC マウス右ドラッグ回転
  private isRightMouseDragging = false;
  private lastMouseX = 0;

  // PC マウス左ドラッグ移動（オプション操作）
  private isLeftMouseDragging = false;
  private leftOriginX = 0;
  private leftOriginY = 0;
  private leftVecX = 0;
  private leftVecZ = 0;
  private leftMag = 0;

  // モバイルマルチタッチ管理
  private readonly activeTouches = new Map<number, { x: number; y: number }>();
  private moveTouchId: number | null = null;
  private touchOriginX = 0;
  private touchOriginY = 0;
  private touchVecX = 0;
  private touchVecZ = 0;
  private touchMag = 0;
  private lastTwoFingerAngle: number | null = null;

  // リセットボタン長押し状態
  private resetHoldActive = false;
  private resetHoldElapsed = 0;
  private resetHoldPointerId: number | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    resetButton: HTMLButtonElement,
    callbacks: InputControllerCallbacks
  ) {
    this.canvas = canvas;
    this.resetButton = resetButton;
    this.callbacks = callbacks;

    this.bindEvents();
  }

  private markFirstGestureSync(): void {
    if (!this.hasInteracted) {
      this.hasInteracted = true;
    }
    this.callbacks.onFirstGestureSync();
  }

  private bindEvents(): void {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    // PC マウス操作
    this.canvas.addEventListener('contextmenu', this.handleContextMenu);
    this.canvas.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('mouseup', this.handleMouseUp);

    // モバイルタッチ操作（passive: false でスクロール・ズーム暴発を完全抑止）
    this.canvas.addEventListener('touchstart', this.handleTouchStart, { passive: false });
    this.canvas.addEventListener('touchmove', this.handleTouchMove, { passive: false });
    this.canvas.addEventListener('touchend', this.handleTouchEnd, { passive: false });
    this.canvas.addEventListener('touchcancel', this.handleTouchEnd, { passive: false });

    // リセットボタン（PCはクリック即発動、タッチは0.35s長押しで誤爆防止）
    this.resetButton.addEventListener('pointerdown', this.handleResetPointerDown);
    window.addEventListener('pointerup', this.handleResetPointerUp);
    window.addEventListener('pointercancel', this.handleResetPointerUp);
  }

  private readonly handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      return;
    }

    const code = e.code;
    if (
      code === 'KeyW' ||
      code === 'KeyA' ||
      code === 'KeyS' ||
      code === 'KeyD' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      code === 'ShiftLeft' ||
      code === 'ShiftRight' ||
      code === 'KeyQ' ||
      code === 'KeyE'
    ) {
      this.keysDown.add(code);
      if (
        code === 'KeyW' ||
        code === 'KeyA' ||
        code === 'KeyS' ||
        code === 'KeyD' ||
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight'
      ) {
        // 最初の1歩と同一同期イベント内で AudioContext をアンロック
        this.markFirstGestureSync();
      }
    }

    if (code === 'KeyR' && !e.repeat) {
      this.markFirstGestureSync();
      this.resetRequested = true;
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.keysDown.delete(e.code);
  };

  private readonly handleBlur = (): void => {
    this.clearAllInputs();
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden) {
      this.clearAllInputs();
      this.callbacks.onVisibilityHidden();
    }
  };

  private clearAllInputs(): void {
    this.keysDown.clear();
    this.isRightMouseDragging = false;
    this.isLeftMouseDragging = false;
    this.leftVecX = 0;
    this.leftVecZ = 0;
    this.leftMag = 0;
    this.activeTouches.clear();
    this.moveTouchId = null;
    this.touchVecX = 0;
    this.touchVecZ = 0;
    this.touchMag = 0;
    this.lastTwoFingerAngle = null;
    this.cancelResetHold();
    this.callbacks.onVirtualStickUpdate({
      active: false,
      originX: 0,
      originY: 0,
      offsetX: 0,
      offsetY: 0,
    });
  }

  private readonly handleMouseDown = (e: MouseEvent): void => {
    if (e.button === 2) {
      this.isRightMouseDragging = true;
      this.lastMouseX = e.clientX;
    } else if (e.button === 0) {
      this.markFirstGestureSync();
      this.isLeftMouseDragging = true;
      this.leftOriginX = e.clientX;
      this.leftOriginY = e.clientY;
      this.leftVecX = 0;
      this.leftVecZ = 0;
      this.leftMag = 0;
    }
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (this.isRightMouseDragging) {
      const dx = e.clientX - this.lastMouseX;
      this.lastMouseX = e.clientX;
      this.pendingYawDelta -= dx * MOUSE_YAW_SENSITIVITY;
    }
    if (this.isLeftMouseDragging) {
      const dx = e.clientX - this.leftOriginX;
      const dy = e.clientY - this.leftOriginY;
      const dist = Math.hypot(dx, dy);
      if (dist > 4) {
        const clamped = Math.min(dist, STICK_MAX_RADIUS);
        const norm = clamped / STICK_MAX_RADIUS;
        this.leftVecX = dx / dist;
        this.leftVecZ = dy / dist;
        this.leftMag = norm;
      } else {
        this.leftVecX = 0;
        this.leftVecZ = 0;
        this.leftMag = 0;
      }
    }
  };

  private readonly handleMouseUp = (e: MouseEvent): void => {
    if (e.button === 2) {
      this.isRightMouseDragging = false;
    } else if (e.button === 0) {
      this.isLeftMouseDragging = false;
      this.leftVecX = 0;
      this.leftVecZ = 0;
      this.leftMag = 0;
    }
  };

  private readonly handleTouchStart = (e: TouchEvent): void => {
    e.preventDefault();
    this.markFirstGestureSync();

    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      this.activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
    }

    if (this.activeTouches.size === 1) {
      const first = e.changedTouches[0];
      this.moveTouchId = first.identifier;
      this.touchOriginX = first.clientX;
      this.touchOriginY = first.clientY;
      this.touchVecX = 0;
      this.touchVecZ = 0;
      this.touchMag = 0;
      this.lastTwoFingerAngle = null;
      this.callbacks.onVirtualStickUpdate({
        active: true,
        originX: this.touchOriginX,
        originY: this.touchOriginY,
        offsetX: 0,
        offsetY: 0,
      });
    } else if (this.activeTouches.size >= 2) {
      // 2本指に移行したら移動を即停止（時間を進めずに安全に見渡し可能）
      this.moveTouchId = null;
      this.touchVecX = 0;
      this.touchVecZ = 0;
      this.touchMag = 0;
      this.callbacks.onVirtualStickUpdate({
        active: false,
        originX: 0,
        originY: 0,
        offsetX: 0,
        offsetY: 0,
      });
      this.lastTwoFingerAngle = this.computeTwoFingerCenterX();
    }
  };

  private readonly handleTouchMove = (e: TouchEvent): void => {
    e.preventDefault();
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (this.activeTouches.has(t.identifier)) {
        this.activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
      }
    }

    if (this.activeTouches.size >= 2) {
      const centerX = this.computeTwoFingerCenterX();
      if (this.lastTwoFingerAngle !== null) {
        const dx = centerX - this.lastTwoFingerAngle;
        this.pendingYawDelta -= dx * TOUCH_YAW_SENSITIVITY;
      }
      this.lastTwoFingerAngle = centerX;
      return;
    }

    if (this.moveTouchId !== null) {
      const pos = this.activeTouches.get(this.moveTouchId);
      if (pos) {
        const dx = pos.x - this.touchOriginX;
        const dy = pos.y - this.touchOriginY;
        const dist = Math.hypot(dx, dy);
        const clamped = Math.min(dist, STICK_MAX_RADIUS);
        const norm = clamped / STICK_MAX_RADIUS;

        if (norm >= PHYSICS.INPUT_DEADZONE && dist > 1e-4) {
          this.touchVecX = dx / dist;
          this.touchVecZ = dy / dist;
          this.touchMag = norm;
        } else {
          this.touchVecX = 0;
          this.touchVecZ = 0;
          this.touchMag = 0;
        }

        const offsetX = dist > 1e-4 ? (dx / dist) * clamped : 0;
        const offsetY = dist > 1e-4 ? (dy / dist) * clamped : 0;
        this.callbacks.onVirtualStickUpdate({
          active: true,
          originX: this.touchOriginX,
          originY: this.touchOriginY,
          offsetX,
          offsetY,
        });
      }
    }
  };

  private readonly handleTouchEnd = (e: TouchEvent): void => {
    e.preventDefault();
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      this.activeTouches.delete(t.identifier);
      if (t.identifier === this.moveTouchId) {
        this.moveTouchId = null;
        this.touchVecX = 0;
        this.touchVecZ = 0;
        this.touchMag = 0;
      }
    }

    if (this.activeTouches.size < 2) {
      this.lastTwoFingerAngle = null;
    }

    if (this.activeTouches.size === 0) {
      this.callbacks.onVirtualStickUpdate({
        active: false,
        originX: 0,
        originY: 0,
        offsetX: 0,
        offsetY: 0,
      });
    }
  };

  private computeTwoFingerCenterX(): number {
    let sum = 0;
    let count = 0;
    for (const pos of this.activeTouches.values()) {
      sum += pos.x;
      count++;
      if (count === 2) break;
    }
    return count > 0 ? sum / count : 0;
  }

  private readonly handleResetPointerDown = (e: PointerEvent): void => {
    e.stopPropagation();
    this.markFirstGestureSync();

    if (e.pointerType === 'mouse') {
      // PCクリックは即時発動
      this.resetRequested = true;
      return;
    }

    // モバイルタッチは 0.35s 長押しで誤爆防止
    this.resetHoldActive = true;
    this.resetHoldElapsed = 0;
    this.resetHoldPointerId = e.pointerId;
    this.resetButton.classList.add('holding');
    this.callbacks.onResetHoldProgress(0);
  };

  private readonly handleResetPointerUp = (e: PointerEvent): void => {
    if (this.resetHoldActive && e.pointerId === this.resetHoldPointerId) {
      this.cancelResetHold();
    }
  };

  private cancelResetHold(): void {
    this.resetHoldActive = false;
    this.resetHoldElapsed = 0;
    this.resetHoldPointerId = null;
    this.resetButton.classList.remove('holding');
    this.callbacks.onResetHoldProgress(0);
  }

  public sample(dt: number): InputSnapshot {
    // リセットボタン長押し進捗
    if (this.resetHoldActive) {
      this.resetHoldElapsed += dt;
      const progress = Math.min(1.0, this.resetHoldElapsed / RESET_CONFIG.TOUCH_HOLD_SEC);
      this.callbacks.onResetHoldProgress(progress);
      if (progress >= 1.0) {
        this.resetRequested = true;
        this.cancelResetHold();
      }
    }

    // キーボード入力
    let kx = 0;
    let kz = 0;
    if (this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp')) kz -= 1;
    if (this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown')) kz += 1;
    if (this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft')) kx -= 1;
    if (this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight')) kx += 1;

    // Q/E カメラ回転
    if (this.keysDown.has('KeyQ')) this.pendingYawDelta += KEY_YAW_SPEED * dt;
    if (this.keysDown.has('KeyE')) this.pendingYawDelta -= KEY_YAW_SPEED * dt;

    let moveX = 0;
    let moveZ = 0;
    let magnitude = 0;

    const kLen = Math.hypot(kx, kz);
    if (kLen > 0) {
      moveX = kx / kLen;
      moveZ = kz / kLen;
      const isDash = this.keysDown.has('ShiftLeft') || this.keysDown.has('ShiftRight');
      magnitude = isDash ? 1.0 : 0.68;
    } else if (this.touchMag >= PHYSICS.INPUT_DEADZONE) {
      moveX = this.touchVecX;
      moveZ = this.touchVecZ;
      magnitude = this.touchMag;
    } else if (this.leftMag >= PHYSICS.INPUT_DEADZONE) {
      moveX = this.leftVecX;
      moveZ = this.leftVecZ;
      magnitude = this.leftMag;
    }

    const yawDelta = this.pendingYawDelta;
    this.pendingYawDelta = 0;

    const reset = this.resetRequested;
    this.resetRequested = false;

    return {
      moveX,
      moveZ,
      magnitude,
      cameraYawDelta: yawDelta,
      resetRequested: reset,
      hasInteracted: this.hasInteracted,
    };
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.canvas.removeEventListener('contextmenu', this.handleContextMenu);
    this.canvas.removeEventListener('mousedown', this.handleMouseDown);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('mouseup', this.handleMouseUp);
    this.canvas.removeEventListener('touchstart', this.handleTouchStart);
    this.canvas.removeEventListener('touchmove', this.handleTouchMove);
    this.canvas.removeEventListener('touchend', this.handleTouchEnd);
    this.canvas.removeEventListener('touchcancel', this.handleTouchEnd);
    this.resetButton.removeEventListener('pointerdown', this.handleResetPointerDown);
    window.removeEventListener('pointerup', this.handleResetPointerUp);
    window.removeEventListener('pointercancel', this.handleResetPointerUp);
  }
}
