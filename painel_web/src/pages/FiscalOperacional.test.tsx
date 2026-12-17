import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FiscalOperacional } from './FiscalOperacional';
import api from '../api';

vi.mock('../api', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

describe('Fiscal operacional', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === '/fiscal/operacional') return { data: {
        fretes: [{ id: 'f1', origem: 'LEM', destino: 'Barreiras', placa: 'ABC1D23', status: 'ativo' }],
        documentos: [{ id: 'd1', tipo: 'cte', modo: 'erp_cliente', ambiente: 'homologacao', status: 'aguardando_responsavel',
          pendencias: [{ codigo: 'tomador', mensagem: 'Tomador não informado.' }], criado_em: '2026-12-17T10:00:00Z' }],
        resumo: { total: 1, com_pendencias: 1, na_fila: 0, autorizado: 0, rejeitado: 0, contingencia: 0, erro: 0 },
      } };
      return { data: { dados: {}, documentos: [], pendencias_por_tipo: { cte: [{ codigo: 'tomador_nome', mensagem: 'Nome do tomador não informado.' }], mdfe: [], nfe: [], nfse: [] } } };
    });
  });

  it('mostra gate de produção, frete, espelho ERP e pendências', async () => {
    render(<FiscalOperacional />);
    expect(await screen.findByText(/Produção bloqueada/)).toBeTruthy();
    expect(screen.getByText(/LEM → Barreiras/)).toBeTruthy();
    expect(screen.getByText(/ERP da empresa \(espelho\)/)).toBeTruthy();
    expect(screen.getByText('Tomador não informado.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dados e documentos' }));
    expect(await screen.findByText('Nome do tomador não informado.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Criar CT-e/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Criar NFS-e/ })).toBeTruthy();
  });
});
