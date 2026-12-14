// painel_web/src/utils/relatorioBranding.ts
// Cabeçalho PADRÃO dos relatórios em PDF (jsPDF). Fonte única para o bloco de
// branding — logo da empresa (per-tenant) + identificação — reaproveitado por
// todos os geradores (Relatorios, ResumoMotorista). Assim o cabeçalho fica
// consistente e a robustez (logo ausente/inválida/lenta, formato, aspecto) vive
// num lugar só.
//
// IDENTIDADE DO GERADOR (Lote 2, 2026-12-14): quem gera manda no cabeçalho.
// - Usuário de EMPRESA: só logo/dados da PRÓPRIA empresa (logomarca per-tenant
//   `matopibalog_empresa_logo` + dados `matopibalog_company`, hidratados pelo
//   Sidebar/Configurações). Sem logo da empresa → fallback TEXTUAL da empresa,
//   NUNCA a logo global do Matopiba (antes caía nela e o comprovante parecia
//   da plataforma).
// - SUPER-ADMIN gerando: identidade da plataforma (logo global
//   `matopibalog_logo` + "MATOPIBA LOG"). Só nesse caso.
// - Todo PDF carimba "Gerado em …" e "Gerado por …" (nome informado pelo
//   chamador ou e-mail do JWT).
//
// Este helper desenha SÓ o branding (topo). Cada relatório mantém o seu título e
// os parâmetros filtrados (período/alvo) logo abaixo — nada de layout de tabela.

import type { jsPDF } from 'jspdf';
import { exibirTelefone } from './telefone';

const LOGO_MAX_W = 35;
const LOGO_MAX_H = 20;

export type FormatoImagem = 'PNG' | 'JPEG' | 'WEBP';

// Formato da imagem a partir do data URL (default PNG). Passar o formato certo ao
// jsPDF evita falha silenciosa quando a logo é JPEG/WEBP.
export function detectarFormatoImagem(dataUrl: string | null | undefined): FormatoImagem {
  const m = /^data:image\/(png|jpe?g|webp)/i.exec(dataUrl || '');
  if (!m) return 'PNG';
  const t = m[1].toLowerCase();
  if (t === 'jpg' || t === 'jpeg') return 'JPEG';
  if (t === 'webp') return 'WEBP';
  return 'PNG';
}

// Dimensões preservando o aspecto real dentro de maxW x maxH (puro). Sem esticar.
export function calcularDimsLogo(nw: number, nh: number, maxW = LOGO_MAX_W, maxH = LOGO_MAX_H): { w: number; h: number } {
  const W = nw > 0 ? nw : maxW;
  const H = nh > 0 ? nh : maxH;
  const ratio = Math.min(maxW / W, maxH / H);
  return { w: W * ratio, h: H * ratio };
}

export type LogoDims = { w: number; h: number; ok: boolean };

// Decodifica a imagem para obter as dimensões reais. ok=false se falhar/inválida
// (nesse caso NÃO se deve desenhar — evita imagem quebrada no PDF).
export function carregarDimsLogo(dataUrl: string, maxW = LOGO_MAX_W, maxH = LOGO_MAX_H): Promise<LogoDims> {
  return new Promise((resolve) => {
    // Timeout: logo inválida/lenta NUNCA pode travar a geração do PDF
    // (Image sem onload/onerror deixava o botão "Processando…" para sempre).
    const timer = setTimeout(() => resolve({ w: maxW, h: maxH, ok: false }), 3000);
    const done = (dims: LogoDims) => { clearTimeout(timer); resolve(dims); };
    try {
      const img = new Image();
      img.onload = () => done({ ...calcularDimsLogo(img.naturalWidth, img.naturalHeight, maxW, maxH), ok: true });
      img.onerror = () => done({ w: maxW, h: maxH, ok: false });
      img.src = dataUrl;
    } catch {
      done({ w: maxW, h: maxH, ok: false });
    }
  });
}

export type EmpresaCabecalho =
  | { temEmpresa: true; nome: string; linhaEndereco: string; linhaContato: string }
  | { temEmpresa: false };

// Resolve nome/endereço/contato da empresa a partir do JSON cacheado (puro).
export function resolverEmpresaCabecalho(savedCompanyJson: string | null): EmpresaCabecalho {
  let c: any = null;
  try { c = savedCompanyJson ? JSON.parse(savedCompanyJson) : null; } catch { c = null; }
  if (c && c.nome) {
    return {
      temEmpresa: true,
      nome: String(c.nome).toUpperCase(),
      linhaEndereco: `${c.endereco || ''}, ${c.cidade || ''}-${c.estado || ''}`,
      linhaContato: `CNPJ: ${c.cnpj || ''} | Tel: ${exibirTelefone(c.telefone, '')}`,
    };
  }
  return { temEmpresa: false };
}

function pad2(n: number): string { return String(n).padStart(2, '0'); }

// 'dd/MM/yyyy HH:mm' (puro) para o carimbo "Gerado em".
export function formatarGeradoEm(d: Date): string {
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// Logo efetiva do relatório (PURO): usuário de empresa usa SÓ a logomarca da
// empresa; a logo global é exclusiva do super-admin gerando. String
// vazia/whitespace conta como "sem logo" (fallback textual, sem herdar global).
export function resolverLogoRelatorio(
  empresaLogo: string | null,
  globalLogo: string | null,
  isSuperAdmin = false,
): string | null {
  if (isSuperAdmin) {
    const glob = typeof globalLogo === 'string' ? globalLogo.trim() : '';
    return glob || null;
  }
  const emp = typeof empresaLogo === 'string' ? empresaLogo.trim() : '';
  return emp || null;
}

export type IdentidadeRelatorio =
  | { tipo: 'empresa'; logo: string | null; nome: string; linhaEndereco: string; linhaContato: string }
  | { tipo: 'plataforma'; logo: string | null };

// Identidade completa do cabeçalho (PURO): decide empresa × plataforma a
// partir de quem gera. Empresa sem dados cacheados usa o nome informado pelo
// chamador (empresa_nome da sessão); sem nenhum nome, título textual genérico
// da empresa — nunca "MATOPIBA LOG" para usuário de empresa.
export function resolverIdentidadeRelatorio(input: {
  isSuperAdmin: boolean;
  empresaLogo: string | null;
  globalLogo: string | null;
  empresa: EmpresaCabecalho;
  empresaNome?: string | null;
}): IdentidadeRelatorio {
  if (input.isSuperAdmin) {
    return { tipo: 'plataforma', logo: resolverLogoRelatorio(null, input.globalLogo, true) };
  }
  const logo = resolverLogoRelatorio(input.empresaLogo, null, false);
  if (input.empresa.temEmpresa) {
    return { tipo: 'empresa', logo, nome: input.empresa.nome, linhaEndereco: input.empresa.linhaEndereco, linhaContato: input.empresa.linhaContato };
  }
  const nome = (input.empresaNome || '').trim();
  return {
    tipo: 'empresa',
    logo,
    nome: nome ? nome.toUpperCase() : 'EMPRESA',
    linhaEndereco: '',
    linhaContato: '',
  };
}

// Quem gera (PURO): nome informado > e-mail do JWT > rótulo por tipo.
// Nunca inventa nome de pessoa.
export function resolverGeradoPor(input: {
  geradoPor?: string | null;
  emailJwt?: string | null;
  isSuperAdmin: boolean;
}): string {
  const nome = (input.geradoPor || '').trim();
  if (nome) return nome;
  const email = (input.emailJwt || '').trim();
  if (email) return email;
  return input.isSuperAdmin ? 'Super-admin da plataforma' : 'Usuário da empresa';
}

// Claims mínimas do JWT da sessão (sem logar token): is_super_admin + e-mail.
// Retorna null se não decodificar — nesse caso trata como usuário de empresa
// (fail-safe: nunca empresta identidade da plataforma por dúvida).
export function lerClaimsSessao(token: string | null): { isSuperAdmin: boolean; email: string | null } | null {
  try {
    if (!token) return null;
    const parte = token.split('.')[1];
    if (!parte) return null;
    let b64 = parte.replace(/-/g, '+').replace(/_/g, '/');
    const resto = b64.length % 4;
    if (resto) b64 += '='.repeat(4 - resto);
    const payload = JSON.parse(atob(b64));
    return {
      isSuperAdmin: payload?.is_super_admin === true,
      email: typeof payload?.email === 'string' ? payload.email : null,
    };
  } catch {
    return null;
  }
}

/**
 * Desenha o cabeçalho de branding padrão no topo do PDF, com a identidade de
 * QUEM GERA:
 *   - empresa: logo/dados da própria empresa (sem logo → texto da empresa);
 *   - super-admin: logo global + "MATOPIBA LOG - GESTÃO DE FROTAS";
 *   - carimbos "Gerado em …" e "Gerado por …" (topo direito, discretos);
 *   - identificação discreta "Matopiba Log" só no PDF de empresa.
 * Best-effort: NUNCA lança — um problema no cabeçalho jamais quebra o relatório.
 * NÃO desenha o título do relatório (cada tela mantém o seu logo abaixo).
 */
export async function desenharBrandingRelatorio(
  doc: jsPDF,
  opts: { geradoEm?: Date; geradoPor?: string | null; isSuperAdmin?: boolean; empresaNome?: string | null } = {},
): Promise<void> {
  try {
    const claims = lerClaimsSessao(localStorage.getItem('auth_token'));
    const isSuperAdmin = opts.isSuperAdmin ?? claims?.isSuperAdmin ?? false;
    const identidade = resolverIdentidadeRelatorio({
      isSuperAdmin,
      empresaLogo: localStorage.getItem('matopibalog_empresa_logo'),
      globalLogo: localStorage.getItem('matopibalog_logo'),
      empresa: resolverEmpresaCabecalho(localStorage.getItem('matopibalog_company')),
      empresaNome: opts.empresaNome,
    });
    const geradoPor = resolverGeradoPor({ geradoPor: opts.geradoPor, emailJwt: claims?.email, isSuperAdmin });

    // Logo (só desenha se decodificar de verdade → sem imagem quebrada).
    if (identidade.logo) {
      const dims = await carregarDimsLogo(identidade.logo, LOGO_MAX_W, LOGO_MAX_H);
      if (dims.ok) {
        try {
          doc.addImage(identidade.logo, detectarFormatoImagem(identidade.logo), 12, 8 + (LOGO_MAX_H - dims.h) / 2, dims.w, dims.h);
        } catch { /* addImage falhou → segue sem logo */ }
      }
    }

    // Identidade (empresa do gerador OU plataforma, só super-admin).
    doc.setFontSize(16).setFont('helvetica', 'bold').setTextColor(0, 0, 0);
    if (identidade.tipo === 'empresa') {
      doc.text(identidade.nome, 48, 14);
      doc.setFontSize(8).setFont('helvetica', 'normal');
      if (identidade.linhaEndereco.replace(/[,-]/g, '').trim()) doc.text(identidade.linhaEndereco, 48, 22);
      if (identidade.linhaContato.replace(/CNPJ:|\| Tel:/g, '').trim()) doc.text(identidade.linhaContato, 48, 28);
    } else {
      doc.text('MATOPIBA LOG - GESTÃO DE FROTAS', 48, 20);
    }

    // Carimbos de geração (discretos, topo direito): quando + quem.
    doc.setFontSize(8).setFont('helvetica', 'normal').setTextColor(107, 114, 128);
    doc.text(`Gerado em ${formatarGeradoEm(opts.geradoEm || new Date())}`, 196, 12, { align: 'right' });
    doc.text(`Gerado por ${geradoPor}`, 196, 17, { align: 'right' });

    // Identificação discreta do sistema no PDF da empresa (no da plataforma o
    // título já é Matopiba Log — não repetir).
    if (identidade.tipo === 'empresa') {
      doc.setFontSize(7);
      doc.text('Matopiba Log', 196, 22, { align: 'right' });
    }

    doc.setTextColor(0, 0, 0);
  } catch {
    // Cabeçalho é best-effort: qualquer falha aqui não pode impedir a geração.
  }
}
