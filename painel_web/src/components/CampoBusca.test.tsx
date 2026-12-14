import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CampoBusca } from './CampoBusca';

describe('CampoBusca (padrão-ouro de Motoristas)', () => {
  it('limpar pelo X e pelo Escape; contagem só com busca ativa', () => {
    const aoMudar = vi.fn();
    const { rerender } = render(
      <CampoBusca
        id="busca-teste"
        valor=""
        aoMudar={aoMudar}
        rotulo="Pesquisar teste"
        placeholder="Buscar..."
        contagem={3}
        rotuloContagem="item(ns)"
      />,
    );
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByLabelText('Limpar busca')).toBeNull();

    rerender(
      <CampoBusca
        id="busca-teste"
        valor="joao"
        aoMudar={aoMudar}
        rotulo="Pesquisar teste"
        placeholder="Buscar..."
        contagem={3}
        rotuloContagem="item(ns)"
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('3 item(ns) encontrado(s) para “joao”');

    fireEvent.click(screen.getByLabelText('Limpar busca'));
    expect(aoMudar).toHaveBeenCalledWith('');

    fireEvent.keyDown(screen.getByLabelText('Pesquisar teste'), { key: 'Escape' });
    expect(aoMudar).toHaveBeenCalledWith('');
  });
});
