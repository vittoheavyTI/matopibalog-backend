import type React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TelaLoginVisual, resolverCoresLogin, type AparenciaLogin } from './LoginVisual';
import { TEMA_PADRAO, completarTema } from '../theme/interfaceTheme';

const configBase: AparenciaLogin = {
  loginLogo: 'data:image/png;base64,x', loginLogoScale: 120, loginLogoY: 10, loginLogoX: -24,
  loginBg: null, loginBgScale: 100, loginBgY: 0,
  loginTemplate: 'classico', loginTitulo: 'Minha Transportadora',
  loginSubtitulo: 'Fretes sob controle', loginUsarTema: true,
  footerText: 'Rodapé', contactPhone: '', contactEmail: '',
  footerColor: '#ffffff', footerOpacity: 70, footerFontSize: 14,
  footerBold: false, footerFontFamily: 'Arial', footerWidth: 80,
  inputBgColor: '#ffffff', inputBorderColor: '#e5e7eb',
  cardOpacity: 100, cardOffsetX: 12, cardOffsetY: -8,
};

describe('LoginVisual — prévia fiel ao login real', () => {
  it('prévia Clara aprovada: logomarca real, textos padronizados, card 412px e sem motorista', () => {
    render(<TelaLoginVisual config={configBase} tema={TEMA_PADRAO} modo="previa" larguraPalco={1280} alturaPalco={800} />);
    expect(screen.getByText('Entrar na plataforma')).toBeTruthy();
    expect(screen.getByText('Motoristas vinculados e autônomos.')).toBeTruthy();
    expect(screen.queryByText(/Sou motorista/)).toBeNull();
    const logo = screen.getByAltText('Matopiba Log');
    expect(logo.style.maxHeight).toBe('120px');
    // Fundo/recorte branco da logomarca funde no areia, sem caixa branca.
    expect(logo.style.mixBlendMode).toBe('multiply');
    const cartao = screen.getByTestId('cartao-login');
    expect(cartao.style.maxWidth).toBe('412px');
    const palco = screen.getByTestId('previa-login');
    expect(palco.style.width).toBe('1280px');
    expect(palco.style.height).toBe('800px');
  });

  it('cores vêm da Edição da Interface quando ligado; do template quando desligado', () => {
    const tema = completarTema({
      nome: 'Teste', fundo: '#101820', menu: '#16222c', card: '#1d2b38',
      texto: '#eef4f8', textoSuave: '#a9bcca', acento: '#7db4ff', botao: '#2563eb', borda: '#2c3d4d',
    });
    const comTema = resolverCoresLogin(configBase, tema);
    expect(comTema.fundo).toBe('#101820');
    expect(comTema.card).toBe('#1d2b38');
    expect(comTema.botao).toBe('#2563eb');
    expect(comTema.titulo).toBe(tema.textoTitulo);
    const semTema = resolverCoresLogin({ ...configBase, loginUsarTema: false }, tema);
    expect(semTema.botao).toBe('#185428'); // botão do template clássico
    expect(semTema.campoFundo).toBe('#ffffff');
  });

  it('splash inicial é suave, usa tema salvo e não tem verde forte de tela cheia', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const splashTema = readFileSync(resolve(process.cwd(), 'public/splash-tema.js'), 'utf8');
    expect(html).not.toContain('#103b34');
    expect(html).toContain('splash-cartao');
    expect(html).toContain('/splash-tema.js');
    expect(splashTema).toContain('matopibalog_tema_interface');
    const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(app).not.toContain('#103b34');
    expect(app).toContain('SplashInicial');
  });

  it('abas de Configurações são botões separados, sem fundo forte, duas linhas', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    const bloco = css.slice(css.indexOf('.config-abas-matopiba'), css.indexOf('.config-aba-matopiba {'));
    expect(bloco).toContain('background: transparent');
    expect(bloco).not.toContain('var(--tema-menu');
    const pagina = readFileSync(resolve(process.cwd(), 'src/pages/Configuracoes.tsx'), 'utf8');
    expect(pagina).toContain('flex-wrap gap-2');
    expect(pagina).not.toContain('flex-nowrap');
  });
});

describe('prévias por setor e barra de ações', () => {
  it('Edição da Interface: prévia por setor rolando junto, sem painel fixo, barra rente ao rodapé', () => {
    const pagina = readFileSync(resolve(process.cwd(), 'src/pages/EdicaoInterface.tsx'), 'utf8');
    expect(pagina).toContain('Pré-visualização deste setor');
    expect(pagina).toContain('{previaSecao(secao)}');
    expect(pagina).not.toContain('xl:sticky');
    expect(pagina).toContain('sticky bottom-2');
  });

  it('Aparência: prévia por setor, sem campo título/subtítulo, logo no card inteiro', () => {
    const pagina = readFileSync(resolve(process.cwd(), 'src/pages/Configuracoes.tsx'), 'utf8');
    expect(pagina).not.toContain('Título e subtítulo do login');
    expect(pagina).not.toContain('xl:sticky');
    expect(pagina.match(/<PreviaSetorLogin/g)?.length).toBeGreaterThanOrEqual(6);
    expect(pagina).toContain('logomarca no card de login');
    expect(pagina).toContain('Posição horizontal');
    expect(pagina).toContain('Configurações independentes por aparelho');
    expect(pagina).toContain('auto-rows-fr');
  });
});

describe('login da plataforma sem opção de motorista', () => {
  it('não mostra "Sou motorista" no login real nem na prévia', () => {
    const { unmount } = render(<TelaLoginVisual config={configBase} tema={TEMA_PADRAO} email="a@b.com" senha="x" />);
    expect(screen.queryByText(/Sou motorista/)).toBeNull();
    unmount();
    render(<TelaLoginVisual config={configBase} tema={TEMA_PADRAO} modo="previa" larguraPalco={1280} alturaPalco={800} />);
    expect(screen.queryByText(/Sou motorista/)).toBeNull();
    const pagina = readFileSync(resolve(process.cwd(), 'src/pages/Login.tsx'), 'utf8');
    expect(pagina).not.toContain('motorista-codigo');
    expect(pagina).toContain("client_type: 'web'");
  });
});

describe('login com Enter', () => {
  it('campo de e-mail recebe foco ao abrir e o formulário envia no submit (Enter)', () => {
    const onEntrar = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(<TelaLoginVisual config={configBase} tema={TEMA_PADRAO} email="a@b.com" senha="x" onEntrar={onEntrar} />);
    const email = screen.getByLabelText('E-mail');
    expect(document.activeElement).toBe(email);
    expect(email.getAttribute('name')).toBe('email');
    expect(screen.getByLabelText('Senha').getAttribute('name')).toBe('password');
    fireEvent.submit(email.closest('form')!);
    expect(onEntrar).toHaveBeenCalledTimes(1);
    const pagina = readFileSync(resolve(process.cwd(), 'src/pages/Login.tsx'), 'utf8');
    expect(pagina).toContain('new FormData(form)');
  });
});
