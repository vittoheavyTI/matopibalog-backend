import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import React from 'react';
import { AuthProvider, useAuth } from './contexts/AuthContext';

// Regressão (2026-12-15): sessão expirava por inatividade, o dono logava de
// novo e o aviso "sessão expira em breve" da sessão ANTERIOR reaparecia logo
// após o login — o estado do aviso nunca era limpo no logout/login.
vi.mock('./api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  decodificarPayloadJwt: vi.fn(),
  renovarAccessToken: vi.fn(async () => ({ kind: 'success' })),
}));

import api, { decodificarPayloadJwt } from './api';
const mockApi = api as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const mockDecode = decodificarPayloadJwt as unknown as ReturnType<typeof vi.fn>;

const USUARIO = {
  id: 'u1', email: 'a@b.com', nome: 'Teste', tipo: 'gestor', status: 'ativo',
  is_super_admin: false, empresa_id: 'e1',
};

function Probe() {
  const { user, login, logout } = useAuth();
  return (
    <div>
      {user && <div data-testid="usuario">{user.nome}</div>}
      <button data-testid="btn-sair" onClick={() => { void logout('idle'); }}>Sair</button>
      <button data-testid="btn-entrar" onClick={() => { void login(); }}>Entrar</button>
    </div>
  );
}

describe('aviso de expiração de sessão não vaza para o login seguinte', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  test('aviso da sessão anterior não reaparece logo após logar novamente', async () => {
    const t0 = new Date('2026-12-15T23:39:00-03:00').getTime();
    vi.setSystemTime(t0);
    localStorage.setItem('auth_token', 'token-antigo');
    mockApi.get.mockResolvedValue({ data: USUARIO });
    mockApi.post.mockResolvedValue({ data: {} });
    // Token antigo expira em 7 min: sem atividade, aos ~5 min o aviso aparece
    // (restante <= 2 min e inatividade > 5 min).
    mockDecode.mockReturnValue({ exp: Math.floor((t0 + 7 * 60_000) / 1000) });

    render(<AuthProvider><Probe /></AuthProvider>);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByTestId('usuario')).toBeInTheDocument();
    expect(screen.queryByText(/expira em breve por inatividade/)).not.toBeInTheDocument();

    // 5 min e 15 s sem atividade: aviso da sessão atual aparece (correto).
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000 + 15_000); });
    expect(screen.getByText(/expira em breve por inatividade/)).toBeInTheDocument();

    // Sessão encerrada por inatividade e login novo com token válido e longe
    // de expirar: o aviso NÃO pode reaparecer.
    await act(async () => { fireEvent.click(screen.getByTestId('btn-sair')); });
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('usuario')).not.toBeInTheDocument();

    localStorage.setItem('auth_token', 'token-novo');
    mockDecode.mockReturnValue({ exp: Math.floor((Date.now() + 60 * 60_000) / 1000) });
    await act(async () => { fireEvent.click(screen.getByTestId('btn-entrar')); });
    await act(async () => { await Promise.resolve(); });

    expect(screen.getByTestId('usuario')).toBeInTheDocument();
    expect(screen.queryByText(/expira em breve por inatividade/)).not.toBeInTheDocument();

    // E continua sem aviso nos ciclos seguintes do timer.
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.queryByText(/expira em breve por inatividade/)).not.toBeInTheDocument();
  });
});
