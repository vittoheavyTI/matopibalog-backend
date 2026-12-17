import { describe, test, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}));

import api from '../api';
import { Conversas } from './Conversas';

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const conversa = { id: 'c1', contato_nome: 'Cliente Teste', telefone_mascarado: '+55 (77) *****-0000', status: 'aberta', canal_preferido: 'whatsapp' };

function montar(statusQr: any, entrada = '/conversas') {
  mockApi.get.mockImplementation((url: string) => {
    if (url === '/conversas/capabilities') return Promise.resolve({ data: {
      disponivel: true, suporte: true, super_admin: true,
      conector: { conectado: false, status: 'desconectado', habilitado: true },
    } });
    if (url === '/conversas/qr/status') return Promise.resolve({ data: { conector: statusQr } });
    if (url === '/conversas/qr/quarentena') return Promise.resolve({ data: { quarentena: [] } });
    if (url === '/conversas') return Promise.resolve({ data: { conversas: [conversa] } });
    if (url === '/conversas/c1') return Promise.resolve({ data: { mensagens: [] } });
    return Promise.resolve({ data: {} });
  });
  return render(<MemoryRouter initialEntries={[entrada]}><Conversas /></MemoryRouter>);
}

beforeEach(() => { vi.clearAllMocks(); });

describe('Conversas QR estado (2026-12-16)', () => {
  test('composer usa status conectado do polling, nao capabilities inicial desconectado', async () => {
    montar({ conectado: true, status: 'conectado', habilitado: true, numero_mascarado: '+55 (77) *****-9572' });
    const campo = await screen.findByLabelText('Mensagem');
    await waitFor(() => expect(campo).toHaveAttribute('placeholder', 'Escreva a mensagem'));
    fireEvent.change(campo, { target: { value: 'Ola' } });
    expect(screen.getByRole('button', { name: /Enviar/i })).not.toBeDisabled();
  });

  test('primeiro clique em Conectar nao apaga QR valido ainda nao expirado', async () => {
    const expira = new Date(Date.now() + 55000).toISOString();
    montar({ conectado: false, status: 'conectando', habilitado: true, qr_data_url: 'data:image/png;base64,QR', qr_expira_em: expira });
    mockApi.post.mockResolvedValue({ data: { conector: { conectado: false, status: 'conectando', habilitado: true, qr_data_url: null } } });
    fireEvent.click(await screen.findByRole('button', { name: 'Conexão QR' }));
    expect(await screen.findByAltText(/QR Code para conectar/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Conectar por QR' }));
    await waitFor(() => expect(mockApi.post).toHaveBeenCalledWith('/conversas/qr/conectar'));
    await waitFor(() => expect(screen.getByAltText(/QR Code para conectar/i)).toBeInTheDocument());
  });
  test('ticket abre conversa vinculada sem enviar mensagem', async () => {
    mockApi.post.mockResolvedValue({ data: { conversa } });
    montar({ conectado: true, status: 'conectado', habilitado: true }, '/conversas?ticket=t1');
    expect((await screen.findAllByText('Cliente Teste')).length).toBeGreaterThan(0);
    await waitFor(() => expect(mockApi.post).toHaveBeenCalledWith('/conversas/abrir-ticket/t1'));
    expect(mockApi.post).not.toHaveBeenCalledWith(expect.stringContaining('/mensagens'), expect.anything());
  });

  test('ticket sem telefone mostra motivo e nao envia', async () => {
    mockApi.post.mockRejectedValue({ response: { data: { message: 'Solicitante sem telefone válido para WhatsApp.' } } });
    montar({ conectado: true, status: 'conectado', habilitado: true }, '/conversas?ticket=t1');
    expect(await screen.findByRole('alert')).toHaveTextContent('sem telefone válido');
    expect(mockApi.post).toHaveBeenCalledTimes(1);
  });
});
