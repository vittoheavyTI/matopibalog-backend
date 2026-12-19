import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const fonte = fs.readFileSync(path.resolve(__dirname, 'Operacional.tsx'), 'utf8');

describe('Estrutura Operacional — etapa 4', () => {
  it('setup guiado com regra CNPJ e árvore da estrutura', () => {
    expect(fonte).toContain('Configuração guiada');
    expect(fonte).toContain('Tem CNPJ próprio? É empresa do grupo.');
    expect(fonte).toContain('Árvore da estrutura');
  });

  it('filial com CNPJ, endereço, CEP e responsável', () => {
    expect(fonte).toContain('CNPJ da filial (opcional)');
    expect(fonte).toContain('Responsável pela unidade');
    expect(fonte).toContain("value=\"filial\"");
  });

  it('centros de custo ligáveis a unidade ou empresa, com aviso pré-migration', () => {
    expect(fonte).toContain('Centros de custo');
    expect(fonte).toContain('Empresa inteira');
    expect(fonte).toContain('/operacional/centros-custo');
    expect(fonte).toContain('aguardam a migration 101');
  });
  it('fluxo explicado: grupo opcional, filial antes da região, escopo por último', () => {
    expect(fonte).toContain('Ordem recomendada');
    expect(fonte).toContain('A filial vem antes da região');
    expect(fonte).toContain('Ativar controle por escopo (passo final)');
    expect(fonte).toContain('Grupo empresarial reúne');
    expect(fonte).toContain('Unidade padrão');
  });

  it('CEP primeiro pela integração nativa, código gerável e busca de usuário sem ID manual', () => {
    expect(fonte).toContain("from '../components/CampoCepEndereco'");
    expect(fonte).toContain('<CampoCepEndereco');
    expect(fonte).not.toContain('viacep.com.br/ws/');
    expect(fonte).toContain('integração nativa do sistema preenche');
    expect(fonte).toContain('Gerar código');
    expect(fonte).toContain('Busque o usuário por nome ou e-mail');
    expect(fonte).toContain('Responsável pela unidade (busque o usuário do sistema)');
    expect(fonte).not.toContain('placeholder="ID do usuário"');
  });

  it('ativar controle usa modal próprio e lista admins sem escopo antes', () => {
    expect(fonte).toContain('confirmarAtivacao');
    expect(fonte).toContain('adminsSemEscopo');
    expect(fonte).toContain('administrador(es) sem escopo');
    expect(fonte).toContain('Ir ao passo 5');
    expect(fonte).not.toContain("window.confirm('Ativar o controle por escopo");
  });

  it('responsável da filial ≠ vínculo de escopo, explicado na tela', () => {
    expect(fonte).toContain('Vincular usuários aos escopos (quem enxerga o quê)');
    expect(fonte).toContain('Pessoa de referência desta unidade');
    expect(fonte).toContain('não concede acesso');
    expect(fonte).toContain('Convide ou crie o usuário antes');
    expect(fonte).toContain('antes</strong> de ativar o controle por escopo');
  });
});
