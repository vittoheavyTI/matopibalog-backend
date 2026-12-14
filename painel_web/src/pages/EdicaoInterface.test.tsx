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
    fireEvent.click(screen.getByRole('button', { name: /Salvar tema do/ }));
    expect(JSON.parse(localStorage.getItem(CHAVE_TEMA) || '{}').tablet?.nome).toBe('Petróleo noturno');
    expect(screen.getByRole('status')).toHaveTextContent('salvo neste navegador');
  });

  test('misturar cores, descartar e restaurar padrão funcionam', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /Aplicar mistura/ }));
    expect(screen.getByRole('button', { name: /Salvar tema do/ })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar alterações' }));
    expect(document.documentElement.style.getPropertyValue('--tema-fundo')).toBe('#e9e1cf');
    fireEvent.click(screen.getByRole('button', { name: /Azul noite/ }));
    fireEvent.click(screen.getByRole('button', { name: /Restaurar padrão do/ }));
    expect(document.documentElement.style.getPropertyValue('--tema-fundo')).toBe('#e9e1cf');
    expect(JSON.parse(localStorage.getItem(CHAVE_TEMA) || '{}').tablet).toBeUndefined();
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
    // Direção B: Glass desligado por padrão, opacidade é só a transparência
    // (60% de transparência = 40% de opacidade; restaurar volta a sólido).
    expect(document.documentElement.style.getPropertyValue('--tema-sidebar-fundo')).toContain('40%');
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão: Transparência da sidebar' }));
    expect(document.documentElement.style.getPropertyValue('--tema-sidebar-fundo')).toContain('100%');

    fireEvent.change(screen.getByLabelText('Escolher cor: Fundo da sidebar'), { target: { value: '#123456' } });
    expect(document.documentElement.style.getPropertyValue('--tema-sidebar-fundo-solido')).toBe('#123456');
    // Fundo da tela não muda junto: controles separados.
    expect(document.documentElement.style.getPropertyValue('--tema-fundo')).toBe('#e9e1cf');
    fireEvent.click(screen.getByRole('button', { name: /Restaurar padrão da seção Sidebar/ }));
    expect(document.documentElement.style.getPropertyValue('--tema-sidebar-fundo-solido')).toBe('#4e6253');
  });

  test('sidebar: fundo/fonte do selecionado, fundo/fonte do hover e fonte normal separados', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Escolher cor: Fonte normal da sidebar'), { target: { value: '#111111' } });
    fireEvent.change(screen.getByLabelText('Escolher cor: Fundo do item selecionado'), { target: { value: '#222222' } });
    fireEvent.change(screen.getByLabelText('Escolher cor: Fonte do item selecionado'), { target: { value: '#333333' } });
    fireEvent.change(screen.getByLabelText('Escolher cor: Fundo ao passar o mouse'), { target: { value: '#444444' } });
    fireEvent.change(screen.getByLabelText('Escolher cor: Fonte ao passar o mouse'), { target: { value: '#555555' } });
    const estilo = document.documentElement.style;
    expect(estilo.getPropertyValue('--tema-sidebar-texto')).toBe('#111111');
    expect(estilo.getPropertyValue('--tema-sidebar-ativo')).toBe('#222222');
    expect(estilo.getPropertyValue('--tema-sidebar-ativo-texto')).toBe('#333333');
    expect(estilo.getPropertyValue('--tema-sidebar-hover')).toBe('#444444');
    expect(estilo.getPropertyValue('--tema-sidebar-hover-texto')).toBe('#555555');
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão: Fonte ao passar o mouse' }));
    expect(estilo.getPropertyValue('--tema-sidebar-hover-texto')).toBe('#eef3ec');
  });

  test('RGB/HSL editam a cor e restaurar individual volta ao padrão', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('R de Texto principal'), { target: { value: '255' } });
    expect(document.documentElement.style.getPropertyValue('--tema-texto')).toBe('#ff2a24');
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão: Texto principal' }));
    expect(document.documentElement.style.getPropertyValue('--tema-texto')).toBe('#232a24');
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
    expect(document.documentElement.style.getPropertyValue('--tema-campo-fundo')).toBe('#f2ead8');

    fireEvent.change(screen.getByLabelText('Arredondamento dos cards'), { target: { value: '4' } });
    expect(document.documentElement.style.getPropertyValue('--tema-card-raio')).toBe('4px');
    fireEvent.click(screen.getByRole('button', { name: /Restaurar padrão da seção Cards/ }));
    expect(document.documentElement.style.getPropertyValue('--tema-card-raio')).toBe('8px');
  });
});

describe('Edição da Interface — aparelhos independentes', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
  });

  test('indicador do aparelho, herança e restaurar por aparelho', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    // jsdom tem 1024px = Tablet, herdando do Computador.
    expect(screen.getByRole('heading', { name: /Editando: Tablet/ })).toBeInTheDocument();
    expect(screen.getByText('herdando do Computador')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Celular/ }));
    expect(screen.getByRole('heading', { name: /Editando: Celular/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Azul noite/ }));
    fireEvent.click(screen.getByRole('button', { name: /Salvar tema do Celular/ }));
    const salvo = JSON.parse(localStorage.getItem(CHAVE_TEMA) || '{}');
    expect(salvo.celular?.nome).toBe('Azul noite');
    expect(salvo.desktop?.nome).toBe('Sálvia e areia'); // base intacta
    fireEvent.click(screen.getByRole('button', { name: /Restaurar padrão do Celular/ }));
    expect(JSON.parse(localStorage.getItem(CHAVE_TEMA) || '{}').celular).toBeUndefined();
  });

  test('controles novos da sidebar: submenus, Glass, alto-relevo e salto', () => {
    render(<MemoryRouter><EdicaoInterface /></MemoryRouter>);
    expect(screen.getByLabelText('Submenus por título de grupo')).toBeInTheDocument();
    expect(screen.getByLabelText('Comportamento ao abrir um submenu')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Submenus por título de grupo'), { target: { value: 'expansivel' } });
    expect(screen.getByLabelText('Comportamento ao abrir um submenu')).toBeEnabled();
    // Direção B: Glass desligado e alto-relevo ligado por padrão.
    expect(screen.getByLabelText(/Efeito Glass/)).not.toBeChecked();
    expect(screen.getByLabelText('Intensidade do efeito Glass')).toBeInTheDocument();
    expect(screen.getByLabelText(/alto-relevo/)).toBeChecked();
    fireEvent.click(screen.getByLabelText(/alto-relevo/));
    expect(document.documentElement.dataset.sidebarAltoRelevo).toBe('0');
    fireEvent.click(screen.getByLabelText(/Saltar para a frente/));
    expect(document.documentElement.dataset.sidebarHoverSalto).toBe('1');
  });
});
