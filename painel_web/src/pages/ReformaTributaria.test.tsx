import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ReformaTributaria } from './ReformaTributaria';

const getMock = vi.fn(async () => ({
  data: {
    available: true,
    perfil: { regime: 'lucro_presumido', cnaePrincipal: '4930-2/02', uf: 'BA', municipio: 'Luís Eduardo Magalhães', emiteCte: true },
    parametros: { cbsReferencia2027: 11.3, cbsReferenciaFonte: 'TCU, cálculo aprovado em 28/10/2026' },
    fases: [{
      id: 'teste_2026', rotulo: '2026 — ano de teste',
      vigenciaInicio: '2026-01-01', vigenciaFim: '2026-12-31', recolhimento: 'dispensado_se_obrigacoes_acessorias',
    }],
    calendario: [{
      data: '2027-01-01', titulo: 'CBS plena entra; PIS/Pasep e Cofins extintos',
      fonte: 'ADCT art. 126', acao: 'Preço do frete já deve refletir a CBS.',
      diasRestantes: 20, status: 'proximo',
    }],
    gateFiscal: { emissaoProducao: 'bloqueada' },
  },
}));
const postMock = vi.fn(async (url: string) => {
  if (url.endsWith('/simular')) {
    return {
      data: {
        estimativa: true, ano: 2027, fase: { rotulo: '2027–2028 — CBS plena' }, valorFrete: 10000,
        aliquotas: { cbs: 11.2, ibsEstadual: 0.05, ibsMunicipal: 0.05, icmsIssFator: 1 },
        debitos: { cbs: 1120, ibsEstadual: 5, ibsMunicipal: 5, icmsIssResidual: 1200, pisCofins: 0 },
        creditos: { total: 456.84 },
        cargaAtualEstimada: 1565, cargaNovaLiquidaEstimada: 1873.16, diferencaEstimada: 308.16,
        precoSugeridoManterLiquido: 10379.19, margemNovaEstimadaPct: 11.92,
        splitPayment: 'Inativo nos parâmetros.',
        avisos: ['Estimativa para precificação — não é apuração nem substitui o contador.'],
      },
    };
  }
  return {
    data: {
      documento: 'CT-e', ano: 2027, valorOperacao: 10000,
      cbs: { aliquota: 11.2, valor: 1120 },
      ibsEstadual: { aliquota: 0.05, valor: 5 },
      ibsMunicipal: { aliquota: 0.05, valor: 5 },
      localOperacao: 'Entrega ao destinatário (LC 214/2025, art. 11, VII)',
      aviso: 'Campos preparados. Nenhum documento é emitido por esta tela.',
    },
  };
});

vi.mock('../api', () => ({
  default: { get: (...args: any[]) => getMock(...(args as [])), post: (...args: any[]) => postMock(...(args as [string])), put: vi.fn() },
}));
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({ can: () => true, canAny: () => true, isSuper: false, template: null }),
}));

describe('ReformaTributaria', () => {
  it('mostra fase, perfil, calendário e simula impacto rotulado como estimativa', async () => {
    render(<MemoryRouter><ReformaTributaria /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Reforma Tributária' })).toBeTruthy();
    expect(screen.getByText(/2026 — ano de teste/)).toBeTruthy();
    expect(screen.getAllByText(/CBS plena entra; PIS\/Pasep e Cofins extintos/).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Regime tributário')).toBeTruthy();
    expect(screen.getByLabelText(/Alíquota de referência da CBS 2027/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Valor do frete (R$)'), { target: { value: '10000' } });
    fireEvent.click(screen.getByRole('button', { name: /Simular impacto/ }));
    await waitFor(() => expect(screen.getByText(/Estimativa 2027/)).toBeTruthy());
    expect(screen.getByText(/não é apuração/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Preparar destaque CBS\/IBS/ }));
    await waitFor(() => expect(screen.getByText(/Destaque preparado — CT-e 2027/)).toBeTruthy());
    expect(screen.getByText(/Nenhum documento é emitido/)).toBeTruthy();
  });
});
