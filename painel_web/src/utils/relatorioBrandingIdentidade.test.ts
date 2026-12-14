import { describe, expect, it } from 'vitest';
import {
  resolverLogoRelatorio,
  resolverIdentidadeRelatorio,
  resolverGeradoPor,
  lerClaimsSessao,
} from './relatorioBranding';
import { resolverPeriodoRelatorio } from './periodoRelatorio';

// Lote 2 (2026-12-14): identidade do gerador nos PDFs + período fonte única.

const empresaComDados = {
  temEmpresa: true as const,
  nome: 'TRANSPORTES EXEMPLO',
  linhaEndereco: 'Rua A, Cidade-BA',
  linhaContato: 'CNPJ: 00.000.000/0001-00 | Tel: (77) 99999-0000',
};

describe('identidade do gerador', () => {
  it('empresa com logo usa a logo dela', () => {
    expect(resolverLogoRelatorio('data:image/png;base64,empresa', 'data:image/png;base64,global', false))
      .toBe('data:image/png;base64,empresa');
  });

  it('empresa SEM logo NÃO cai na logo global (fallback textual)', () => {
    expect(resolverLogoRelatorio(null, 'data:image/png;base64,global', false)).toBeNull();
    expect(resolverLogoRelatorio('  ', 'data:image/png;base64,global', false)).toBeNull();
    const id = resolverIdentidadeRelatorio({
      isSuperAdmin: false, empresaLogo: null, globalLogo: 'data:image/png;base64,global',
      empresa: empresaComDados,
    });
    expect(id.tipo).toBe('empresa');
    if (id.tipo === 'empresa') {
      expect(id.logo).toBeNull();
      expect(id.nome).toBe('TRANSPORTES EXEMPLO');
    }
  });

  it('super-admin gerando usa identidade da plataforma', () => {
    expect(resolverLogoRelatorio('data:image/png;base64,empresa', 'data:image/png;base64,global', true))
      .toBe('data:image/png;base64,global');
    const id = resolverIdentidadeRelatorio({
      isSuperAdmin: true, empresaLogo: 'x', globalLogo: 'g', empresa: empresaComDados,
    });
    expect(id).toEqual({ tipo: 'plataforma', logo: 'g' });
  });

  it('empresa sem dados cacheados usa nome da sessão, nunca Matopiba', () => {
    const id = resolverIdentidadeRelatorio({
      isSuperAdmin: false, empresaLogo: null, globalLogo: 'g',
      empresa: { temEmpresa: false }, empresaNome: 'Frota do Vale',
    });
    expect(id.tipo).toBe('empresa');
    if (id.tipo === 'empresa') expect(id.nome).toBe('FROTA DO VALE');
  });

  it('gerado por: nome > e-mail do JWT > rótulo', () => {
    expect(resolverGeradoPor({ geradoPor: 'Ana', emailJwt: 'ana@x', isSuperAdmin: false })).toBe('Ana');
    expect(resolverGeradoPor({ emailJwt: 'ana@x', isSuperAdmin: false })).toBe('ana@x');
    expect(resolverGeradoPor({ isSuperAdmin: true })).toBe('Super-admin da plataforma');
    expect(resolverGeradoPor({ isSuperAdmin: false })).toBe('Usuário da empresa');
  });

  it('claims do JWT: super-admin e e-mail; token inválido = null (fail-safe)', () => {
    const payload = btoa(JSON.stringify({ is_super_admin: true, email: 'dono@x' }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(lerClaimsSessao(`h.${payload}.s`)).toEqual({ isSuperAdmin: true, email: 'dono@x' });
    expect(lerClaimsSessao('lixo')).toBeNull();
    expect(lerClaimsSessao(null)).toBeNull();
  });
});

describe('período fonte única', () => {
  it('mensal rotula e delimita o mês (não as datas personalizadas)', () => {
    const p = resolverPeriodoRelatorio({
      tipo: 'mensal', selectedDate: '2026-02', startDate: '2025-01-01', endDate: '2025-01-31',
    });
    expect(p.ok).toBe(true);
    if (p.ok) {
      expect(p.rotulo).toContain('FEVEREIRO');
      expect(p.periodoTexto).toBe('01/02/2026 até 28/02/2026');
    }
  });

  it('anual delimita o ano inteiro', () => {
    const p = resolverPeriodoRelatorio({
      tipo: 'anual', selectedDate: '2026-06', startDate: '2025-01-01', endDate: '2025-01-31',
    });
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.periodoTexto).toBe('01/01/2026 até 31/12/2026');
  });

  it('inválidos viram mensagem pt-BR, sem RangeError', () => {
    expect(resolverPeriodoRelatorio({ tipo: 'mensal', selectedDate: '', startDate: '', endDate: '' }).ok).toBe(false);
    const invertido = resolverPeriodoRelatorio({
      tipo: 'personalizado', selectedDate: '', startDate: '2026-12-15', endDate: '2026-12-14',
    });
    expect(invertido.ok).toBe(false);
    if (!invertido.ok) expect(invertido.erro).toMatch(/data inicial é posterior/);
    expect(resolverPeriodoRelatorio({
      tipo: 'personalizado', selectedDate: '', startDate: '', endDate: '2026-12-14',
    }).ok).toBe(false);
  });
});

import { desenharBrandingRelatorio } from './relatorioBranding';

// Doc fake: registra textos e imagens que o cabeçalho desenharia no PDF.
function docFake() {
  const textos: string[] = [];
  const imagens: string[] = [];
  const doc: any = {
    setFontSize: () => doc, setFont: () => doc, setTextColor: () => doc,
    text: (t: string) => { textos.push(t); return doc; },
    addImage: (img: string) => { imagens.push(img); return doc; },
  };
  return { doc, textos, imagens };
}

describe('cabeçalho desenhado por perfil', () => {
  const store = new Map<string, string>();
  // @ts-ignore ambiente de teste
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };

  it('empresa COM logo: logo dela + dados dela + gerado por', async () => {
    store.clear();
    store.set('matopibalog_empresa_logo', 'data:image/png;base64,EMPRESA');
    store.set('matopibalog_logo', 'data:image/png;base64,GLOBAL');
    store.set('matopibalog_company', JSON.stringify({
      nome: 'Transportes Exemplo', endereco: 'Rua A', cidade: 'LEM', estado: 'BA',
      cnpj: '00.000.000/0001-00', telefone: '77999990000',
    }));
    // Image que sempre falha ao decodificar em jsdom → sem addImage, mas o
    // texto da empresa e o carimbo precisam sair.
    const { doc, textos } = docFake();
    await desenharBrandingRelatorio(doc, { geradoPor: 'Ana', isSuperAdmin: false });
    expect(textos).toContain('TRANSPORTES EXEMPLO');
    expect(textos.some((t) => t.startsWith('Gerado em '))).toBe(true);
    expect(textos).toContain('Gerado por Ana');
    expect(textos).not.toContain('MATOPIBA LOG - GESTÃO DE FROTAS');
  });

  it('empresa SEM logo: texto da empresa, nunca identidade global', async () => {
    store.clear();
    store.set('matopibalog_logo', 'data:image/png;base64,GLOBAL');
    store.set('matopibalog_company', JSON.stringify({ nome: 'Frota do Vale' }));
    const { doc, textos, imagens } = docFake();
    await desenharBrandingRelatorio(doc, { geradoPor: 'Bruno', isSuperAdmin: false });
    expect(imagens).toEqual([]);
    expect(textos).toContain('FROTA DO VALE');
    expect(textos).toContain('Gerado por Bruno');
    expect(textos).not.toContain('MATOPIBA LOG - GESTÃO DE FROTAS');
  });

  it('super-admin: identidade Matopiba Log + gerado por ele', async () => {
    store.clear();
    store.set('matopibalog_empresa_logo', 'data:image/png;base64,EMPRESA');
    store.set('matopibalog_company', JSON.stringify({ nome: 'Transportes Exemplo' }));
    const { doc, textos } = docFake();
    await desenharBrandingRelatorio(doc, { geradoPor: 'Jordão', isSuperAdmin: true });
    expect(textos).toContain('MATOPIBA LOG - GESTÃO DE FROTAS');
    expect(textos).toContain('Gerado por Jordão');
    expect(textos).not.toContain('TRANSPORTES EXEMPLO');
  });
});
