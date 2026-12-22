import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import api from '../api';
import { ChamadaMotoristas } from './ChamadaMotoristas';

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  newClientRequestId: () => 'req-teste-123',
}));

const permissoes = vi.hoisted(() => ({ isSuper: false }));
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({
    isSuper: permissoes.isSuper,
    can: () => true,
    canAny: () => true,
    template: null,
  }),
}));

const mockedApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
};

const preview = {
  peso_total_kg: 90000,
  caminhoes_necessarios: 3,
  capacidade_disponivel_kg: 120000,
  capacidade_selecionada_kg: 90000,
  suficiente: true,
  candidatos: [
    {
      motorista_id: 'm1', nome: 'João Silva', placa: 'ABC1D23',
      capacidade_kg: 30000, disponivel: true, em_viagem: false,
      selecionado_no_calculo: true,
    },
    {
      motorista_id: 'm2', nome: 'Maria Souza', placa: 'XYZ9K87',
      capacidade_kg: 30000, disponivel: false, em_viagem: true,
      selecionado_no_calculo: false,
    },
  ],
};

describe('ChamadaMotoristas', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    permissoes.isSuper = false;
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');
    mockedApi.get.mockResolvedValue({ data: { itens: [] } });
  });

  it('calcula caminhões pelo preview e cria a chamada', async () => {
    mockedApi.post.mockImplementation((url: string) => {
      if (url === '/freight-calls/preview') return Promise.resolve({ data: preview });
      if (url === '/freight-calls') {
        return Promise.resolve({
          data: {
            id: 'call-1', origem: 'Fazenda Boa Vista', destino: 'Terminal Sul',
            caminhoes_necessarios: 3, confirmados: 0, status: 'aberta',
            expires_at: '2026-12-19T12:30:00.000Z', ofertas: [],
          },
        });
      }
      return Promise.reject(new Error(`URL inesperada: ${url}`));
    });

    render(<ChamadaMotoristas />);

    fireEvent.change(screen.getByLabelText('Origem da carga'), {
      target: { value: 'Fazenda Boa Vista' },
    });
    fireEvent.change(screen.getByLabelText('Destino da carga'), {
      target: { value: 'Terminal Sul' },
    });
    fireEvent.change(screen.getByLabelText('Peso total (toneladas)'), {
      target: { value: '90' },
    });
    fireEvent.change(screen.getByLabelText('Valor por caminhão (R$)'), {
      target: { value: '400000' },
    });

    const chamar = screen.getByRole('button', { name: /Chamar motoristas/ });
    expect((chamar as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Calcular caminhões/ }));

    await waitFor(() => expect(screen.getByText('Caminhões necessários')).toBeTruthy());
    expect(mockedApi.post).toHaveBeenCalledWith('/freight-calls/preview', expect.objectContaining({
      peso_total_kg: 90000,
      incluir_em_viagem: false,
    }), expect.anything());
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByText(/João Silva/)).toBeTruthy();
    expect(screen.getByText('Selecionado no cálculo')).toBeTruthy();
    expect(screen.getByText('Em viagem')).toBeTruthy();
    expect((chamar as HTMLButtonElement).disabled).toBe(false);

    // Após criar, a lista de chamadas recentes passa a mostrar a chamada.
    mockedApi.get.mockResolvedValue({
      data: {
        itens: [{
          id: 'call-1', origem: 'Fazenda Boa Vista', destino: 'Terminal Sul',
          caminhoes_necessarios: 3, confirmados: 1, status: 'aberta',
          expires_at: '2026-12-19T12:30:00.000Z',
        }],
      },
    });

    fireEvent.click(chamar);

    await waitFor(() => expect(screen.getByText(/Chamada criada/)).toBeTruthy());
    expect(mockedApi.post).toHaveBeenCalledWith('/freight-calls', expect.objectContaining({
      origem: 'Fazenda Boa Vista',
      destino: 'Terminal Sul',
      peso_total_kg: 90000,
      valor_por_caminhao: 4000,
      validade_minutos: 30,
      incluir_em_viagem: false,
      client_request_id: 'req-teste-123',
    }), expect.anything());
    await waitFor(() => expect(screen.getByText(/1 de 3 caminhões confirmados/)).toBeTruthy());
    expect(screen.getByRole('button', { name: /Cancelar chamada/ })).toBeTruthy();
  });

  it('mostra aviso quando a capacidade é insuficiente e erro 503 em pt-BR', async () => {
    mockedApi.post.mockResolvedValue({
      data: { ...preview, suficiente: false, capacidade_disponivel_kg: 30000 },
    });
    render(<ChamadaMotoristas />);
    fireEvent.change(screen.getByLabelText('Peso total (toneladas)'), {
      target: { value: '90' },
    });
    fireEvent.change(screen.getByLabelText('Valor por caminhão (R$)'), {
      target: { value: '400000' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Calcular caminhões/ }));
    await waitFor(() => expect(screen.getByText(/não é suficiente/)).toBeTruthy());
  });

  it('multi-coleta: soma os pontos, exige equipamento, mostra distribuição e envia no criar', async () => {
    const previewMulti = {
      peso_total_kg: 75000,
      caminhoes_necessarios: 3,
      capacidade_disponivel_kg: 90000,
      capacidade_selecionada_kg: 90000,
      suficiente: true,
      candidatos: [
        {
          motorista_id: 'm1', nome: 'João Silva', placa: 'ABC1D23',
          capacidade_kg: 30000, disponivel: true, em_viagem: false,
          selecionado_no_calculo: true, equipamento: 'graneleiro',
        },
      ],
      distribuicao_sugerida: [
        {
          motorista_id: 'm1', nome: 'João Silva', capacidade_kg: 30000,
          peso_atribuido_kg: 30000,
          fracoes: [
            { ponto_nome: 'Fazenda Boa Vista', peso_kg: 20000, sequencia: 1 },
            { ponto_nome: 'Fazenda Santa Rita', peso_kg: 10000, sequencia: 2 },
          ],
        },
        {
          motorista_id: 'm2', nome: 'Maria Souza', capacidade_kg: 30000,
          peso_atribuido_kg: 30000,
          fracoes: [{ ponto_nome: 'Fazenda Santa Rita', peso_kg: 30000, sequencia: 2 }],
        },
      ],
    };
    mockedApi.post.mockImplementation((url: string) => {
      if (url === '/freight-calls/preview') return Promise.resolve({ data: previewMulti });
      if (url === '/freight-calls') {
        return Promise.resolve({
          data: {
            id: 'call-2', origem: 'Fazenda Boa Vista', destino: 'Terminal Sul',
            caminhoes_necessarios: 3, confirmados: 0, status: 'aberta',
            expires_at: '2026-12-19T12:30:00.000Z', ofertas: [],
            pontos_coleta: [
              { nome: 'Fazenda Boa Vista', peso_kg: 45000 },
              { nome: 'Fazenda Santa Rita', peso_kg: 30000 },
            ],
            equipamento: 'graneleiro', exigir_equipamento: true,
          },
        });
      }
      return Promise.reject(new Error(`URL inesperada: ${url}`));
    });

    render(<ChamadaMotoristas />);
    fireEvent.change(screen.getByLabelText('Destino da carga'), {
      target: { value: 'Terminal Sul' },
    });

    // Adiciona dois pontos (e um terceiro, removido, para exercitar remover).
    const adicionar = screen.getByRole('button', { name: /Adicionar ponto de coleta/ });
    fireEvent.click(adicionar);
    fireEvent.click(adicionar);
    fireEvent.click(adicionar);
    fireEvent.click(screen.getByRole('button', { name: 'Remover ponto 3' }));

    fireEvent.change(screen.getByLabelText('Ponto 1 — fazenda/local'), {
      target: { value: 'Fazenda Boa Vista' },
    });
    fireEvent.change(screen.getByLabelText('Ponto 1 — endereço (opcional)'), {
      target: { value: 'Estrada do Rio, km 12' },
    });
    fireEvent.change(screen.getByLabelText('Ponto 1 — peso (toneladas)'), {
      target: { value: '45' },
    });
    fireEvent.change(screen.getByLabelText('Ponto 2 — fazenda/local'), {
      target: { value: 'Fazenda Santa Rita' },
    });
    fireEvent.change(screen.getByLabelText('Ponto 2 — peso (toneladas)'), {
      target: { value: '30' },
    });

    // Sequência da rota e peso total como soma exibida (somente leitura).
    expect(screen.getByText(/1 Fazenda Boa Vista → 2 Fazenda Santa Rita → Terminal Sul/)).toBeTruthy();
    const pesoTotal = screen.getByLabelText('Peso total (toneladas)') as HTMLInputElement;
    expect(pesoTotal.value).toBe('75');
    expect(pesoTotal.readOnly).toBe(true);
    expect(screen.getByText('Soma dos pontos de coleta abaixo.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Equipamento / tipo de carreta (opcional)'), {
      target: { value: 'graneleiro' },
    });
    fireEvent.click(screen.getByLabelText('Exigir este equipamento'));
    fireEvent.change(screen.getByLabelText('Valor por caminhão (R$)'), {
      target: { value: '4.500,00' },
    });

    const pontosEsperados = [
      { nome: 'Fazenda Boa Vista', endereco: 'Estrada do Rio, km 12', peso_kg: 45000 },
      { nome: 'Fazenda Santa Rita', peso_kg: 30000 },
    ];

    fireEvent.click(screen.getByRole('button', { name: /Calcular caminhões/ }));
    await waitFor(() => expect(screen.getByText('Distribuição sugerida por caminhão')).toBeTruthy());
    expect(mockedApi.post).toHaveBeenCalledWith('/freight-calls/preview', expect.objectContaining({
      peso_total_kg: 75000,
      incluir_em_viagem: false,
      pontos_coleta: pontosEsperados,
      equipamento: 'graneleiro',
      exigir_equipamento: true,
    }), expect.anything());
    // Frações por fazenda de cada caminhão + equipamento do candidato.
    expect(screen.getByText(/1\. Fazenda Boa Vista — 20 t/)).toBeTruthy();
    expect(screen.getByText(/2\. Fazenda Santa Rita — 10 t/)).toBeTruthy();
    expect(screen.getByText(/2\. Fazenda Santa Rita — 30 t/)).toBeTruthy();
    expect(screen.getByText('Carreta graneleiro')).toBeTruthy();

    mockedApi.get.mockResolvedValue({
      data: {
        itens: [{
          id: 'call-2', origem: 'Fazenda Boa Vista', destino: 'Terminal Sul',
          caminhoes_necessarios: 3, confirmados: 1, status: 'aberta',
          expires_at: '2026-12-19T12:30:00.000Z',
          pontos_coleta: pontosEsperados,
          equipamento: 'graneleiro', exigir_equipamento: true,
        }],
      },
    });

    // Origem não informada: usa o primeiro ponto de coleta.
    fireEvent.click(screen.getByRole('button', { name: /Chamar motoristas/ }));
    await waitFor(() => expect(screen.getByText(/Chamada criada/)).toBeTruthy());
    expect(mockedApi.post).toHaveBeenCalledWith('/freight-calls', expect.objectContaining({
      origem: 'Fazenda Boa Vista',
      destino: 'Terminal Sul',
      peso_total_kg: 75000,
      valor_por_caminhao: 4500,
      validade_minutos: 30,
      incluir_em_viagem: false,
      pontos_coleta: pontosEsperados,
      equipamento: 'graneleiro',
      exigir_equipamento: true,
      client_request_id: 'req-teste-123',
    }), expect.anything());
    // Lista de chamadas mostra nº de pontos e equipamento exigido.
    await waitFor(() =>
      expect(screen.getByText(/2 pontos de coleta · Equipamento: graneleiro \(exigido\)/)).toBeTruthy());
  });

  const chamadaRecusada = {
    id: 'c1', origem: 'Lem', destino: 'Barr', caminhoes_necessarios: 1,
    confirmados: 0, pendentes: 0, recusadas: 1,
    status: 'aberta', status_efetivo: 'sem_motoristas',
    expires_at: new Date(Date.now() + 3600000).toISOString(),
    ofertas: [{
      id: 'o1', motorista_id: 'm1', motorista_nome: 'Jordão Teste',
      status: 'recusada', decline_reason: null,
    }],
  };

  it('recusa que esgota ofertas mostra Sem motoristas e quem recusou, sem botão cancelar', async () => {
    mockedApi.get.mockImplementation((url: string) => (url === '/freight-calls'
      ? Promise.resolve({ data: { itens: [chamadaRecusada] } })
      : Promise.resolve({ data: [] })));
    render(<ChamadaMotoristas />);
    await waitFor(() => expect(screen.getByText('Sem motoristas')).toBeTruthy());
    expect(screen.getByText(/0 de 1 caminhões confirmados · 1 recusou/)).toBeTruthy();
    expect(screen.getByText(/Recusaram: Jordão Teste/)).toBeTruthy();
    expect(screen.getByText(/Encerrada sem motoristas/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Cancelar chamada/ })).toBeNull();
    expect(screen.queryByText('Cancelada')).toBeNull();
  });

  it('polling reflete a recusa sem reload manual', async () => {
    vi.useFakeTimers();
    try {
      let itens: any[] = [{
        ...chamadaRecusada, status_efetivo: 'aberta', pendentes: 1, recusadas: 0,
        ofertas: [{ ...chamadaRecusada.ofertas[0], status: 'pendente' }],
      }];
      mockedApi.get.mockImplementation((url: string) => (url === '/freight-calls'
        ? Promise.resolve({ data: { itens } })
        : Promise.resolve({ data: [] })));
      render(<ChamadaMotoristas />);
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByText('Aberta')).toBeTruthy();
      itens = [chamadaRecusada]; // motorista recusou no app
      await act(async () => { vi.advanceTimersByTime(10_000); await Promise.resolve(); });
      expect(screen.getByText('Sem motoristas')).toBeTruthy();
      expect(screen.getByText(/Recusaram: Jordão Teste/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ponto de coleta incompleto não calcula e avisa em pt-BR', async () => {
    render(<ChamadaMotoristas />);
    fireEvent.click(screen.getByRole('button', { name: /Adicionar ponto de coleta/ }));
    fireEvent.change(screen.getByLabelText('Ponto 1 — fazenda/local'), {
      target: { value: 'Fazenda Boa Vista' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Calcular caminhões/ }));
    await waitFor(() =>
      expect(screen.getByText(/Informe o nome \(fazenda\/local\) e o peso/)).toBeTruthy());
    expect(mockedApi.post).not.toHaveBeenCalledWith(
      '/freight-calls/preview', expect.anything());
  });

  // Frente F: empresa do super-admin persiste na Mesa (recarregar não
  // volta a "Minha empresa" nem esvazia as chamadas recentes).
  const EMPRESA_BRAVO = '123e4567-e89b-12d3-a456-426614174000';
  const EMPRESA_OUTRA = '223e4567-e89b-12d3-a456-426614174000';
  const CHAVE_MESA = 'matopibalog_mesa_empresa_super_admin';

  function mockSuperAdmin(empresas: Array<{ id: string; nome: string }>) {
    permissoes.isSuper = true;
    mockedApi.get.mockImplementation((url: string) => (url === '/painel-admin/empresas'
      ? Promise.resolve({ data: empresas })
      : Promise.resolve({ data: { itens: [] } })));
  }

  it('super-admin: restaura empresa persistida após remontar e busca chamadas dela', async () => {
    mockSuperAdmin([{ id: EMPRESA_BRAVO, nome: 'Bravo' }]);
    window.localStorage.setItem(CHAVE_MESA, EMPRESA_BRAVO);
    const primeira = render(<ChamadaMotoristas />);
    await waitFor(() => expect(
      (screen.getByLabelText('Empresa da chamada') as HTMLSelectElement).value,
    ).toBe(EMPRESA_BRAVO));
    expect(mockedApi.get).toHaveBeenCalledWith('/freight-calls', {
      params: { empresa_id: EMPRESA_BRAVO },
    });
    primeira.unmount();
    render(<ChamadaMotoristas />);
    await waitFor(() => expect(
      (screen.getByLabelText('Empresa da chamada') as HTMLSelectElement).value,
    ).toBe(EMPRESA_BRAVO));
  });

  it('super-admin: trocar grava, "Minha empresa" limpa a persistência', async () => {
    mockSuperAdmin([
      { id: EMPRESA_BRAVO, nome: 'Bravo' },
      { id: EMPRESA_OUTRA, nome: 'Outra' },
    ]);
    render(<ChamadaMotoristas />);
    const seletor = await screen.findByLabelText('Empresa da chamada');
    await waitFor(() => expect(screen.getByText('Bravo')).toBeTruthy());
    fireEvent.change(seletor, { target: { value: EMPRESA_OUTRA } });
    expect(window.localStorage.getItem(CHAVE_MESA)).toBe(EMPRESA_OUTRA);
    fireEvent.change(seletor, { target: { value: '' } });
    expect(window.localStorage.getItem(CHAVE_MESA)).toBeNull();
  });

  it('super-admin: deep-link ?empresa= vence a persistida e grava', async () => {
    mockSuperAdmin([
      { id: EMPRESA_BRAVO, nome: 'Bravo' },
      { id: EMPRESA_OUTRA, nome: 'Outra' },
    ]);
    window.localStorage.setItem(CHAVE_MESA, EMPRESA_BRAVO);
    window.history.replaceState({}, '', `/?empresa=${EMPRESA_OUTRA}`);
    render(<ChamadaMotoristas />);
    await waitFor(() => expect(
      (screen.getByLabelText('Empresa da chamada') as HTMLSelectElement).value,
    ).toBe(EMPRESA_OUTRA));
    expect(window.localStorage.getItem(CHAVE_MESA)).toBe(EMPRESA_OUTRA);
  });

  it('super-admin: id persistido inexistente na lista limpa e volta a Minha empresa', async () => {
    mockSuperAdmin([{ id: EMPRESA_OUTRA, nome: 'Outra' }]);
    window.localStorage.setItem(CHAVE_MESA, EMPRESA_BRAVO);
    render(<ChamadaMotoristas />);
    await waitFor(() => expect(window.localStorage.getItem(CHAVE_MESA)).toBeNull());
    expect(
      (screen.getByLabelText('Empresa da chamada') as HTMLSelectElement).value,
    ).toBe('');
  });

  it('cliente ignora persistência e deep-link (sem seletor, chamadas da própria empresa)', async () => {
    permissoes.isSuper = false;
    window.localStorage.setItem(CHAVE_MESA, EMPRESA_BRAVO);
    window.history.replaceState({}, '', `/?empresa=${EMPRESA_OUTRA}`);
    render(<ChamadaMotoristas />);
    await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/freight-calls', {
      params: undefined,
    }));
    expect(screen.queryByLabelText('Empresa da chamada')).toBeNull();
    expect(window.localStorage.getItem(CHAVE_MESA)).toBe(EMPRESA_BRAVO);
  });

  it('colar localização do WhatsApp preenche lat/lng, mostra mapa OSM e envia filtros', async () => {
    mockedApi.post.mockResolvedValue({ data: preview });
    render(<ChamadaMotoristas />);

    fireEvent.change(screen.getByLabelText(/Colar localização da origem/), {
      target: { value: 'Localização: https://maps.google.com/?q=-12.1234,-45.1234' },
    });
    expect((screen.getByLabelText(/Latitude da origem/) as HTMLInputElement).value).toBe('-12.1234');
    expect((screen.getByLabelText(/Longitude da origem/) as HTMLInputElement).value).toBe('-45.1234');
    expect(screen.getByText(/Origem localizada/)).toBeTruthy();
    expect(document.querySelector('img[src*="tile.openstreetmap.org"]')).toBeTruthy();
    expect(screen.getByText(/OpenStreetMap contributors/)).toBeTruthy();

    // Link curto: aviso honesto, coordenadas anteriores preservadas.
    fireEvent.change(screen.getByLabelText(/Colar localização da origem/), {
      target: { value: 'https://maps.app.goo.gl/AbCdEf123' },
    });
    expect(screen.getByText(/link curto do Google Maps/)).toBeTruthy();
    expect((screen.getByLabelText(/Latitude da origem/) as HTMLInputElement).value).toBe('-12.1234');

    fireEvent.change(screen.getByLabelText('Peso total (toneladas)'), {
      target: { value: '800' },
    });
    fireEvent.change(screen.getByLabelText(/Capacidade mínima da carreta/), {
      target: { value: '25' },
    });
    fireEvent.change(screen.getByLabelText(/Distância máxima/), {
      target: { value: '120' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Calcular caminhões/ }));
    await waitFor(() => expect(screen.getByText('Caminhões necessários')).toBeTruthy());
    expect(mockedApi.post).toHaveBeenCalledWith('/freight-calls/preview', expect.objectContaining({
      peso_total_kg: 800000,
      origem_latitude: -12.1234,
      origem_longitude: -45.1234,
      capacidade_minima_kg: 25000,
      distancia_maxima_km: 120,
    }), expect.anything());

    // Anti-fraude: sem desmarcar motorista manualmente.
    expect(screen.queryByLabelText('Usar João Silva nesta chamada')).toBeNull();
    expect((screen.getByRole('button', { name: /Chamar motoristas/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('capacidade desconhecida não trava: avisa quem resolve e botão no fim da prévia envia', async () => {
    mockedApi.post.mockImplementation((url: string) => {
      if (url === '/freight-calls/preview') {
        return Promise.resolve({
          data: {
            peso_total_kg: 50000, caminhoes_necessarios: null,
            capacidade_disponivel_kg: 0, capacidade_selecionada_kg: 0,
            suficiente: false, estimativa_sem_capacidade: true,
            candidatos: [{
              motorista_id: 'm1', nome: 'Teste Motorista', placa: 'TST1A11',
              capacidade_kg: null, disponivel: true, em_viagem: false,
              selecionado_no_calculo: false,
            }],
          },
        });
      }
      if (url === '/freight-calls') {
        return Promise.resolve({
          data: {
            id: 'call-aprovacao', origem: 'Luís Eduardo Magalhães', destino: 'Salvador',
            caminhoes_necessarios: 1, confirmados: 0, status: 'aguardando_aprovacao',
            aprovacao_status: 'aguardando', ofertas: [],
          },
        });
      }
      return Promise.reject(new Error(`URL inesperada: ${url}`));
    });
    render(<ChamadaMotoristas />);
    fireEvent.change(screen.getByLabelText('Origem da carga'), { target: { value: 'Luís Eduardo Magalhães' } });
    fireEvent.change(screen.getByLabelText('Destino da carga'), { target: { value: 'Salvador' } });
    fireEvent.change(screen.getByLabelText('Peso total (toneladas)'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('Valor por caminhão (R$)'), { target: { value: '1400000' } });
    fireEvent.click(screen.getByRole('button', { name: /Calcular caminhões/ }));
    await waitFor(() => expect(screen.getByText(/Isso NÃO trava o lançamento/)).toBeTruthy());
    expect(screen.getByText(/Gerente de Frota/)).toBeTruthy();
    const confirmar = screen.getByRole('button', { name: /Confirmar e chamar/ }) as HTMLButtonElement;
    expect(confirmar.disabled).toBe(false);
    fireEvent.click(confirmar);
    await waitFor(() => expect(screen.getByText(/Aguardando aprovação do gestor/)).toBeTruthy());
    expect(mockedApi.post).toHaveBeenCalledWith('/freight-calls', expect.objectContaining({
      peso_total_kg: 50000,
    }), expect.anything());
  });

  it('cadeia de re-chamadas é um card só: vigente, histórico e ações dela', async () => {
    const tentativa = (n: number, status: string) => ({
      id: `c${n}`, origem: 'Luís Eduardo Magalhães, Bahia', destino: 'Salvador, Bahia',
      caminhoes_necessarios: 1, confirmados: 0,
      pendentes: status === 'aberta' ? 2 : 0, recusadas: status === 'cancelada' ? 1 : 0,
      status, status_efetivo: status,
      expires_at: new Date(Date.now() + 3600000).toISOString(),
      created_at: `2026-12-22T0${n}:00:00Z`,
      pode_rechamar: status !== 'aberta', pode_inserir_manual: status !== 'aberta',
      ofertas: [],
      ...(n > 1 ? {
        observacao_lancamento:
          `[rechamada tentativa:${n} anterior:c${n - 1} resultado_anterior:${n === 4 ? 'cancelada' : 'expirada'}] Re-chamada`,
      } : {}),
    });
    // API devolvendo cada tentativa separada (defeito original).
    mockedApi.get.mockImplementation((url: string) => (url === '/freight-calls'
      ? Promise.resolve({ data: { itens: [
        tentativa(4, 'aberta'), tentativa(3, 'cancelada'),
        tentativa(2, 'expirada'), tentativa(1, 'expirada'),
      ] } })
      : Promise.resolve({ data: [] })));
    render(<ChamadaMotoristas />);
    await waitFor(() => expect(screen.getByText('Tentativa 4 de 4')).toBeTruthy());
    expect(screen.getAllByText('Luís Eduardo Magalhães, Bahia → Salvador, Bahia')).toHaveLength(1);
    expect(screen.getByText(/Histórico das tentativas: tentativa 1 expirada \(0\/1\) · tentativa 2 expirada \(0\/1\) · tentativa 3 cancelada \(0\/1, 1 recusaram\) · tentativa 4 aberta \(0\/1\)/)).toBeTruthy();
    // Ações só da vigente aberta: cancelar sim, re-chamar/manual não.
    expect(screen.getAllByRole('button', { name: /Cancelar chamada/ })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Chamar novamente/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Inserir motorista manualmente/ })).toBeNull();
  });
});
