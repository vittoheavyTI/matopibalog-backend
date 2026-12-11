import { beforeEach, describe, expect, test } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { EdicaoInterface } from './EdicaoInterface';
import { CHAVE_TEMA } from '../theme/interfaceTheme';

describe('Edição da Interface', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
  });

  test('tema pronto aplica ao vivo e salvar grava neste navegador', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: /Edição da Interface/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Petróleo noturno/ }));
    expect(document.documentElement.style.getPropertyValue('--tema-fundo')).toBe('#0a2e29');
    fireEvent.click(screen.getByRole('button', { name: 'Salvar tema' }));
    expect(JSON.parse(localStorage.getItem(CHAVE_TEMA) || '{}').nome).toBe('Petróleo noturno');
    expect(screen.getByRole('status')).toHaveTextContent('salvo neste navegador');
  });

  test('misturar cores, descartar e restaurar padrão funcionam', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /Aplicar mistura/ }));
    expect(screen.getByRole('button', { name: 'Salvar tema' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar alterações' }));
    expect(document.documentElement.style.getPropertyValue('--tema-fundo')).toBe('#f6f4ef');
    fireEvent.click(screen.getByRole('button', { name: /Azul noite/ }));
    fireEvent.click(screen.getByRole('button', { name: /Restaurar padrão/ }));
    expect(document.documentElement.style.getPropertyValue('--tema-fundo')).toBe('#f6f4ef');
    expect(localStorage.getItem(CHAVE_TEMA)).toBeNull();
  });

  test('avisa quando o contraste fica abaixo do AA', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Escolher cor: Texto principal'), { target: { value: '#f6f4ef' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/abaixo do mínimo de leitura/);
  });
});
