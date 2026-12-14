// Deep-link de empresa (Lotes 3+4, 2026-12-14).
// A subpágina da empresa abre Histórico de Fretes, Acerto de Motoristas,
// Relatórios, Auditoria de Operadores e Torre já filtrados por
// `?empresa=<id>`, com o seletor TRAVADO: quem veio
// da subpágina não troca de conta sem perceber (era o risco de conferir o
// acerto da empresa errada). O parâmetro só vale para super-admin — para o
// cliente a empresa é sempre a do token, e `?empresa=` de outra conta é
// ignorado por completo (nunca vira filtro nem vaza existência).
// `?modo=trabalho` idem: só o super-admin assume trabalho; para o cliente
// o parâmetro não esconde sidebar nem muda permissão alguma.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function empresaDoDeepLink(search: string, isSuperAdmin: boolean): string | null {
  if (!isSuperAdmin) return null;
  const valor = new URLSearchParams(search).get('empresa');
  if (!valor || !UUID_RE.test(valor.trim())) return null;
  return valor.trim();
}

export function modoTrabalhoAtivo(search: string, isSuperAdmin: boolean): boolean {
  if (!isSuperAdmin) return false;
  return new URLSearchParams(search).get('modo') === 'trabalho';
}

// Preserva empresa/modo ao navegar dentro do modo de trabalho: os links
// internos da subpágina carregam os dois parâmetros para a aba nova não
// perder o contexto nem o "voltar".
export function comContextoEmpresa(caminho: string, empresaId: string, modoTrabalho = false): string {
  const sep = caminho.includes('?') ? '&' : '?';
  const base = `${caminho}${sep}empresa=${encodeURIComponent(empresaId)}`;
  return modoTrabalho ? `${base}&modo=trabalho` : base;
}

// Páginas de trabalho (requisito 2026-12-14): tickets abre sem sidebar em
// outra aba para analista/super-admin/cliente (permissões conferidas na
// rota/API, modo não libera nada); operacional da empresa continua só
// super-admin. Deep-link com ?modo=trabalho abre direto no alvo.
export function modoTrabalhoPagina(search: string, pathname: string, isSuperAdmin: boolean): boolean {
  if (new URLSearchParams(search).get('modo') !== 'trabalho') return false;
  if (pathname.startsWith('/tickets')) return true;
  return isSuperAdmin;
}
