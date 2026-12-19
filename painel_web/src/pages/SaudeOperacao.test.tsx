import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SaudeOperacao } from './SaudeOperacao';

const getMock = vi.fn(async (url: string) => {
  if (url.endsWith('/resumo')) {
    return {
      data: {
        disponivel: true,
        escopo: 'plataforma',
        servicos: [
          { chave: 'api', rotulo: 'API', status: 'ok', detalhe: 'Respondendo' },
          { chave: 'alerta_email', rotulo: 'Alerta por e-mail', status: 'atencao', detalhe: 'Não configurado' },
        ],
        ultimas24h: { total: 1, abertos: 1, porSeveridade: { critica: 0, alta: 1, media: 0 }, alertasEnviados: 0 },
      },
    };
  }
  if (url.includes('/auth-monitoramento')) {
    return { data: {
      disponivel: true,
      resumo: { pendentesConfirmacao: 1, falhasLogin24h: 2, eventos24h: 3 },
      eventos: [{
        id: 'ev1', tipo: 'cadastro_pendente_confirmacao', severidade: 'alta',
        email_mascarado: 'jo***@gmail.com', client_type: 'android', status: 'aberto',
        created_at: '2026-12-15T03:00:00Z', ultima_em: '2026-12-15T03:00:00Z', ocorrencias: 1,
        detalhe: 'Cadastro de autônomo aguardando confirmação de e-mail.',
        contato: { nome: 'João Motora', email: 'joao@gmail.com', telefone: null, tipo: 'motorista' },
        empresa: { nome: 'João (Autonomo)', tipo: 'autonomo' },
      }],
    } };
  }
  if (url.includes('/ai/admin/controle')) {
    return { data: {
      disponivel: true, fonte: 'painel', aviso: null,
      config: {
        habilitada: false, teto_mensal_usd: 50, teto_mensal_empresa_usd: 10, voz_custo_zero_confirmado: false, voz_habilitada: false, voz_ws_url: null,
        empresas_piloto: [], quotas: { chat_mensagens_dia: 200, voz_minutos_mes: 120, voz_sessoes_dia: 30, voz_duracao_max_minutos: 10 },
        precos: { entrada_usd_1m: 3, saida_usd_1m: 15, voz_usd_minuto: 0.05 }, max_tokens_saida: 1000,
      },
      mes: { consumido_usd: 1.5, reservado_usd: 0.2, incerto_usd: 0.7, incertas: 1, restante_usd: 47.6, componentes: { modelo: 1.5, stt: 0.2, tts: 0.1, telefonia: 0, infraestrutura: 0.3, nao_discriminado: 0.3 }, chamadas: 4, mensagens_hoje: 2, sessoes_voz_hoje: 0, minutos_voz_mes: 0, tokens_entrada: 1000, tokens_saida: 500 },
      por_empresa: [{ empresa_id: 'e1', empresa_nome: 'Empresa Teste', consumido_usd: 1.5, reservado_usd: 0.2, incerto_usd: 0.7, teto_mensal_usd: 10, teto_override_usd: null, comprometido_usd: 2.4, restante_usd: 7.6, chamadas: 4, minutos_voz: 0 }],
      reconciliar: [{ id: 'reserva-incerta-1', empresa_id: 'e1', empresa_nome: 'Empresa Teste', tipo: 'chat_chamada', status: 'incerta', custo_estimado_usd: 0.7, detalhe: 'finalizacao_falhou_apos_resposta', criada_em: '2026-12-16T03:00:00Z', expira_em: '2026-12-16T03:10:00Z' }],
      recentes: [],
    } };
  }
  if (url.includes('/incidentes/inc-1')) {
    return { data: {
      incidente: { id: 'inc-1', correlation_id: 'corr-1', alert_status: 'sem_configuracao', alert_detail: 'OBS_ALERT_EMAILS não configurado' },
      empresa: { id: 'e1', nome: 'Empresa Teste' },
      usuario: { id: 'u1', nome: 'Operador', email: 'op@teste.com' },
      ocorrencias: [{ id: 'inc-1', created_at: '2026-12-13T03:00:00Z', status_code: 500, message: 'Erro ao listar fretes' }],
      total_ocorrencias: 3, primeira_em: '2026-12-13T02:00:00Z', ultima_em: '2026-12-13T03:00:00Z',
      sugestao: 'Erro 5xx: conferir logs do backend.',
    } };
  }
  return {
    data: {
      disponivel: true,
      incidentes: [{
        id: 'inc-1', severity: 'alta', kind: 'erro_5xx', method: 'GET', path: '/fretes',
        status_code: 500, message: 'Erro ao listar fretes', status: 'aberto',
        alert_status: 'sem_configuracao', created_at: '2026-12-13T03:00:00Z',
        fingerprint: 'fp1', ocorrencias: 3, duracao_max_ms: 9000,
      }],
    },
  };
});
const patchMock = vi.fn(async () => ({ data: { incidente: { id: 'inc-1', status: 'resolvido' } } }));
const postMock = vi.fn(async () => ({ data: { registrado: true, alert_status: 'sem_configuracao', alert_detail: 'OBS_ALERT_EMAILS não configurado' } }));
const putMock = vi.fn(async () => ({ data: { disponivel: true, fonte: 'painel', config: { habilitada: false, teto_mensal_usd: 50, voz_habilitada: false, voz_ws_url: null, empresas_piloto: [], quotas: { chat_mensagens_dia: 200, voz_minutos_mes: 120, voz_sessoes_dia: 30, voz_duracao_max_minutos: 10 }, precos: { entrada_usd_1m: 3, saida_usd_1m: 15, voz_usd_minuto: 0.05 }, max_tokens_saida: 1000 }, mes: null, por_empresa: [], recentes: [] } }));

vi.mock('../api', () => ({
  default: {
    get: (...args: any[]) => getMock(...(args as [string])),
    patch: (...args: any[]) => patchMock(...(args as [])),
    post: (...args: any[]) => postMock(...(args as [])),
    put: (...args: any[]) => putMock(...(args as [])),
  },
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { is_super_admin: true } }),
}));

describe('Saúde da Operação', () => {
  it('mostra semáforo, incidente e resolve pelo botão', async () => {
    render(<SaudeOperacao />);
    expect(await screen.findByText('Saúde da Operação')).toBeTruthy();
    expect(await screen.findByText('Alerta por e-mail')).toBeTruthy();
    // Incidentes dentro da Saúde, sem botão próprio
    expect(screen.queryByRole('button', { name: /^Incidentes/ })).toBeNull();
    expect(await screen.findByText(/Erro ao listar fretes/)).toBeTruthy();
    expect(await screen.findByText(/3 ocorrências agrupadas/)).toBeTruthy();
    fireEvent.click(screen.getByText(/Erro ao listar fretes/));
    expect((await screen.findAllByText(/Empresa Teste/)).length).toBeGreaterThan(0);
    expect(await screen.findByText(/Sugestão:/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Resolver grupo (3)' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    expect(await screen.findByText(/Grupo de 3 ocorrências/)).toBeTruthy();
  });

  it('botão Atualizar recarrega e mostra feedback com horário', async () => {
    render(<SaudeOperacao />);
    const botao = await screen.findByRole('button', { name: /Atualizar/ });
    const antes = getMock.mock.calls.filter(([url]) => String(url).endsWith('/resumo')).length;
    fireEvent.click(botao);
    expect(await screen.findByText(/Saúde da Operação atualizada agora/)).toBeTruthy();
    expect(screen.getByText(/Atualizado às/)).toBeTruthy();
    expect(screen.getByText('Abertos (desses)')).toBeTruthy();
    const depois = getMock.mock.calls.filter(([url]) => String(url).endsWith('/resumo')).length;
    expect(depois).toBeGreaterThan(antes);
  });

  it('mostra acesso e validações com contato e ações de liberação', async () => {
    render(<SaudeOperacao />);
    fireEvent.click(await screen.findByRole('button', { name: /Acesso e validações/ }));
    expect(await screen.findByRole('heading', { name: 'Acesso e validações' })).toBeTruthy();
    expect(await screen.findByText(/Cadastro aguardando confirmação/)).toBeTruthy();
    expect(await screen.findByText(/João Motora/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Reenviar confirmação/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Liberar conta' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Marcar contatado' })).toBeTruthy();
  });

  it('mostra controle de IA com consumo e salva pelo painel', async () => {
    render(<SaudeOperacao />);
    fireEvent.click(await screen.findByRole('button', { name: /Controle de IA/ }));
    expect(await screen.findByRole('heading', { name: /Controle de IA/ })).toBeTruthy();
    expect(await screen.findByText('US$ 47.60')).toBeTruthy();
    expect(await screen.findByText(/Incerto a reconciliar/)).toBeTruthy();
    expect(await screen.findByText(/Reservas incertas a reconciliar \(1\)/)).toBeTruthy();
    expect(await screen.findByText(/Custo do mês por componente/)).toBeTruthy();
    expect(await screen.findByText(/Infraestrutura\/tráfego/)).toBeTruthy();
    expect(await screen.findByText('US$ 7.60')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Salvar controle de IA' }));
    await waitFor(() => expect(putMock).toHaveBeenCalled());
    expect(await screen.findByText(/Controle de IA atualizado/)).toBeTruthy();
  });

  it('reconcilia reserva incerta com motivo', async () => {
    vi.spyOn(window, 'prompt').mockReturnValue('Conferido no provedor: cobrança confirmada.');
    render(<SaudeOperacao />);
    fireEvent.click(await screen.findByRole('button', { name: /Controle de IA/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Consumida pela estimativa' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledWith(
      '/ai/admin/controle/reservas/reserva-incerta-1/reconciliar',
      { acao: 'consumida', motivo: 'Conferido no provedor: cobrança confirmada.' },
    ));
    expect(await screen.findByText(/Reserva reconciliada como consumida/)).toBeTruthy();
  });

  it('abre na saúde com incidentes dentro e ações na mesma linha dos botões', async () => {
    render(<SaudeOperacao />);
    // primeira ao abrir: saúde (serviços + resumo + incidentes), sem as outras seções
    expect(await screen.findByText('Alerta por e-mail')).toBeTruthy();
    expect(screen.getByText('Abertos (desses)')).toBeTruthy();
    expect(await screen.findByText(/Erro ao listar fretes/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Incidentes/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Acesso e validações' })).toBeNull();
    expect(screen.queryByRole('heading', { name: /Controle de IA/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Saúde/ }).getAttribute('aria-pressed')).toBe('true');
    // Atualizar e Gerar incidente de teste na mesma linha (nav) dos botões
    const nav = screen.getByRole('navigation', { name: /Subpáginas e ações/ });
    expect(nav.contains(screen.getByRole('button', { name: /Atualizar/ }))).toBe(true);
    expect(nav.contains(screen.getByRole('button', { name: /Gerar incidente de teste/ }))).toBe(true);
    expect(nav.contains(screen.getByRole('button', { name: /Acesso e validações/ }))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Acesso e validações/ }));
    expect(await screen.findByRole('heading', { name: 'Acesso e validações' })).toBeTruthy();
    expect(screen.queryByText(/Erro ao listar fretes/)).toBeNull();
    expect(screen.queryByText('Alerta por e-mail')).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: /Controle de IA/ }));
    expect(await screen.findByRole('heading', { name: /Controle de IA/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Acesso e validações' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Saúde/ }));
    expect(await screen.findByText('Alerta por e-mail')).toBeTruthy();
    expect(await screen.findByText(/Erro ao listar fretes/)).toBeTruthy();
  });

  it('super-admin gera incidente de teste e vê o estado do alerta', async () => {
    render(<SaudeOperacao />);
    fireEvent.click(await screen.findByRole('button', { name: /Gerar incidente de teste/ }));
    await waitFor(() => expect(postMock).toHaveBeenCalled());
    expect(await screen.findByText(/Incidente de teste registrado/)).toBeTruthy();
  });
});
