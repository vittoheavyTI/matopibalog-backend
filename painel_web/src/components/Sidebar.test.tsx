import { describe, test, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from './Sidebar';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { is_super_admin: false } }) }));
vi.mock('../hooks/useAreaAuthority', () => ({ useAreaAuthority: () => ({ podeContratacao: false }) }));
vi.mock('../hooks/useContratacaoStatus', () => ({ useContratacaoStatus: () => ({ pendenciaObrigatoria: false }) }));
vi.mock('../hooks/usePortalGovernanca', () => ({ usePortalGovernanca: () => ({ governanca: null }) }));
vi.mock('../api', () => ({ default: { get: vi.fn(() => Promise.reject(new Error('offline'))), put: vi.fn() } }));

describe('Sidebar aprovada', () => {
  test('marca, pílula ativa e recolher preservam navegação', () => {
    render(<MemoryRouter initialEntries={['/']}><Sidebar /></MemoryRouter>);
    expect(screen.getByText('Matopiba Log')).toBeTruthy();
    expect(screen.getByText('Operação sob controle')).toBeTruthy();
    const frota = screen.getByRole('link', { name: /Dashboard/ });
    expect(frota.getAttribute('href')).toBe('/');
    expect(frota.className).toContain('rounded-full');
    expect(frota.className).toContain('bg-emerald-600');
    fireEvent.click(screen.getByRole('button', { name: 'Recolher menu' }));
    expect(screen.getByRole('button', { name: 'Expandir menu' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Dashboard/ }).getAttribute('title')).toContain('Dashboard');
  });
});
