import { describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ErrorBoundary } from './ErrorBoundary';

const PaginaQuebrada = () => {
  throw new Error('chunk apagado');
};

// Regressão 2026-12-12: erro numa página derrubava o painel inteiro
// (página em branco). O boundary mostra a tela de erro e limpa ao trocar
// de rota (resetKey), sem prender o operador.
describe('ErrorBoundary', () => {
  test('erro de renderização mostra tela de erro, não página em branco', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary resetKey="/operacional">
        <PaginaQuebrada />
      </ErrorBoundary>,
    );
    expect(screen.getByText('Erro inesperado')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /recarregar página/i })).toBeInTheDocument();
  });

  test('trocar de rota (resetKey) limpa o erro e renderiza a nova página', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = render(
      <ErrorBoundary resetKey="/operacional">
        <PaginaQuebrada />
      </ErrorBoundary>,
    );
    expect(screen.getByText('Erro inesperado')).toBeInTheDocument();
    rerender(
      <ErrorBoundary resetKey="/mesa-frete">
        <p>Mesa de Frete</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('Mesa de Frete')).toBeInTheDocument();
  });
});
