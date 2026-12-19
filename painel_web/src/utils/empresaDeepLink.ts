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

// Empresa da Mesa persistida (Frente F, pós-aceite 2026-12-19): recarregar
// a Mesa sem ?empresa= voltava para "Minha empresa (plataforma)" e as
// chamadas recentes da empresa assumida sumiam. A seleção do super-admin
// persiste em localStorage; cliente nunca lê nem grava (empresa dele é a
// do token). Deep-link ?empresa= vence a persistida e também grava.
export const CHAVE_EMPRESA_MESA_SUPER_ADMIN = 'matopibalog_mesa_empresa_super_admin';

export type StorageEmpresaMesa = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const storagePadrao = (): StorageEmpresaMesa | null => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage bloqueado não quebra a Mesa
  }
};

export function lerEmpresaMesaPersistida(
  isSuperAdmin: boolean,
  storage: StorageEmpresaMesa | null = storagePadrao(),
): string | null {
  if (!isSuperAdmin || !storage) return null;
  try {
    const valor = storage.getItem(CHAVE_EMPRESA_MESA_SUPER_ADMIN);
    if (!valor) return null;
    if (!UUID_RE.test(valor.trim())) {
      storage.removeItem(CHAVE_EMPRESA_MESA_SUPER_ADMIN);
      return null;
    }
    return valor.trim();
  } catch {
    return null;
  }
}

// Trocar no seletor grava; voltar a "Minha empresa" (''/inválido) limpa.
export function persistirEmpresaMesa(
  empresaId: string,
  isSuperAdmin: boolean,
  storage: StorageEmpresaMesa | null = storagePadrao(),
): void {
  if (!isSuperAdmin || !storage) return;
  try {
    if (empresaId && UUID_RE.test(empresaId.trim())) {
      storage.setItem(CHAVE_EMPRESA_MESA_SUPER_ADMIN, empresaId.trim());
    } else {
      storage.removeItem(CHAVE_EMPRESA_MESA_SUPER_ADMIN);
    }
  } catch { /* persistência é conveniência, nunca trava a Mesa */ }
}

// Inicialização da Mesa: ?empresa= (modo trabalho) vence e grava; sem
// parâmetro, restaura a persistida; cliente sempre '' ("minha empresa").
export function empresaMesaInicial(
  search: string,
  isSuperAdmin: boolean,
  storage: StorageEmpresaMesa | null = storagePadrao(),
): string {
  if (!isSuperAdmin) return '';
  const doDeepLink = empresaDoDeepLink(search, true);
  if (doDeepLink) {
    persistirEmpresaMesa(doDeepLink, true, storage);
    return doDeepLink;
  }
  return lerEmpresaMesaPersistida(true, storage) || '';
}

// Id selecionado que não existe mais na lista carregada (arquivada/
// removida) não pode prender a Mesa numa seleção invisível.
export function empresaMesaExisteNaLista(
  empresaId: string,
  empresas: Array<{ id: string }>,
): boolean {
  return !empresaId || empresas.some((empresa) => empresa.id === empresaId);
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
