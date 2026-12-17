import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Tickets } from './Tickets';

const ticket = {
  id: 't1', numero: 1004, codigo: 'ML-1004', assunto: 'Teste real whatsapp',
  descricao: 'Teste', status: 'em_atendimento', etapa: 'atendimento',
  setor: 'Operação/Fretes', urgencia: 'normal', empresa_nome: 'Transportadora Bravo',
  solicitante_id: 'cli', solicitante_nome: 'Janaína', responsavel_id: 'ana',
  responsavel_nome: 'Jordão Vittor', parte_sistema: 'Mesa de Frete', contexto: {},
  criado_em: '2026-12-16T21:46:50Z', atualizado_em: '2026-12-17T01:44:06Z',
  sla: { pausado: false, encerrado: false, restante_min: 4080, estourado: false },
};
const detalhe = {
  ...ticket, mensagens: [], emails: [], anexos: [],
  eventos: [{ id: 'e1', tipo: 'assumir', autor_id: 'ana', autor_nome: 'Jordão Vittor', criado_em: '2026-12-17T01:44:06Z' }],
  solicitante: { id: 'cli', nome: 'Janaína' }, empresa: { id: 'e1', nome: 'Transportadora Bravo' },
  responsavel: { id: 'ana', nome: 'Jordão Vittor' },
  contato: { whatsapp_disponivel: false }, permissoes: { super: false, fila: false },
};
let usuario: any;
let ticketAtual: any = ticket;
vi.mock('../api', () => ({
  default: {
    get: vi.fn((url: string) => {
      if (url === '/tickets') return Promise.resolve({ data: { disponivel: true, tickets: [ticketAtual], indicadores: {} } });
      if (url === '/tickets/t1') return Promise.resolve({ data: detalhe });
      if (url === '/tickets/fila/responsaveis') return Promise.resolve({ data: { responsaveis: [{ id: 'me', nome: 'Jordão Vittor' }] } });
      return Promise.resolve({ data: {} });
    }),
    post: vi.fn(() => Promise.resolve({ data: { ok: true } })),
    put: vi.fn(() => Promise.resolve({ data: {} })),
  },
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: usuario }) }));

describe('Meus chamados e movimentação sem recarregar', () => {
  beforeEach(() => { vi.clearAllMocks(); ticketAtual = ticket; });

  test('cliente: card inteiro abre, sem Outra aba, Status e analista visíveis', async () => {
    usuario = { uid: 'cli', nome: 'Janaína', effective_permissions: {} };
    render(<MemoryRouter><Tickets /></MemoryRouter>);
    const card = await screen.findByRole('button', { name: /Abrir chamado ML-1004/ });
    expect(card).toHaveTextContent('Status: Em atendimento');
    expect(card).toHaveTextContent('Analista responsável: Jordão Vittor');
    expect(screen.queryByText(/Outra aba/)).not.toBeInTheDocument();
    fireEvent.click(card);
    expect((await screen.findAllByText('Status: Em atendimento')).length).toBeGreaterThan(1);
    expect(screen.getAllByText(/Analista responsável: Jordão Vittor/).length).toBeGreaterThan(1);
    expect(screen.getByText(/Assumido · por Jordão Vittor/)).toBeInTheDocument();
  });

  test('fila: atribuir a mim pelo menu não abre detalhe nem mostra carregando', async () => {
    ticketAtual = { ...ticket, status: 'novo', etapa: 'novos', responsavel_id: null, responsavel_nome: null };
    usuario = { uid: 'me', nome: 'Jordão Vittor', is_super_admin: true, effective_permissions: { 'tickets.view_all': true } };
    render(<MemoryRouter><Tickets /></MemoryRouter>);
    const botao = await screen.findByRole('button', { name: /Funções do ticket ML-1004/ });
    fireEvent.click(botao);
    fireEvent.click(await screen.findByRole('button', { name: /Atribuir a mim/ }));
    await waitFor(() => expect(screen.queryByText('Carregando chamados…')).not.toBeInTheDocument());
    expect(screen.queryByRole('dialog', { name: /Chamado ML-1004/ })).not.toBeInTheDocument();
    expect(screen.getByText('Teste real whatsapp')).toBeInTheDocument();
  });
});

describe('escopo do analista', () => {
  test('analista não vê Todos os responsáveis; super-admin vê', async () => {
    usuario = { uid: 'me', nome: 'Ana Analista', effective_permissions: { 'tickets.view_all': true } };
    const { unmount } = render(<MemoryRouter><Tickets /></MemoryRouter>);
    expect(await screen.findByText('Teste real whatsapp')).toBeInTheDocument();
    expect(screen.queryByLabelText('Filtrar por responsável')).not.toBeInTheDocument();
    unmount();
    usuario = { uid: 'me', nome: 'Jordão Vittor', is_super_admin: true, effective_permissions: { 'tickets.view_all': true } };
    render(<MemoryRouter><Tickets /></MemoryRouter>);
    expect(await screen.findByLabelText('Filtrar por responsável')).toBeInTheDocument();
  });
});
