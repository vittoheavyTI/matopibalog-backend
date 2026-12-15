import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { Login } from './Login';

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: null, login: vi.fn(), sessionValidationUnavailable: false, revalidarSessao: vi.fn(), logout: vi.fn() }),
}));
vi.mock('../hooks/useLoginConfig', () => ({
  useLoginConfig: () => ({
    configLoading: false, loginTemplate: 'classico', loginBg: '', loginLogo: '', loginLogoScale: 100, loginLogoY: 0,
    cardOpacity: 100, inputBorderColor: '#ddd6c6', inputBgColor: '#ffffff',
    contactPhone: '', contactEmail: '', footerText: '', footerColor: '#103b34', footerOpacity: 90,
    footerWidth: 60, footerFontSize: 12, footerBold: false, footerFontFamily: 'sans-serif',
    loginTitulo: 'Matopiba Log', loginSubtitulo: 'Operação sob controle', loginUsarTema: true,
    cardOffsetX: 0, cardOffsetY: 0, loginBgScale: 100, loginBgY: 0,
  }),
}));
vi.mock('../api', () => ({ default: { post: vi.fn() } }));

describe('Login — padrão da plataforma', () => {
  it('mostra marca, rótulos ligados aos campos e modal fecha com Escape', () => {
    render(<MemoryRouter><Login /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Matopiba Log' })).toBeTruthy();
    expect(screen.queryByText('Operação sob controle')).toBeNull(); // sem título/subtítulo visíveis: a logomarca identifica
    expect(screen.queryByText(/Sou motorista/)).toBeNull(); // motorista fora da plataforma
    expect(screen.getByLabelText('E-mail')).toBeTruthy();
    expect(screen.getByLabelText('Senha')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Esqueceu a senha?' }));
    expect(screen.getByRole('heading', { name: 'Recuperar senha' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('heading', { name: 'Recuperar senha' })).toBeNull();
  });
});
