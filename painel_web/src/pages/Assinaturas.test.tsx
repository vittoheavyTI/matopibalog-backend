import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Assinaturas } from './Assinaturas';
import api from '../api';

vi.mock('../api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { nome: 'Gestor Teste', email: 'gestor@teste.local', effective_permissions: { 'documents.manage': true } } }),
}));

describe('Central de Assinaturas', () => {
  it('mostra fila, ordem, testemunha e documento de teste', async () => {
    (api.get as any).mockImplementation((url: string) => Promise.resolve({
      data: url.endsWith('/modelos')
        ? { empresa_id: 'empresa-1', modelos: [] }
        : {
            empresa_id: 'empresa-1',
            envelopes: [{
              envelope: {
                id: 'env-1', empresa_id: 'empresa-1', titulo: 'Contrato motorista', tipo: 'contrato',
                documento_texto: 'Texto', documento_hash: 'a'.repeat(64), nivel: 'simples',
                metodo: 'interno_otp', ambiente: 'homologacao', status: 'aguardando_assinaturas',
                expira_em: '2026-12-24T12:00:00Z', criado_em: '2026-12-17T12:00:00Z',
              },
              signatarios: [
                { id: 's1', nome: 'Motorista', email: 'm@teste.local', papel: 'signatario', ordem: 1, status: 'pendente', atual: true },
                { id: 's2', nome: 'Testemunha', email: 't@teste.local', papel: 'testemunha', ordem: 2, status: 'pendente' },
              ],
              eventos: [],
            }],
          },
    }));
    render(<Assinaturas />);
    await waitFor(() => expect(screen.getByText('Contrato motorista')).toBeTruthy());
    expect(screen.getByText('Central de Assinaturas')).toBeTruthy();
    expect(screen.getByText('Criar documento de teste')).toBeTruthy();
    expect(screen.getAllByText(/testemunha/).length).toBeGreaterThan(0);
    expect(screen.getByText('Sua vez')).toBeTruthy();
  });
});
