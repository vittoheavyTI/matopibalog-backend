import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MotoristaCodigo } from './MotoristaCodigo';
import api from '../api';

vi.mock('../api', () => ({ default: { post: vi.fn() } }));
const post = vi.mocked(api.post);

describe('MotoristaCodigo — entrada pelo código da empresa', () => {
  beforeEach(() => post.mockReset());

  it('valida o código, mostra a empresa e conclui o vínculo', async () => {
    post
      .mockResolvedValueOnce({ data: { empresa_nome: 'Transportes Teste' } })
      .mockResolvedValueOnce({ data: { message: 'ok', empresa_nome: 'Transportes Teste' } });

    render(<MemoryRouter><MotoristaCodigo /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Código da empresa'), { target: { value: 'matoa1b2c3' } });
    expect((screen.getByLabelText('Código da empresa') as HTMLInputElement).value).toBe('MATO-A1B2C3');
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));

    await waitFor(() => expect(screen.getByText(/Transportes Teste/)).toBeTruthy());
    fireEvent.change(screen.getByLabelText('E-mail cadastrado pela empresa'), { target: { value: 'mot@teste.com' } });
    fireEvent.change(screen.getByLabelText('CPF'), { target: { value: '52998224725' } });
    fireEvent.change(screen.getByLabelText('Defina sua senha'), { target: { value: 'senha123' } });
    fireEvent.change(screen.getByLabelText('Confirme a senha'), { target: { value: 'senha123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ativar meu acesso' }));

    await waitFor(() => expect(screen.getByText('Vínculo concluído!')).toBeTruthy());
    expect(post).toHaveBeenCalledWith('/auth/motorista/reivindicar', expect.objectContaining({
      codigo_convite: 'MATO-A1B2C3',
      email: 'mot@teste.com',
    }));
  });

  it('código inválido mostra erro do backend', async () => {
    post.mockRejectedValueOnce({ response: { data: { message: 'Código de empresa inválido. Confira o código recebido e tente novamente.' } } });
    render(<MemoryRouter><MotoristaCodigo /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Código da empresa'), { target: { value: 'MATO-ZZZZZZ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  });
});
