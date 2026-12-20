import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import api from '../api';
import { MesaFreteGerencial } from './MesaFreteGerencial';

vi.mock('../api', () => ({ default: { get: vi.fn(), delete: vi.fn() } }));
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({ can: () => true, canAny: () => true, isSuper: false, template: 'gerente_frota' }),
}));
vi.mock('./FreteEpodOcorrencias', () => ({ FreteEpodOcorrencias: () => <div>intervenção</div> }));

describe('MesaFreteGerencial', () => {
  it('mostra situação da operação e fila de intervenção do gerente', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: {
      resumo: { criticos: 1, atencao: 0, em_andamento: 3, ocorrencias_abertas: 2, epods_pendentes: 1, sem_comprovacao: 0 },
      itens: [{
        frete_id: 'f1', motorista_nome: 'Motorista Teste', origem: 'LEM', destino: 'Barreiras',
        status: 'ativo', nivel: 'critico', situacao: 'Ocorrência crítica', motivo: 'Atraso aberto',
        ocorrencias: { abertas: 2 }, epod: { pendente_real: true },
      }],
    } });
    render(<MemoryRouter><MesaFreteGerencial /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Comando da operação' })).toBeTruthy();
    expect(await screen.findByText(/LEM → Barreiras/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Intervir aqui' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancelar frete' })).toBeTruthy();
  });

  it('finalizado sem comprovante aparece na fila (mesma base do card)', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: {
      resumo: { criticos: 0, atencao: 1, em_andamento: 0, ocorrencias_abertas: 0, epods_pendentes: 0, sem_comprovacao: 1 },
      itens: [{
        frete_id: 'f2', motorista_nome: 'Pedro', origem: 'LEM', destino: 'BARR',
        status: 'finalizado', nivel: 'atencao', situacao: 'Sem comprovante', motivo: 'Entrega sem ePOD',
        ocorrencias: { abertas: 0 }, epod: { sem_comprovacao: true },
      }],
    } });
    render(<MemoryRouter><MesaFreteGerencial /></MemoryRouter>);
    expect(await screen.findByText(/LEM → BARR/)).toBeTruthy();
  });

  it('erro do painel não derruba a Mesa: mostra tentar novamente', async () => {
    vi.mocked(api.get).mockRejectedValue({ response: { data: { message: 'Falha temporária.' } } });
    render(<MemoryRouter><MesaFreteGerencial /></MemoryRouter>);
    expect(await screen.findByText(/Falha temporária/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeTruthy();
  });
});
