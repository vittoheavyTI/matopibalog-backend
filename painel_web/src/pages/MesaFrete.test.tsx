import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { MesaFrete } from './MesaFrete';

vi.mock('../api', () => ({
  default: {
    post: vi.fn(),
    // ChamadaMotoristas lista as chamadas recentes ao montar.
    get: vi.fn().mockResolvedValue({ data: { itens: [] } }),
  },
  newClientRequestId: () => 'req-teste',
}));

describe('MesaFrete', () => {
  it('rota inteligente como etapa e lançamento para aprovação', () => {
    render(<MemoryRouter><MesaFrete /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Mesa de Frete' })).toBeTruthy();
    expect(screen.getByText(/1\. Estimar rota e custos/)).toBeTruthy();
    expect(screen.getByLabelText('Origem')).toBeTruthy();
    const lancar = screen.getByRole('link', { name: /Lançar frete para aprovação/ });
    expect(lancar.getAttribute('href')).toContain('novoFrete=1');
  });
});
