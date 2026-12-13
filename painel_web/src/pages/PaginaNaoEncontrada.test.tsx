import { describe, test, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PaginaNaoEncontrada } from './PaginaNaoEncontrada';

describe('PaginaNaoEncontrada (Frente A)', () => {
  test('explica o 404 e oferece volta ao início', () => {
    render(<MemoryRouter><PaginaNaoEncontrada /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: /Página não encontrada/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Voltar ao início/ })).toHaveAttribute('href', '/');
  });
});
