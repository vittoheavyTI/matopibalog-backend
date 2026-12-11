import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Regressão do flash pós-login: login() não desmonta a tela, card do login
// renderiza do cache sem skeleton, e logout preserva a logo global.
const getMock = vi.fn();
const postMock = vi.fn();
vi.mock('./api', () => ({
  default: { get: (...a: unknown[]) => getMock(...a), post: (...a: unknown[]) => postMock(...a) },
  decodificarPayloadJwt: () => null,
  renovarAccessToken: async () => ({ kind: 'success' }),
}));

import { AuthProvider, useAuth } from './contexts/AuthContext';
import { temCacheLoginConfig } from './hooks/useLoginConfig';

let auth: ReturnType<typeof useAuth> | null = null;
const Probe = () => { auth = useAuth(); return <div>tela-de-login-montada</div>; };

describe('flash do login — transição contínua', () => {
  beforeEach(() => { localStorage.clear(); getMock.mockReset(); postMock.mockReset(); auth = null; });

  it('login() mantém a tela montada durante /auth/me (sem página branca)', async () => {
    let resolveMe: (v: unknown) => void = () => {};
    getMock.mockImplementation(() => new Promise((r) => { resolveMe = r; }));
    render(<AuthProvider><Probe /></AuthProvider>);
    // restauração inicial sem token termina; tela aparece
    expect(await screen.findByText('tela-de-login-montada')).toBeTruthy();
    let loginPromise: Promise<unknown> = Promise.resolve();
    act(() => { loginPromise = auth!.login(); });
    // durante a hidratação a tela continua montada e inicializando=false
    expect(screen.getByText('tela-de-login-montada')).toBeTruthy();
    expect(auth!.inicializando).toBe(false);
    await act(async () => {
      resolveMe({ data: { id: '1', email: 'a@b.c', nome: 'A', tipo: 'admin', status: 'ativo' } });
      await loginPromise;
    });
    expect(auth!.user?.email).toBe('a@b.c');
    expect(screen.getByText('tela-de-login-montada')).toBeTruthy();
  });

  it('logout preserva logo global e limpa logo da empresa', async () => {
    getMock.mockResolvedValue({ data: {} });
    postMock.mockResolvedValue({ data: {} });
    localStorage.setItem('matopibalog_logo', 'data:image/png;base64,x');
    localStorage.setItem('matopibalog_empresa_logo', 'data:image/png;base64,y');
    render(<AuthProvider><Probe /></AuthProvider>);
    await screen.findByText('tela-de-login-montada');
    await act(async () => { await auth!.logout(); });
    expect(localStorage.getItem('matopibalog_logo')).toBeTruthy();
    expect(localStorage.getItem('matopibalog_empresa_logo')).toBeNull();
  });

  it('cache de config do login detectado (card imediato, sem skeleton)', () => {
    expect(temCacheLoginConfig()).toBe(false);
    localStorage.setItem('matopibalog_login_template', 'moderno');
    expect(temCacheLoginConfig()).toBe(true);
  });
});
