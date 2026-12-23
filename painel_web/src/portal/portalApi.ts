import axios from 'axios';

// Cliente HTTP do Portal do Embarcador — instância SEPARADA de `src/api.ts`.
//
// Isso não é organização de código, é segurança. O `api.ts` interno injeta
// `Authorization: Bearer <auth_token>` em TODA requisição a partir do
// localStorage do painel. Se o portal reusasse aquela instância, um operador da
// transportadora logado no mesmo navegador mandaria a credencial INTERNA para as
// rotas externas — e um embarcador logado mandaria a credencial de portal para
// rotas internas. O backend recusa os dois casos (403), mas o cliente nunca deve
// chegar a tentar: contextos distintos, clientes distintos, chaves distintas.
//
// `withCredentials` fica desligado de propósito: a sessão do portal é
// exclusivamente por Bearer token, e mandar cookies do domínio interno para cá
// só criaria ambiguidade sobre qual credencial está valendo.

export const PORTAL_TOKEN_KEY = 'matopibalog_portal_token';

const portalApi = axios.create({
  baseURL: import.meta.env.VITE_API_URL || 'https://api.matopibalog.com.br',
  withCredentials: false,
  timeout: 30000,
});

portalApi.interceptors.request.use((config) => {
  try {
    const token = localStorage.getItem(PORTAL_TOKEN_KEY);
    if (token) {
      config.headers = config.headers || {};
      (config.headers as Record<string, string>).Authorization = `Bearer ${token}`;
      (config as { portalToken?: string }).portalToken = token;
    }
  } catch {
    // localStorage indisponível (modo privado/bloqueado): segue sem credencial e
    // o backend responde 401, que a UI trata como "faça login".
  }
  return config;
});

export function guardarTokenPortal(token: string) {
  try { localStorage.setItem(PORTAL_TOKEN_KEY, token); } catch { /* ignora */ }
}

export function limparTokenPortal() {
  try { localStorage.removeItem(PORTAL_TOKEN_KEY); } catch { /* ignora */ }
}

export function lerTokenPortal(): string | null {
  try { return localStorage.getItem(PORTAL_TOKEN_KEY); } catch { return null; }
}

// Sessão expirada/revogada em QUALQUER chamada: limpa o token e avisa o
// contexto, que volta para o login — igual ao painel (auth:unauthorized).
// Login/convite ficam de fora: 401 ali é credencial, não sessão morta.
export const EVENTO_SESSAO_EXPIRADA = 'portal:unauthorized';
portalApi.interceptors.response.use(
  (resposta) => resposta,
  (erro) => {
    const status = erro?.response?.status;
    const url = String(erro?.config?.url || '');
    // trocar-senha: senha atual incorreta é erro de formulário, nunca logout.
    const rotaPublica = url.includes('/portal/embarcador/login') || url.includes('/portal/embarcador/convite') || url.includes('/portal/embarcador/trocar-senha');
    const tokenOrigem = (erro?.config as { portalToken?: string } | undefined)?.portalToken;
    // 401 atrasado de sessão antiga não derruba login novo.
    if (status === 401 && !rotaPublica && tokenOrigem && lerTokenPortal() === tokenOrigem) {
      limparTokenPortal();
      try { window.dispatchEvent(new CustomEvent(EVENTO_SESSAO_EXPIRADA, { detail: { token: tokenOrigem } })); } catch { /* ignora */ }
    }
    return Promise.reject(erro);
  },
);

// Expiração do JWT (ms) para a renovação deslizante; null se ilegível.
export function expiracaoTokenPortal(): number | null {
  const token = lerTokenPortal();
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch { return null; }
}

// Mensagem de erro sempre acionável e em português. O backend já devolve texto
// pronto para o usuário externo; aqui só garantimos que nunca cai um "[object
// Object]" ou uma exceção crua na tela (§70/§83).
export function mensagemDeErro(erro: unknown, padrao = 'Não foi possível concluir a operação. Tente novamente.'): string {
  const resposta = (erro as { response?: { data?: { message?: string } } })?.response;
  const doServidor = resposta?.data?.message;
  if (typeof doServidor === 'string' && doServidor.trim()) return doServidor;
  const rede = (erro as { code?: string })?.code;
  if (rede === 'ECONNABORTED') return 'A conexão demorou demais. Verifique sua internet e tente novamente.';
  if (!resposta) return 'Não foi possível falar com o servidor. Verifique sua internet e tente novamente.';
  return padrao;
}

// P1-3: classifica a falha de sessão do portal. Definitiva (401 expirado/
// revogado, 403 acesso revogado/sem contexto) encerra; transitória (rede/
// timeout sem resposta, 408, 429, 5xx) preserva a sessão enquanto a validade
// não puder ser confirmada — soluço de deploy/rede não desloga ninguém.
export function classificarFalhaSessaoPortal(erro: unknown): 'definitiva' | 'transitoria' {
  const status = (erro as { response?: { status?: number } })?.response?.status;
  if (status === 401 || status === 403) return 'definitiva';
  return 'transitoria';
}

export function codigoDoErro(erro: unknown): string | null {
  const codigo = (erro as { response?: { data?: { code?: string } } })?.response?.data?.code;
  return typeof codigo === 'string' ? codigo : null;
}

export default portalApi;
