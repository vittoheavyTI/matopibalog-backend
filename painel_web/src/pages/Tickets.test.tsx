import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { movendoParaSubmenu, Tickets } from './Tickets';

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
  contato: { whatsapp: 'https://wa.me/5577999990000', whatsapp_disponivel: true, whatsapp_motivo: null, teams: 'https://teams.microsoft.com/l/chat/0/0?users=patricia%40vale.example' },
  permissoes: { super: true, fila: true, assign: true, pause: true },
};

let detalheAtual: any = detalhe;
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
      if (url === '/tickets/t1') return Promise.resolve({ data: detalheAtual });
      if (url === '/tickets/ranking/analistas') {
        return Promise.resolve({ data: { disponivel: true, regra: 'Só aprovado.', ranking: [{ analista_id: 'a1', nome: 'Ana', media_analista: 5, media_sistema: 4, avaliacoes: 1, resolveu_pct: 100, resolvidos: 1, reabertura_pct: 0, sla_pct: 100 }] } });
      }
      if (url === '/tickets/feedback/fila') {
        return Promise.resolve({ data: { disponivel: true, feedbacks: [{ id: 'f1', ticket_codigo: 'ML-1042', ticket_assunto: 'Boleto', solicitante_nome: 'Patrícia', analista_nome: 'Ana', nota_analista: 5, nota_sistema: 4, resolveu: true, status: 'pendente', comentario: 'Ótimo' }] } });
      }
      if (url === '/tickets/sla/definicoes') {
        const sev = { primeira_resposta_min: 15, resolucao_min: 240 };
        return Promise.resolve({ data: { definicoes: { S1: sev, S2: sev, S3: sev, S4: sev, reabertura_prazo_dias: 7, avaliacao_prazo_dias: 30, reabertura_destino: 'mesmo_analista' } } });
      }
      if (url === '/tickets/email/configuracao') {
        return Promise.resolve({ data: { envio_habilitado: true, provedor_configurado: true, remetente: 'Matopiba Log', automatico: [], templates: {}, modelos: {} } });
      }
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
  beforeEach(() => { vi.clearAllMocks(); detalheAtual = detalhe; });

  test('balões de SLA, setores, colunas e chamado centralizado com e-mail dentro', async () => {
    render(<MemoryRouter><Tickets /></MemoryRouter>);
    expect(await screen.findByRole('button', { name: /SLA vencendo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /SLA vencido/ })).toBeInTheDocument();
    const baloes = screen.getByRole('group', { name: /Balões de SLA e fila/ });
    expect(within(baloes).getByRole('button', { name: /Ver todos os tickets/ })).toBeInTheDocument();
    expect(baloes.className).toContain('xl:grid-cols-6');
    expect(screen.queryByText(/Mostrando todos os tickets/)).not.toBeInTheDocument();
    // lg (não variante arbitrária): no CSS gerado, min-[1150px] vinha
    // antes de md e era sobrescrito — falso positivo com sidebar aberta.
    expect(screen.getByLabelText(/Colunas de tickets por etapa/).className).toContain('lg:grid-cols-4');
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
    expect(screen.getByRole('link', { name: /^WhatsApp$/ })).toHaveAttribute('href', '/conversas?ticket=t1');
    expect(screen.getByRole('link', { name: /Teams/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Enviar e-mail/ }));
    expect(await screen.findByText(/De \(analista — já configurado\)/)).toBeInTheDocument();
    expect(screen.getByText(/Para \(usuário cliente — já configurado\)/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Anexar imagens/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Anexar documentos/)).toBeInTheDocument();
  });

  test('WhatsApp nao some sem telefone valido e Teams permanece', async () => {
    detalheAtual = { ...detalhe, contato: { whatsapp: null, whatsapp_disponivel: false, whatsapp_motivo: 'sem_telefone', teams: detalhe.contato.teams } };
    render(<MemoryRouter><Tickets /></MemoryRouter>);
    fireEvent.click(await screen.findByText('Boleto duplicado'));
    const botao = await screen.findByRole('button', { name: /WhatsApp indisponível/ });
    expect(botao).toBeDisabled();
    expect(botao).toHaveTextContent('WhatsApp (sem telefone)');
    expect(screen.getByRole('link', { name: /Teams/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Enviar e-mail/ })).toBeInTheDocument();
  });

  test('uma área por vez: botões trocam a página sem empilhar, fila volta pelo botão', async () => {
    render(<MemoryRouter><Tickets /></MemoryRouter>);
    await screen.findByText('Boleto duplicado');
    // Ordem pedida: Novo, Fila de tickets, Definições SLA, Ranking, Validar, E-mail.
    const botoes = within(screen.getByRole('group', { name: /Áreas da fila/ })).getAllByRole('button')
      .map((b) => b.textContent?.trim());
    expect(botoes).toEqual([
      'Novo ticket', 'Fila de tickets', 'Definições SLA (super-admin)',
      'Ranking de atendimentos', 'Validar feedbacks', 'Configurações de e-mail',
    ]);

    fireEvent.click(screen.getByRole('button', { name: /Ranking de atendimentos/ }));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Ranking de atendimentos' })).toBeInTheDocument());
    expect(screen.queryByText('Boleto duplicado')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Validar feedbacks/ }));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Validação de feedbacks' })).toBeInTheDocument());
    expect(screen.queryByRole('region', { name: 'Ranking de atendimentos' })).not.toBeInTheDocument();
    expect(screen.queryByText('Boleto duplicado')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Definições SLA/ }));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Definições de SLA' })).toBeInTheDocument());
    expect(screen.queryByRole('region', { name: 'Validação de feedbacks' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Configurações de e-mail/ }));
    await waitFor(() => expect(screen.getByRole('region', { name: /Configurações de e-mail/ })).toBeInTheDocument());
    expect(screen.queryByRole('region', { name: 'Definições de SLA' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Novo ticket/ }));
    expect(await screen.findByRole('form', { name: /Abrir chamado/ })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Configurações de e-mail/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Boleto duplicado')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Fila de tickets$/ }));
    expect(await screen.findByText('Boleto duplicado')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: /Abrir chamado/ })).not.toBeInTheDocument();

    // Buscar ticket no mesmo modelo visual do select de prioridades.
    const busca = screen.getByLabelText('Buscar tickets');
    expect(busca.className).toContain('min-h-10');
    expect(busca.className).toContain('bg-white');
    expect(busca.className).toContain('border-gray-200');

    // Responsável digitável: filtra pelo nome, seleciona no teclado e limpa.
    const resp = screen.getByRole('combobox', { name: /Filtrar por responsável/ });
    fireEvent.focus(resp);
    fireEvent.change(resp, { target: { value: 'jordao' } });
    expect(await screen.findByRole('option', { name: /Jordão Vittor/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Sem responsável/ })).not.toBeInTheDocument();
    fireEvent.keyDown(resp, { key: 'Enter' });
    expect(resp).toHaveValue('Jordão Vittor (você)');
    fireEvent.click(screen.getByRole('button', { name: /Limpar filtro de responsável/ }));
    expect(resp).toHaveValue('');
    expect(await screen.findByText('Boleto duplicado')).toBeInTheDocument();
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

  test('triângulo seguro mantém submenu no caminho diagonal e sem texto de orientação', async () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
      })),
    });
    const { container } = render(<MemoryRouter><Tickets /></MemoryRouter>);
    await screen.findByText('Boleto duplicado');
    fireEvent.click(screen.getByRole('button', { name: /Funções do ticket ML-1042/ }));
    expect(await screen.findByRole('menu', { name: /Funções do ticket ML-1042/ })).toBeInTheDocument();
    expect(screen.queryByText(/Passe o mouse nas opções/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Ticket de outro analista não pode ser assumido/)).not.toBeInTheDocument();

    vi.useFakeTimers();
    try {
      const pausar = screen.getByRole('button', { name: /Pausar chamado/ });
      const resolver = screen.getByRole('button', { name: /Resolver ticket/ });
      fireEvent.mouseEnter(pausar, { clientX: 250, clientY: 430 });
      const submenu = container.querySelector('[data-menu-ticket="submenu"]') as HTMLElement;
      expect(submenu).toBeInTheDocument();
      vi.spyOn(submenu, 'getBoundingClientRect').mockReturnValue({
        x: 540, y: 300, left: 540, right: 788, top: 300, bottom: 600,
        width: 248, height: 300, toJSON: () => ({}),
      } as DOMRect);

      // Diagonal atravessando o item vizinho a caminho do submenu:
      // não fecha na hora e entrar no submenu cancela a troca.
      fireEvent.mouseMove(pausar, { clientX: 250, clientY: 430 });
      fireEvent.mouseEnter(resolver, { clientX: 285, clientY: 450 });
      expect(screen.getByRole('button', { name: 'Aguardando cliente' })).toBeInTheDocument();
      fireEvent.mouseEnter(submenu, { clientX: 545, clientY: 460 });
      act(() => { vi.advanceTimersByTime(1000); });
      expect(screen.getByRole('button', { name: 'Aguardando cliente' })).toBeInTheDocument();
      // Passar o mouse numa opção do submenu também não o fecha.
      fireEvent.mouseEnter(screen.getByRole('button', { name: 'Aguardando cliente' }), { clientX: 600, clientY: 330 });
      expect(screen.getByRole('button', { name: 'Aguardando cliente' })).toBeInTheDocument();

      // Parando no item vizinho, a troca acontece depois do respiro.
      fireEvent.mouseEnter(pausar, { clientX: 250, clientY: 430 });
      fireEvent.mouseMove(pausar, { clientX: 250, clientY: 430 });
      fireEvent.mouseEnter(resolver, { clientX: 285, clientY: 450 });
      act(() => { vi.advanceTimersByTime(349); });
      expect(screen.getByRole('button', { name: 'Aguardando cliente' })).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.queryByRole('button', { name: 'Aguardando cliente' })).not.toBeInTheDocument();

      // Voltar do submenu para área sem item do menu principal fecha
      // depois do mesmo respiro, sem ficar preso aberto.
      fireEvent.mouseEnter(pausar, { clientX: 250, clientY: 430 });
      const submenu2 = container.querySelector('[data-menu-ticket="submenu"]') as HTMLElement;
      expect(submenu2).toBeInTheDocument();
      fireEvent.mouseLeave(submenu2, { relatedTarget: screen.getByText(/ML-1042 · Financeiro/) });
      act(() => { vi.advanceTimersByTime(349); });
      expect(screen.getByRole('button', { name: 'Aguardando cliente' })).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.queryByRole('button', { name: 'Aguardando cliente' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('movendoParaSubmenu (triângulo seguro)', () => {
  const direita = { left: 540, right: 788, top: 300, bottom: 600 };
  const esquerda = { left: 12, right: 260, top: 300, bottom: 600 };

  test('diagonal em direção ao submenu mantém; vertical não', () => {
    expect(movendoParaSubmenu({ x: 250, y: 430 }, { x: 285, y: 450 }, direita)).toBe(true);
    expect(movendoParaSubmenu({ x: 250, y: 430 }, { x: 250, y: 470 }, direita)).toBe(false);
    expect(movendoParaSubmenu({ x: 250, y: 430 }, { x: 220, y: 450 }, direita)).toBe(false);
  });

  test('funciona com submenu abrindo para a esquerda', () => {
    expect(movendoParaSubmenu({ x: 550, y: 430 }, { x: 515, y: 450 }, esquerda)).toBe(true);
    expect(movendoParaSubmenu({ x: 550, y: 430 }, { x: 550, y: 470 }, esquerda)).toBe(false);
  });
});
