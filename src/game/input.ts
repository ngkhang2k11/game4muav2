import type { Vector2 } from './types';

export interface InputCallbacks {
  onStartPressed?: () => void;
  onAttackPressed?: () => void;
  onPauseToggle?: () => void;
  onMuteToggle?: () => void;
  onInteractPressed?: () => void;
  onSkillSlot?: (slotIndex: number) => void;
  onToggleCollection?: () => void;
}

const MOVEMENT_KEYS = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

const SKILL_KEY_SLOTS: Record<string, number> = {
  Digit1: 0,
  Digit2: 1,
  Digit3: 2,
  Digit4: 3,
  Digit5: 4,
  Digit6: 5,
  Numpad1: 0,
  Numpad2: 1,
  Numpad3: 2,
  Numpad4: 3,
  Numpad5: 4,
  Numpad6: 5,
};

const SKILL_CHAR_SLOTS: Record<string, number> = {
  '1': 0,
  '2': 1,
  '3': 2,
  '4': 3,
  '5': 4,
  '6': 5,
};

export function resolveSkillSlotFromKeyboardEvent(e: {
  code?: string;
  key?: string;
  keyCode?: number;
}): number | null {
  if (e.code && e.code in SKILL_KEY_SLOTS) {
    return SKILL_KEY_SLOTS[e.code];
  }
  if (e.key && e.key in SKILL_CHAR_SLOTS) {
    return SKILL_CHAR_SLOTS[e.key];
  }
  if (typeof e.keyCode === 'number') {
    if (e.keyCode >= 49 && e.keyCode <= 54) {
      return e.keyCode - 49;
    }
    if (e.keyCode >= 97 && e.keyCode <= 102) {
      return e.keyCode - 97;
    }
  }
  return null;
}

export class InputManager {
  private readonly keysHeld = new Set<string>();
  private touchVector: Vector2 = { x: 0, y: 0 };
  private callbacks: InputCallbacks;

  private readonly handleKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (MOVEMENT_KEYS.has(e.code)) {
      e.preventDefault();
      this.keysHeld.add(e.code);
      return;
    }

    if (e.repeat) return;

    const skillSlot = resolveSkillSlotFromKeyboardEvent(e);
    if (skillSlot !== null) {
      e.preventDefault();
      this.callbacks.onSkillSlot?.(skillSlot);
      return;
    }

    if (e.code === 'Escape' || e.code === 'KeyP') {
      e.preventDefault();
      this.callbacks.onPauseToggle?.();
    } else if (e.code === 'KeyM') {
      e.preventDefault();
      this.callbacks.onMuteToggle?.();
    } else if (e.code === 'KeyK') {
      e.preventDefault();
      this.callbacks.onToggleCollection?.();
    } else if (e.code === 'KeyE') {
      e.preventDefault();
      this.callbacks.onInteractPressed?.();
    } else if (e.code === 'KeyJ') {
      e.preventDefault();
      this.callbacks.onAttackPressed?.();
    } else if (e.code === 'Space') {
      e.preventDefault();
      this.callbacks.onStartPressed?.();
      this.callbacks.onAttackPressed?.();
    } else if (e.code === 'Enter') {
      this.callbacks.onStartPressed?.();
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent) => {
    this.keysHeld.delete(e.code);
  };

  private readonly handleClearInputs = () => {
    this.clearAll();
  };

  private readonly handleVisibilityChange = () => {
    if (document.hidden) {
      this.clearAll();
    }
  };

  constructor(callbacks: InputCallbacks = {}) {
    this.callbacks = callbacks;
    window.addEventListener('keydown', this.handleKeyDown, true);
    window.addEventListener('keyup', this.handleKeyUp, true);
    window.addEventListener('blur', this.handleClearInputs);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  setCallbacks(callbacks: InputCallbacks): void {
    this.callbacks = callbacks;
  }

  setTouchVector(x: number, y: number): void {
    this.touchVector.x = x;
    this.touchVector.y = y;
  }

  clearAll(): void {
    this.keysHeld.clear();
    this.touchVector.x = 0;
    this.touchVector.y = 0;
  }

  getMoveAxis(): Vector2 {
    let x = this.touchVector.x;
    let y = this.touchVector.y;

    if (this.keysHeld.has('KeyA') || this.keysHeld.has('ArrowLeft')) x -= 1;
    if (this.keysHeld.has('KeyD') || this.keysHeld.has('ArrowRight')) x += 1;
    if (this.keysHeld.has('KeyW') || this.keysHeld.has('ArrowUp')) y -= 1;
    if (this.keysHeld.has('KeyS') || this.keysHeld.has('ArrowDown')) y += 1;

    return { x, y };
  }

  destroy(): void {
    window.removeEventListener('keydown', this.handleKeyDown, true);
    window.removeEventListener('keyup', this.handleKeyUp, true);
    window.removeEventListener('blur', this.handleClearInputs);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
  }
}
