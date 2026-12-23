import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import portalApi, { PORTAL_TOKEN_KEY } from './portalApi';
import { PortalAuthProvider, usePortalAuth } from './PortalAuthContext';

// P1-3 integrado: passa pelo interceptor REAL de portalApi (sem mock da
// instância). Adapter stub só simula a rede; quem remove o token e dispara
// portal:unauthorized é o interceptor de produção.
function Estado() {
  const { carregando, autenticado, aplicarSessao } = usePortalAuth();
  return <div><span>{carregando ? 'carregando' : autenticado ? 'autenticado' : 'login'}</span>
    <button onClick={() => void aplicarSessao('token-novo')}>entrar</button></div>;
}
const adapterOriginal = portalApi.defaults.adapter;
beforeEach(() => { localStorage.setItem(PORTAL_TOKEN_KEY, 'token-expirado'); });
afterEach(() => { portalApi.defaults.adapter = adapterOriginal; localStorage.clear(); });

describe('PortalAuthContext x interceptor real', () => {
  it('401 remove token e encerra carregando (volta ao login, sem travar)', async () => {
    portalApi.defaults.adapter = (config) => Promise.reject({
      response: { status: 401, data: {} }, config,
    });
    render(<PortalAuthProvider><Estado /></PortalAuthProvider>);
    await waitFor(() => expect(screen.getByText('login')).toBeInTheDocument());
    expect(localStorage.getItem(PORTAL_TOKEN_KEY)).toBeNull();
  });
  it('401 atrasado de token antigo não derruba sessão nova', async () => {
    let rejeitar!: (e: unknown) => void;
    portalApi.defaults.adapter = (config) => {
      if (String(config.url).includes('contexto') && (config as {portalToken?:string}).portalToken === 'token-novo')
        return Promise.resolve({ data: { usuario:{id:'u',nome:'U',email:'u@e'}, embarcador:{id:'o',nome:'O'}, transportadoras:[] }, status:200, statusText:'OK', headers:{}, config });
      return new Promise((_, rej) => { rejeitar = (e) => rej({ ...(e as object), config }); });
    };
    render(<PortalAuthProvider><Estado /></PortalAuthProvider>);
    await waitFor(() => expect(typeof rejeitar).toBe('function'));
    fireEvent.click(screen.getByText('entrar'));
    await waitFor(() => expect(screen.getByText('autenticado')).toBeInTheDocument());
    rejeitar({ response: { status: 401, data: {} } });
    await new Promise((r) => setTimeout(r, 50));
    expect(localStorage.getItem(PORTAL_TOKEN_KEY)).toBe('token-novo');
    expect(screen.getByText('autenticado')).toBeInTheDocument(); // estado React intacto
  });
  it('falha transitória 503 preserva token e encerra carregando', async () => {
    portalApi.defaults.adapter = (config) => Promise.reject({
      response: { status: 503, data: {} }, config,
    });
    render(<PortalAuthProvider><Estado /></PortalAuthProvider>);
    await waitFor(() => expect(screen.getByText('login')).toBeInTheDocument(), { timeout: 5000 });
    expect(localStorage.getItem(PORTAL_TOKEN_KEY)).toBe('token-expirado');
  });
});

describe('P1-3 multiplas requisicoes antigas pendentes', () => {
  it('3x 401 atrasados do token antigo nao derrubam a sessao nova nem disparam expiracao', async () => {
    const pendentes: Array<(e: unknown) => void> = [];
    let expiradas = 0;
    const ouvinte = () => { expiradas += 1; };
    window.addEventListener('portal:unauthorized', ouvinte);
    try {
      portalApi.defaults.adapter = (config) => {
        if (String(config.url).includes('contexto') && (config as { portalToken?: string }).portalToken === 'token-novo')
          return Promise.resolve({ data: { usuario: { id: 'u', nome: 'U', email: 'u@e' }, embarcador: { id: 'o', nome: 'O' }, transportadoras: [] }, status: 200, statusText: 'OK', headers: {}, config });
        return new Promise((_, rej) => { pendentes.push((e) => rej({ ...(e as object), config })); });
      };
      render(<PortalAuthProvider><Estado /></PortalAuthProvider>);
      await waitFor(() => expect(pendentes.length).toBe(1)); // validacao do token antigo
      // Duas chamadas de tela com o token antigo, ainda pendentes.
      const tela1 = portalApi.get('/portal/embarcador/solicitacoes').catch(() => null);
      const tela2 = portalApi.get('/portal/embarcador/documentos').catch(() => null);
      await waitFor(() => expect(pendentes.length).toBe(3));
      fireEvent.click(screen.getByText('entrar'));
      await waitFor(() => expect(screen.getByText('autenticado')).toBeInTheDocument());
      for (const rejeitar of pendentes) rejeitar({ response: { status: 401, data: {} } });
      await Promise.all([tela1, tela2]);
      await new Promise((r) => setTimeout(r, 50));
      expect(localStorage.getItem(PORTAL_TOKEN_KEY)).toBe('token-novo');
      expect(screen.getByText('autenticado')).toBeInTheDocument();
      expect(expiradas).toBe(0);
    } finally { window.removeEventListener('portal:unauthorized', ouvinte); }
  });

  it('multiplos 401 do token ATUAL disparam uma unica expiracao e voltam ao login', async () => {
    const pendentes: Array<(e: unknown) => void> = [];
    let expiradas = 0;
    const ouvinte = () => { expiradas += 1; };
    window.addEventListener('portal:unauthorized', ouvinte);
    try {
      portalApi.defaults.adapter = (config) => {
        if (String(config.url).includes('contexto'))
          return Promise.resolve({ data: { usuario: { id: 'u', nome: 'U', email: 'u@e' }, embarcador: { id: 'o', nome: 'O' }, transportadoras: [] }, status: 200, statusText: 'OK', headers: {}, config });
        return new Promise((_, rej) => { pendentes.push((e) => rej({ ...(e as object), config })); });
      };
      render(<PortalAuthProvider><Estado /></PortalAuthProvider>);
      await waitFor(() => expect(screen.getByText('autenticado')).toBeInTheDocument());
      const chamadas = [1, 2, 3].map(() => portalApi.get('/portal/embarcador/solicitacoes').catch(() => null));
      await waitFor(() => expect(pendentes.length).toBe(3));
      for (const rejeitar of pendentes) rejeitar({ response: { status: 401, data: {} } });
      await Promise.all(chamadas);
      await waitFor(() => expect(screen.getByText('login')).toBeInTheDocument());
      expect(localStorage.getItem(PORTAL_TOKEN_KEY)).toBeNull();
      expect(expiradas).toBe(1);
    } finally { window.removeEventListener('portal:unauthorized', ouvinte); }
  });

  it('evento de expiracao de token antigo e ignorado pelo React com sessao nova', async () => {
    portalApi.defaults.adapter = (config) => Promise.resolve({
      data: { usuario: { id: 'u', nome: 'U', email: 'u@e' }, embarcador: { id: 'o', nome: 'O' }, transportadoras: [] },
      status: 200, statusText: 'OK', headers: {}, config,
    });
    render(<PortalAuthProvider><Estado /></PortalAuthProvider>);
    await waitFor(() => expect(screen.getByText('autenticado')).toBeInTheDocument());
    localStorage.setItem(PORTAL_TOKEN_KEY, 'token-novo');
    window.dispatchEvent(new CustomEvent('portal:unauthorized', { detail: { token: 'token-expirado' } }));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByText('autenticado')).toBeInTheDocument();
    expect(localStorage.getItem(PORTAL_TOKEN_KEY)).toBe('token-novo');
  });
});
