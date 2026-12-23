import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { MinhaConta } from './MinhaConta';

const mockApi = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn() }));
vi.mock('../api', () => ({ default: mockApi }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { nome: 'TESTE Comercial', email: 'comercial@teste.local', effective_permissions: {} } }),
}));

describe('Minha conta (próprio usuário, sem permissão extra)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.get.mockResolvedValue({ data: { nome: 'TESTE Comercial', email: 'comercial@teste.local' } });
    mockApi.patch.mockResolvedValue({ data: {} });
    mockApi.post.mockResolvedValue({ data: {} });
  });

  test('usuário sem nenhuma permissão vê perfil e troca a própria senha', async () => {
    render(<MinhaConta />);
    expect(await screen.findByText('Minha conta')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Senha atual'), { target: { value: 'atual123' } });
    fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: 'nova1234' } });
    fireEvent.change(screen.getByLabelText('Confirmar nova senha'), { target: { value: 'nova1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Trocar senha' }));
    await waitFor(() => expect(mockApi.post).toHaveBeenCalledWith('/auth/trocar-senha', {
      senha_atual: 'atual123', nova_senha: 'nova1234',
    }));
    expect(await screen.findByText(/Senha atualizada/)).toBeInTheDocument();
  });

  test('troca de senha traz conta logada como username e campos vazios', async () => {
    render(<MinhaConta />);
    const conta = await screen.findByLabelText('Conta');
    expect(conta).toHaveValue('comercial@teste.local');
    expect(conta).toHaveAttribute('autocomplete', 'username');
    expect(conta).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Senha atual')).toHaveValue('');
    expect(screen.getByLabelText('Senha atual')).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByLabelText('Nova senha')).toHaveValue('');
    expect(screen.getByLabelText('Nova senha')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('Confirmar nova senha')).toHaveAttribute('autocomplete', 'new-password');
  });

  test('rota /minha-conta não usa PermissionRoute e avatar aponta para ela', () => {
    const app = readFileSync('src/App.tsx', 'utf8');
    expect(app).toContain('path="minha-conta" element={<MinhaConta />}');
    const layout = readFileSync('src/components/Layout.tsx', 'utf8');
    expect(layout).toContain("navigate('/minha-conta')");
    expect(layout).not.toContain("navigate('/configuracoes?aba=perfil')");
  });
});
