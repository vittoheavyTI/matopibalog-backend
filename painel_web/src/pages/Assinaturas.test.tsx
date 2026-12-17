import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { Assinaturas, AssinarDocumento } from './Assinaturas';
import api from '../api';

vi.mock('../api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../utils/versionCheck', () => ({ garantirVersaoAtual: vi.fn(async () => true) }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { nome: 'Gestor Teste', email: 'gestor@teste.local', effective_permissions: { 'documents.manage': true } } }),
}));

describe('Central de Assinaturas', () => {
  it('mostra fila, ordem, testemunha e documento de teste', async () => {
    (api.get as any).mockImplementation((url: string) => Promise.resolve({
      data: url.endsWith('/modelos')
        ? { empresa_id: 'empresa-1', modelos: [] }
        : {
            empresa_id: 'empresa-1',
            envelopes: [{
              envelope: {
                id: 'env-1', empresa_id: 'empresa-1', titulo: 'Contrato motorista', tipo: 'contrato',
                documento_texto: 'Texto', documento_hash: 'a'.repeat(64), nivel: 'simples',
                metodo: 'interno_otp', ambiente: 'homologacao', status: 'aguardando_assinaturas',
                expira_em: '2026-12-24T12:00:00Z', criado_em: '2026-12-17T12:00:00Z',
              },
              signatarios: [
                { id: 's1', nome: 'Motorista', email: 'm@teste.local', papel: 'signatario', ordem: 1, status: 'pendente', atual: true },
                { id: 's2', nome: 'Testemunha', email: 't@teste.local', papel: 'testemunha', ordem: 2, status: 'pendente' },
              ],
              eventos: [],
            }],
          },
    }));
    render(<Assinaturas />);
    await waitFor(() => expect(screen.getByText('Contrato motorista')).toBeTruthy());
    expect(screen.getByText('Central de Assinaturas')).toBeTruthy();
    expect(screen.getByText('Criar documento de teste')).toBeTruthy();
    expect(screen.getAllByText(/testemunha/).length).toBeGreaterThan(0);
    expect(screen.getByText('Sua vez')).toBeTruthy();
  });
});

describe('AssinarDocumento OTP', () => {
  it('enviado:false em homologação mostra código de teste, nunca falso sucesso', async () => {
    (api.get as any).mockResolvedValue({ data: {
      envelope: { titulo: 'Teste', documento_texto: 'Doc', documento_hash: 'a'.repeat(64), status: 'aguardando_assinaturas', ambiente: 'homologacao', expira_em: '2026-12-24T12:00:00Z' },
      signatario: { id: 's1', nome: 'Ana', papel: 'signatario', ordem: 1, status: 'pendente', atual: true },
      sua_vez: true, consentimento_texto: 'Consinto.',
      signatarios: [{ id: 's1', nome: 'Ana', email: 'a@teste.local', papel: 'signatario', ordem: 1, status: 'pendente', atual: true }],
    } });
    (api.post as any).mockResolvedValue({ data: { enviado: false, motivo: 'desabilitado', codigo_teste: '123456', message: 'E-mail não enviado nesta configuração.' } });
    render(<MemoryRouter initialEntries={['/assinar/token-teste']}><Routes><Route path="/assinar/:token" element={<AssinarDocumento />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Enviar código ao meu e-mail')).toBeTruthy());
    fireEvent.click(screen.getByText('Enviar código ao meu e-mail'));
    await waitFor(() => expect(screen.getByText(/E-mail não enviado nesta configuração\. Código de teste: 123456/)).toBeTruthy());
    expect(screen.queryByText('Código enviado ao seu e-mail.')).toBeNull();
  });
});

describe('AssinarDocumento bundle antigo', () => {
  it('versão desatualizada não pede código nem afirma envio', async () => {
    const { garantirVersaoAtual } = await import('../utils/versionCheck');
    (garantirVersaoAtual as any).mockResolvedValueOnce(false);
    (api.get as any).mockResolvedValue({ data: {
      envelope: { titulo: 'Teste', documento_texto: 'Doc', documento_hash: 'a'.repeat(64), status: 'aguardando_assinaturas', ambiente: 'homologacao', expira_em: '2026-12-24T12:00:00Z' },
      signatario: { id: 's1', nome: 'Ana', papel: 'signatario', ordem: 1, status: 'pendente', atual: true },
      sua_vez: true, consentimento_texto: 'Consinto.',
      signatarios: [{ id: 's1', nome: 'Ana', email: 'a@teste.local', papel: 'signatario', ordem: 1, status: 'pendente', atual: true }],
    } });
    (api.post as any).mockClear();
    render(<MemoryRouter initialEntries={['/assinar/token-teste']}><Routes><Route path="/assinar/:token" element={<AssinarDocumento />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Enviar código ao meu e-mail')).toBeTruthy());
    fireEvent.click(screen.getByText('Enviar código ao meu e-mail'));
    await waitFor(() => expect(screen.getByText(/Nova versão publicada/)).toBeTruthy());
    expect(api.post).not.toHaveBeenCalled();
    expect(screen.queryByText('Código enviado ao seu e-mail.')).toBeNull();
  });
});

describe('AssinarDocumento homologação com e-mail aceito', () => {
  it('enviado:true em homologação mostra código de teste como fallback de entrega', async () => {
    (api.get as any).mockResolvedValue({ data: {
      envelope: { titulo: 'Teste', documento_texto: 'Doc', documento_hash: 'a'.repeat(64), status: 'aguardando_assinaturas', ambiente: 'homologacao', expira_em: '2026-12-24T12:00:00Z' },
      signatario: { id: 's1', nome: 'Ana', papel: 'signatario', ordem: 1, status: 'pendente', atual: true },
      sua_vez: true, consentimento_texto: 'Consinto.',
      signatarios: [{ id: 's1', nome: 'Ana', email: 'a@teste.local', papel: 'signatario', ordem: 1, status: 'pendente', atual: true }],
    } });
    (api.post as any).mockResolvedValue({ data: { enviado: true, motivo: null, codigo_teste: '654321', message: 'Código enviado ao seu e-mail.' } });
    render(<MemoryRouter initialEntries={['/assinar/token-teste']}><Routes><Route path="/assinar/:token" element={<AssinarDocumento />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Enviar código ao meu e-mail')).toBeTruthy());
    fireEvent.click(screen.getByText('Enviar código ao meu e-mail'));
    await waitFor(() => expect(screen.getByText(/Em homologação, código de teste: 654321/)).toBeTruthy());
  });
});
