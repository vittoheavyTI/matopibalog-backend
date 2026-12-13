import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Regressão (Jordão, 2026-12-11): o "cardezinho" redundante da Edição da
// Interface em Configurações não pode voltar. O acesso é só a aba no
// conjunto unificado; cards de contagem grandes também não voltam
// (administrador não vê; operador vê chips discretos).
const fonte = fs.readFileSync(path.resolve(__dirname, 'Configuracoes.tsx'), 'utf8');
const app = fs.readFileSync(path.resolve(__dirname, '../App.tsx'), 'utf8');

describe('Configurações sem banner redundante', () => {
  it('não existe banner/card de chamada para Edição da Interface', () => {
    expect(fonte).not.toContain('Editar interface');
    expect(fonte).not.toContain('Temas modernos prontos e mistura de cores para fundo, menus, cards, texto e botões');
  });

  it('Edição da Interface aparece uma única vez como aba', () => {
    // Aba no conjunto unificado (1) + referência inline dentro da Aparência
    // do login (1). Nenhum banner/card de chamada além disso.
    const acessos = fonte.match(/to="\/configuracoes\/interface"/g) ?? [];
    expect(acessos).toHaveLength(2);
  });

  it('Edição da Interface é exclusiva do super admin (aba + rota)', () => {
    // Aba em Configurações só renderiza para super admin.
    expect(fonte).toContain("{user?.is_super_admin === true && (");
    // Rota direta também bloqueada para cliente (SuperAdminRoute).
    expect(app).toContain('path="configuracoes/interface" element={<SuperAdminRoute><EdicaoInterface /></SuperAdminRoute>}');
  });

  it('contagens de completude são chips só para não-administrador', () => {
    expect(fonte).toContain('{!ehAdministrador &&');
    expect(fonte).not.toContain('DADOS DA EMPRESA');
    expect(fonte).not.toContain('ABAS DISPONÍVEIS');
  });
});
