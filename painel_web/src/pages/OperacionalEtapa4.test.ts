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
});
