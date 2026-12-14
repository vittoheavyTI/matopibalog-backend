import { describe, it, expect, vi, afterEach } from 'vitest';
import { agendarIdle } from './idle';

describe('agendarIdle (latência pós-login)', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('usa requestIdleCallback quando existe e cancela', () => {
    const ric = vi.fn(() => 7);
    const cic = vi.fn();
    (window as any).requestIdleCallback = ric;
    (window as any).cancelIdleCallback = cic;
    const cb = vi.fn();
    const cancelar = agendarIdle(cb, 1500);
    expect(ric).toHaveBeenCalledWith(cb, { timeout: 1500 });
    cancelar();
    expect(cic).toHaveBeenCalledWith(7);
    delete (window as any).requestIdleCallback;
    delete (window as any).cancelIdleCallback;
  });

  it('sem requestIdleCallback cai para timer curto e respeita cancelamento', () => {
    vi.useFakeTimers();
    const cb = vi.fn();
    const cancelar = agendarIdle(cb, 2000);
    cancelar();
    vi.runAllTimers();
    expect(cb).not.toHaveBeenCalled();
    const cb2 = vi.fn();
    agendarIdle(cb2, 2000);
    vi.advanceTimersByTime(500);
    expect(cb2).toHaveBeenCalledTimes(1);
  });
});
