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
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão' }));
    expect(document.documentElement.style.getPropertyValue('--tema-fundo')).toBe('#f6f4ef');
    expect(localStorage.getItem(CHAVE_TEMA)).toBeNull();
  });

  test('avisa quando o contraste fica abaixo do AA', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Escolher cor: Texto principal'), { target: { value: '#f6f4ef' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/abaixo do mínimo de leitura/);
  });
});

describe('Edição da Interface v2 — sidebar separada', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
  });

  test('seção da sidebar tem transparência, largura e restaurar individual/seção', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: /Sidebar \(menu lateral\)/ })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Transparência da sidebar'), { target: { value: '60' } });
    expect(document.documentElement.style.getPropertyValue('--tema-sidebar-fundo')).toContain('40%');
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão: Transparência da sidebar' }));
    expect(document.documentElement.style.getPropertyValue('--tema-sidebar-fundo')).toContain('78%');

    fireEvent.change(screen.getByLabelText('Escolher cor: Fundo da sidebar'), { target: { value: '#123456' } });
    expect(document.documentElement.style.getPropertyValue('--tema-sidebar-fundo-solido')).toBe('#123456');
    // Fundo da tela não muda junto: controles separados.
    expect(document.documentElement.style.getPropertyValue('--tema-fundo')).toBe('#f6f4ef');
    fireEvent.click(screen.getByRole('button', { name: /Restaurar padrão da seção Sidebar/ }));
    expect(document.documentElement.style.getPropertyValue('--tema-sidebar-fundo-solido')).toBe('#eef5ee');
  });

  test('RGB/HSL editam a cor e restaurar individual volta ao padrão', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('R de Texto principal'), { target: { value: '255' } });
    expect(document.documentElement.style.getPropertyValue('--tema-texto')).toBe('#ff2b22');
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão: Texto principal' }));
    expect(document.documentElement.style.getPropertyValue('--tema-texto')).toBe('#1c2b22');
    expect(screen.getByLabelText('H de Texto principal')).toBeInTheDocument();
  });
});

describe('Edição da Interface v3 — cards e campos separados', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
  });

  test('controles de campos e cards aplicam e restauram individualmente', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Cards' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Campos e entradas' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Escolher cor: Fundo dos campos'), { target: { value: '#fef3c7' } });
    expect(document.documentElement.style.getPropertyValue('--tema-campo-fundo')).toBe('#fef3c7');
    fireEvent.change(screen.getByLabelText('Espessura da borda dos campos'), { target: { value: '3' } });
    expect(document.documentElement.style.getPropertyValue('--tema-campo-borda-espessura')).toBe('3px');
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão: Fundo dos campos' }));
    expect(document.documentElement.style.getPropertyValue('--tema-campo-fundo')).toBe('#ffffff');

    fireEvent.change(screen.getByLabelText('Arredondamento dos cards'), { target: { value: '4' } });
    expect(document.documentElement.style.getPropertyValue('--tema-card-raio')).toBe('4px');
    fireEvent.click(screen.getByRole('button', { name: /Restaurar padrão da seção Cards/ }));
    expect(document.documentElement.style.getPropertyValue('--tema-card-raio')).toBe('22px');
  });
});
