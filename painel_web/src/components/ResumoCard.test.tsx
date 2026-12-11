import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ResumoCard } from './ResumoCard';

describe('ResumoCard', () => {
  test('clicar dispara a ação de resolução e anuncia label, valor e ação', () => {
    const onClick = vi.fn();
    render(<ResumoCard label="Pendentes" valor="3" acao="Ver pendentes" onClick={onClick} />);
    const botao = screen.getByRole('button', { name: 'Pendentes: 3. Ver pendentes' });
    fireEvent.click(botao);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(botao).not.toHaveAttribute('aria-pressed');
  });

  test('filtro vigente é anunciado com aria-pressed', () => {
    render(<ResumoCard label="Ativos" valor="2" acao="Ver ativos" ativo onClick={() => {}} />);
    expect(screen.getByRole('button', { name: /Ativos/ })).toHaveAttribute('aria-pressed', 'true');
  });
});
