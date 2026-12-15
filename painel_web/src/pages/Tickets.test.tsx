import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Tickets } from './Tickets';

const ticketBase = {
  id: 't1', numero: 1042, codigo: 'ML-1042', assunto: 'Boleto duplicado',
  descricao: 'Cliente recebeu dois boletos.', status: 'novo', etapa: 'novos',
  setor: 'Financeiro', categoria: 'pagamento', urgencia: 'alta', severidade: 'S2',
  empresa_id: 'e1', empresa_nome: 'Transportes Vale', solicitante_id: 'u1',
  solicitante_nome: 'Patrícia Almeida', responsavel_id: null, responsavel_nome: null,
  parte_sistema: 'Financeiro', contexto: {}, anexos_qtd: 1, mensagens_qtd: 2,
  criado_em: '2026-12-14T10:00:00Z', atualizado_em: '2026-12-14T10:00:00Z',
  sla: { pausado: false, encerrado: false, restante_min: 42, em_risco: true, estourado: false },
};
const detalhe = {
  ...ticketBase,
  mensagens: [], eventos: [], emails: [], anexos: [],
  solicitante: { id: 'u1', nome: 'Patrícia Almeida', email: 'patricia@vale.example', tipo: 'admin' },
  empresa: { id: 'e1', nome: 'Transportes Vale' },
  responsavel: null,
  contato: { whatsapp: 'https://wa.me/5577999990000', teams: 'https://teams.microsoft.com/l/chat/0/0?users=patricia%40vale.example' },
  permissoes: { super: true, fila: true, assign: true, pause: true },
};

vi.mock('../api', () => ({
  default: {
    get: vi.fn((url: string) => {
      if (url === '/tickets') {
        return Promise.resolve({
          data: {
            disponivel: true, fila: true, tickets: [ticketBase],
            indicadores: { novos: 1, vencendo: 1, vencidos: 0, sem_responsavel: 1, resolvidos: 0, abertos: 1, em_risco: 1, estourados: 0, comigo: 0 },
          },
        });
      }
      if (url === '/tickets/fila/responsaveis') {
        return Promise.resolve({ data: { responsaveis: [{ id: 'me', nome: 'Jordão Vittor', email: 'jordao@matopibalog.example' }] } });
      }
      if (url === '/tickets/t1') return Promise.resolve({ data: detalhe });
      if (url === '/tickets/gestores') return Promise.resolve({ data: { gestores: [{ id: 'g1', nome: 'Carlos Mendes', email: 'carlos@vale.example' }] } });
      return Promise.resolve({ data: {} });
    }),
    post: vi.fn(() => Promise.resolve({ data: { ok: true, enviado: false, motivo: 'desabilitado', para: { email: 'patricia@vale.example' } } })),
    put: vi.fn(() => Promise.resolve({ data: {} })),
  },
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: {
      uid: 'me', nome: 'Jordão Vittor', email: 'jordao@matopibalog.example',
      is_super_admin: true, effective_permissions: { 'tickets.view_all': true },
    },
  }),
}));

describe('Fila de tickets (evolução aprovada)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  test('balões de SLA, setores, colunas e chamado centralizado com e-mail dentro', async () => {
    render(<MemoryRouter><Tickets /></MemoryRouter>);
    expect(await screen.findByRole('button', { name: /SLA vencendo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /SLA vencido/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ver todos os tickets/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Todos os setores/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Novos/ })).toBeInTheDocument();
    expect(screen.getByText('Boleto duplicado')).toBeInTheDocument();
    // Sem botão redundante de outra aba dentro da página (Ctrl+clique e
    // botãozinho da sidebar fazem isso); sem Solicitar permissão na fila
    // (fica dentro da abertura); os três botões ficam numa linha.
    expect(screen.queryByRole('link', { name: /Abrir em outra aba/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Solicitar permissão$/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Novo ticket/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Definições SLA/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Configurações de e-mail/ })).toBeInTheDocument();
    // Sem botão genérico de e-mail na fila.
    expect(screen.queryByRole('button', { name: /Enviar e-mail/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Boleto duplicado'));
    const dialogo = await screen.findByRole('dialog', { name: /Chamado ML-1042/ });
    expect(dialogo).toBeInTheDocument();
    // Abre no corpo do chamado, não no e-mail.
    expect(screen.getByText(/Conversa e linha do tempo/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Adicionar imagens/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Adicionar documentos/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Enviar e-mail/ }));
    expect(await screen.findByText(/De \(analista — já configurado\)/)).toBeInTheDocument();
    expect(screen.getByText(/Para \(usuário cliente — já configurado\)/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Anexar imagens/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Anexar documentos/)).toBeInTheDocument();
  });

  test('menu dos três pontinhos e arrastar pede observação', async () => {
    render(<MemoryRouter><Tickets /></MemoryRouter>);
    await screen.findByText('Boleto duplicado');
    fireEvent.click(screen.getByRole('button', { name: /Funções do ticket ML-1042/ }));
    expect(await screen.findByRole('menu', { name: /Funções do ticket ML-1042/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pausar chamado/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Mudar setor/ })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    const cartao = screen.getByLabelText(/Ticket ML-1042/);
    const coluna = screen.getByRole('region', { name: 'Em atendimento' });
    const dataTransfer = { setData: vi.fn(), getData: () => 't1', effectAllowed: '' };
    fireEvent.dragStart(cartao, { dataTransfer });
    fireEvent.dragOver(coluna, { dataTransfer });
    fireEvent.drop(coluna, { dataTransfer });
    expect(await screen.findByText(/Explique o porquê na observação/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: /Mover para Em atendimento/ })).toBeDisabled());
  });

  test('abertura: técnico sem gestor, permissão com gestor, sem upgrade', async () => {
    render(<MemoryRouter><Tickets /></MemoryRouter>);
    await screen.findByText('Boleto duplicado');
    fireEvent.click(screen.getByRole('button', { name: /Novo ticket/ }));
    expect(await screen.findByRole('button', { name: /Chamado técnico \/ erro \/ dúvida/ })).toBeInTheDocument();
    expect(screen.getByText(/reconhecido automaticamente/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Gestor que aprova/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Permissão desejada/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Upgrade de plano/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Solicitar permissão \/ elevação/ }));
    expect(await screen.findByLabelText(/Gestor que aprova/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Permissão desejada/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Chamado técnico \/ erro \/ dúvida/ }));
    expect(screen.queryByLabelText(/Gestor que aprova/)).not.toBeInTheDocument();
  });

  test('menu perto do rodapé não estoura a tela, não trava a página e fecha ao rolar fora', async () => {
    render(<MemoryRouter><Tickets /></MemoryRouter>);
    await screen.findByText('Boleto duplicado');
    const cartao = screen.getByLabelText(/Ticket ML-1042/);
    // Botão direito perto do rodapé (jsdom: innerHeight 768): o menu tem
    // ~640px estimados, então o topo precisa subir para caber inteiro.
    fireEvent.contextMenu(cartao, { clientX: 900, clientY: 760 });
    const menu = await screen.findByRole('menu', { name: /Funções do ticket ML-1042/ });
    expect(Number.parseInt((menu as HTMLElement).style.top, 10)).toBeLessThanOrEqual(768 - 640 - 8);
    expect(menu.className).toContain('overflow-y-scroll');
    // Menu aberto não trava a rolagem da página.
    expect(document.body.style.overflow).not.toBe('hidden');
    // Rolar dentro do menu mantém aberto; rolar a página fecha.
    fireEvent.scroll(menu);
    expect(screen.getByRole('menu', { name: /Funções do ticket ML-1042/ })).toBeInTheDocument();
    fireEvent.scroll(document);
    await waitFor(() => expect(screen.queryByRole('menu', { name: /Funções do ticket ML-1042/ })).not.toBeInTheDocument());
    // Reabre e fecha clicando fora.
    fireEvent.click(screen.getByRole('button', { name: /Funções do ticket ML-1042/ }));
    expect(await screen.findByRole('menu', { name: /Funções do ticket ML-1042/ })).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByRole('menu', { name: /Funções do ticket ML-1042/ })).not.toBeInTheDocument());
  });
});
