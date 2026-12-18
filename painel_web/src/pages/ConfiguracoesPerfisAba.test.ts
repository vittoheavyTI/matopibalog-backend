import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Regressão (Jordão, 2026-12-17): em Configurações, "Perfis e permissões"
// era a única aba que atualizava a página ao clicar — era um Link para a
// rota /perfis-permissoes, enquanto as demais trocam o conteúdo no lugar.
// A aba vira interna (botão + conteúdo embutido), sem navegar/recarregar;
// a rota direta segue existindo para links antigos.
const fonte = fs.readFileSync(path.resolve(__dirname, 'Configuracoes.tsx'), 'utf8');

describe('Configurações — aba Perfis e permissões sem recarregar', () => {
  it('não navega para /perfis-permissoes ao clicar na aba', () => {
    expect(fonte).not.toContain('to="/perfis-permissoes"');
  });

  it('troca de aba no lugar, como as demais', () => {
    expect(fonte).toContain("onClick={() => selecionarAba('perfis')}");
    expect(fonte).toContain("activeTab === 'perfis'");
    expect(fonte).toContain('<PerfisPermissoes />');
  });

  it('mantém o mesmo gate permissions.manage (ou super-admin)', () => {
    expect(fonte).toContain("user?.effective_permissions?.['permissions.manage'] === true");
  });
});
