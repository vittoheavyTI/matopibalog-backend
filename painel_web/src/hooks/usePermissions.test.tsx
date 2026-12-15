import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { usePermissions } from './usePermissions';

const authMock = vi.hoisted(() => ({
  user: {
    is_super_admin: false,
    effective_permissions: { 'fleet.view': true } as Record<string, boolean>,
    permission_template: null,
  },
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: authMock.user }),
}));

describe('usePermissions', () => {
  it('can/canAny têm identidade estável entre renders (sem loop de efeito)', () => {
    const { result, rerender } = renderHook(() => usePermissions());
    const primeira = result.current;
    rerender();
    rerender();
    expect(result.current.can).toBe(primeira.can);
    expect(result.current.canAny).toBe(primeira.canAny);
    expect(result.current.can('fleet.view')).toBe(true);
    expect(result.current.can('tickets.view_all')).toBe(false);
  });

  it('super-admin pode tudo; sem permissões efetivas nega (R1A)', () => {
    authMock.user = { is_super_admin: true, effective_permissions: {}, permission_template: null };
    const superHook = renderHook(() => usePermissions());
    expect(superHook.result.current.can('qualquer.coisa')).toBe(true);
    authMock.user = {
      is_super_admin: false,
      effective_permissions: undefined as unknown as Record<string, boolean>,
      permission_template: null,
    };
    const semEff = renderHook(() => usePermissions());
    expect(semEff.result.current.can('fleet.view')).toBe(false);
  });
});
