import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// P0-1/P0-2 (Fase 0): Documentos respeita a transportadora selecionada.
// Trocar de contexto limpa lista/preview e resposta atrasada do contexto
// anterior não sobrescreve a tela — inclusive na sequência B→A→B.

const get = vi.fn();
const post = vi.fn();

vi.mock('./portalApi', async () => {
  const real = await vi.importActual<typeof import('./portalApi')>('./portalApi');
  return {
    ...real,
    default: {
      get: (...args: unknown[]) => get(...args),
      post: (...args: unknown[]) => post(...args),
    },
  };
});

import PortalDocumentos from './PortalDocumentos';
import { PortalAuthProvider, usePortalAuth } from './PortalAuthContext';

const CONTEXTO = {
  usuario: { id: 'u1', nome: 'Contato X', email: 'x@e.test' },
  embarcador: { id: 'org-x', nome: 'Fazendas X' },
  transportadoras: [
    { relationship_id: 'rel-a', nome: 'Transportadora A' },
    { relationship_id: 'rel-b', nome: 'Transportadora B' },
  ],
};

function doc(id: string, nome: string) {
  return {
    id, origem: 'ENVIADO_POR_MIM', nome, descricao: null,
    enviado_em: '2026-01-03T00:00:00Z', mime_type: 'application/pdf',
    request_id: `req-${id}`, pedido_referencia: `SOL-${id}`, pedido_titulo: 'Soja · Porto',
  };
}

function Seletor() {
  const { selecionarTransportadora, transportadoraAtiva } = usePortalAuth();
  return (
    <div>
      <span>ativa:{transportadoraAtiva?.relationship_id}</span>
      <button type="button" onClick={() => selecionarTransportadora('rel-a')}>ir-a</button>
      <button type="button" onClick={() => selecionarTransportadora('rel-b')}>ir-b</button>
    </div>
  );
}

function renderizar() {
  return render(
    <MemoryRouter>
      <PortalAuthProvider>
        <Seletor />
        <PortalDocumentos />
      </PortalAuthProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  localStorage.setItem('matopibalog_portal_token', 'token-fake');
  localStorage.setItem('matopibalog_portal_relacionamento', 'rel-a');
});
afterEach(() => { localStorage.clear(); });

describe('P0-1/P0-2 · Documentos por transportadora selecionada', () => {
  it('lista pede relationship_id do contexto e troca A→B recarrega sem misturar', async () => {
    get.mockImplementation((url: string, cfg?: { params?: Record<string, string> }) => {
      if (url.includes('/contexto')) return Promise.resolve({ data: CONTEXTO });
      const rel = cfg?.params?.relationship_id;
      return Promise.resolve({ data: { itens: rel === 'rel-b' ? [doc('b', 'Doc B')] : [doc('a', 'Doc A')] } });
    });
    renderizar();
    expect(await screen.findByText('Doc A')).toBeInTheDocument();
    expect(screen.queryByText('Doc B')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('ir-b'));
    expect(await screen.findByText('Doc B')).toBeInTheDocument();
    expect(screen.queryByText('Doc A')).not.toBeInTheDocument();
    const chamadas = get.mock.calls.filter(([u]) => String(u).endsWith('/documentos'));
    expect(chamadas.at(-1)?.[1]?.params?.relationship_id).toBe('rel-b');
  });

  it('troca de contexto fecha o preview aberto do contexto anterior', async () => {
    get.mockImplementation((url: string, cfg?: { params?: Record<string, string> }) => {
      if (url.includes('/contexto')) return Promise.resolve({ data: CONTEXTO });
      if (url.includes('/url')) return Promise.resolve({ data: { url: 'https://signed/a.pdf', mime_type: 'application/pdf' } });
      const rel = cfg?.params?.relationship_id;
      return Promise.resolve({ data: { itens: rel === 'rel-b' ? [doc('b', 'Doc B')] : [doc('a', 'Doc A')] } });
    });
    renderizar();
    expect(await screen.findByText('Doc A')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ver' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByText('ir-b'));
    expect(await screen.findByText('Doc B')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Doc A')).not.toBeInTheDocument();
  });

  it('B→A→B com respostas pendentes: resposta atrasada não sobrescreve o contexto atual', async () => {
    const pendentes: Array<{ rel: string; resolver: (v: unknown) => void }> = [];
    get.mockImplementation((url: string, cfg?: { params?: Record<string, string> }) => {
      if (url.includes('/contexto')) return Promise.resolve({ data: CONTEXTO });
      const rel = cfg?.params?.relationship_id || 'sem-rel';
      return new Promise((resolver) => { pendentes.push({ rel, resolver }); });
    });
    renderizar();
    expect(await screen.findByText('ativa:rel-a')).toBeInTheDocument();

    // B → A → B rapidamente, sem resolver nada no caminho.
    fireEvent.click(screen.getByText('ir-b'));
    fireEvent.click(screen.getByText('ir-a'));
    fireEvent.click(screen.getByText('ir-b'));
    expect(await screen.findByText('ativa:rel-b')).toBeInTheDocument();

    const itensDe = (rel: string) => ({
      data: { itens: rel === 'rel-b' ? [doc('b', 'Doc B')] : [doc('a', 'Doc A')] },
    });
    // Resolve fora de ordem: primeiro a última (B atual), depois as atrasadas.
    await act(async () => { pendentes.at(-1)?.resolver(itensDe(pendentes.at(-1)!.rel)); });
    expect(await screen.findByText('Doc B')).toBeInTheDocument();
    await act(async () => {
      for (const p of pendentes.slice(0, -1)) p.resolver(itensDe(p.rel));
    });
    expect(screen.getByText('Doc B')).toBeInTheDocument();
    expect(screen.queryByText('Doc A')).not.toBeInTheDocument();
  });
});
