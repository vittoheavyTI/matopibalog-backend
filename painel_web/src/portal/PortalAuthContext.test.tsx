import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PortalAuthProvider, usePortalAuth } from './PortalAuthContext';
import portalApi, { PORTAL_TOKEN_KEY } from './portalApi';

// P1-3 (Fase 0): falha transitória (rede/timeout/5xx/429) ao restaurar ou
// renovar a sessão do portal NÃO desloga; 401/403 definitivo continua
// encerrando. A UI protegida segue fail-closed enquanto não valida.

function tokenExpirandoEm(minutos: number) {
  const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + minutos * 60 }))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `cabecalho.${payload}.assinatura`;
}

function Sonda() {
  const ctx = usePortalAuth() as any;
  return (
    <div>
      <p>{ctx.carregando ? 'carregando' : ctx.autenticado ? `autenticado:${ctx.usuario?.nome}` : 'sem-sessao'}</p>
      <p>{ctx.sessaoIndisponivel ? 'indisponivel' : 'disponivel'}</p>
      <button type="button" onClick={() => { void ctx.tentarNovamente?.(); }}>tentar</button>
      <button type="button" onClick={() => { void ctx.renovarSePreciso(); }}>renovar</button>
    </div>
  );
}

const contextoOk = {
  data: {
    usuario: { id: 'u1', nome: 'Embarcador Teste', email: 'emb@teste.local' },
    embarcador: { id: 'o1', nome: 'Org Teste' },
    transportadoras: [{ relationship_id: 'rel1', nome: 'Transportadora A' }],
  },
};
const erroHttp = (status: number) => Object.assign(new Error(`http ${status}`), { response: { status, data: {} } });
const erroRede = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });

describe('PortalAuthContext — P1-3 falha transitória não desloga', () => {
  beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it('5xx ao restaurar: repete, preserva o token e sinaliza indisponível; recupera sem novo login', async () => {
    localStorage.setItem(PORTAL_TOKEN_KEY, tokenExpirandoEm(60));
    const get = vi.spyOn(portalApi, 'get').mockRejectedValue(erroHttp(503));
    render(<PortalAuthProvider><Sonda /></PortalAuthProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(get.mock.calls.length).toBeGreaterThan(1); // repetiu a transitória
    expect(localStorage.getItem(PORTAL_TOKEN_KEY)).not.toBeNull(); // NÃO deslogou
    expect(screen.getByText('indisponivel')).toBeTruthy();
    expect(screen.getByText('sem-sessao')).toBeTruthy(); // fail-closed: sem UI protegida

    get.mockResolvedValue(contextoOk as any);
    fireEvent.click(screen.getByText('tentar'));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(screen.getByText('autenticado:Embarcador Teste')).toBeTruthy();
    expect(screen.getByText('disponivel')).toBeTruthy();
  });

  it('rede sem resposta ao restaurar também preserva o token', async () => {
    localStorage.setItem(PORTAL_TOKEN_KEY, tokenExpirandoEm(60));
    vi.spyOn(portalApi, 'get').mockRejectedValue(erroRede());
    render(<PortalAuthProvider><Sonda /></PortalAuthProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(localStorage.getItem(PORTAL_TOKEN_KEY)).not.toBeNull();
    expect(screen.getByText('indisponivel')).toBeTruthy();
  });

  it('401 definitivo ao restaurar encerra a sessão (token limpo, sem indisponível)', async () => {
    localStorage.setItem(PORTAL_TOKEN_KEY, tokenExpirandoEm(60));
    const get = vi.spyOn(portalApi, 'get').mockRejectedValue(erroHttp(401));
    render(<PortalAuthProvider><Sonda /></PortalAuthProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(get.mock.calls.length).toBe(1); // definitivo não repete
    expect(localStorage.getItem(PORTAL_TOKEN_KEY)).toBeNull();
    expect(screen.getByText('disponivel')).toBeTruthy();
    expect(screen.getByText('sem-sessao')).toBeTruthy();
  });

  it('renovação com falha transitória preserva o token e não martela o servidor', async () => {
    const token = tokenExpirandoEm(10); // dentro da janela de renovação (1h)
    localStorage.setItem(PORTAL_TOKEN_KEY, token);
    vi.spyOn(portalApi, 'get').mockResolvedValue(contextoOk as any);
    const post = vi.spyOn(portalApi, 'post').mockRejectedValue(erroRede());
    render(<PortalAuthProvider><Sonda /></PortalAuthProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(screen.getByText('autenticado:Embarcador Teste')).toBeTruthy();
    fireEvent.click(screen.getByText('renovar'));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    fireEvent.click(screen.getByText('renovar'));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(post.mock.calls.length).toBe(1); // backoff após falha transitória
    expect(localStorage.getItem(PORTAL_TOKEN_KEY)).toBe(token); // sessão preservada
    expect(screen.getByText('autenticado:Embarcador Teste')).toBeTruthy();
  });
});
