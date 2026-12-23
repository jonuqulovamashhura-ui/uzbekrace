import { ECONOMY } from '../../shared/configuration/game';

export const money = (n: number) => `${n < 0 ? '−' : ''}${ECONOMY.CURRENCY}${Math.abs(Math.round(n)).toLocaleString('en-US')}`;

export function raceTime(ms: number | null | undefined) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const c = Math.floor((ms % 1000) / 10);
  return `${m}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

export const ordinal = (n: number) => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
};

export const keyLabel = (code: string) =>
  code.replace(/^Key/, '').replace(/^Digit/, '').replace('Arrow', '').replace('ShiftLeft', 'L-Shift').replace('ShiftRight', 'R-Shift')
    .replace('Space', 'Space').replace('Backquote', '`').replace('Escape', 'Esc');

export const isTouchDevice = () => typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0) && matchMedia('(pointer: coarse)').matches;
