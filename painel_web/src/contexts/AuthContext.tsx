import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import api, { decodificarPayloadJwt, renovarAccessToken } from '../api';
import { decidirSessao, EVENTOS_ATIVIDADE } from '../utils/sessionActivity';
import { definirMotivoSessao, type MotivoSessao } from '../utils/sessionReason';
import { OPERATIONAL_GROUP_CONTEXT_KEY, OPERATIONAL_UNIT_CONTEXT_KEY } from '../utils/operationalContextStorage';

export interface User {
  uid: string;
  email: string;
  nome: string;
  role: string;
  status: string;
  fotoUrl?: string;
  is_super_admin?: boolean;
  empresa_id?: string;
  empresa_tipo?: string;
  empresa_nome?: string;
  permissoes?: Record<string, boolean>;
  // P2 — permissões efetivas V9 (templates+overrides). Fonte de verdade para
  // menu/gates da UI; o backend continua a autoridade real.
  effective_permissions?: Record<string, boolean>;
  permission_template?: string | null;
  driver_financial_visibility?: string | null;
  senha_temporaria?: boolean;
  termos_pendentes?: boolean;
  termos_pendentes_count?: number;
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  // true só na restauração inicial da sessão. Hidratação pós-login/revalidação
  // NÃO pode desmontar a tela atual (flash branco + card remontando).
  inicializando: boolean;
  sessionValidationUnavailable: boolean;
  revalidarSessao: () => Promise<void>;
  login: (user?: User) => Promise<User | null>;
  logout: (motivo?: MotivoSessao) => void;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  inicializando: true,
  sessionValidationUnavailable: false,
  revalidarSessao: async () => {},
  login: async () => null,
  logout: () => {},
});

export const useAuth = () => useContext(AuthContext);

// Mapeia a resposta de /auth/me para o nosso User. Centralizado para que tanto a
// restauração de sessão (montagem) quanto o enriquecimento pós-login usem o mesmo
// formato — incluindo os campos do gate (senha_temporaria / termos_pendentes).
const mapMeToUser = (data: any): User => ({
  uid: data.id,
  email: data.email,
  nome: data.nome,
  role: data.tipo,
  status: data.status,
  fotoUrl: data.foto_url,
  is_super_admin: data.is_super_admin ?? false,
  empresa_id: data.empresa_id,
  empresa_tipo: data.empresas?.tipo ?? undefined,
  empresa_nome: data.empresas?.nome ?? undefined,
  permissoes: data.permissoes ?? undefined,
  effective_permissions: data.effective_permissions ?? undefined,
  permission_template: data.permission_template ?? null,
  driver_financial_visibility: data.driver_financial_visibility ?? null,
  senha_temporaria: data.senha_temporaria ?? false,
  termos_pendentes: data.termos_pendentes ?? false,
  termos_pendentes_count: data.termos_pendentes_count ?? 0,
});

// Falha transitória de /auth/me (soluço de rede/servidor): vale repetir uma
// vez antes de barrar um login cuja sessão já foi emitida. 401/403 definitivo
// NÃO repete. Incidente 2026-12-14: login aceito + /auth/me 503/rede =
// "validação de sessão indisponível" mesmo com a API no ar.
function isTransientFailure(err: any): boolean {
  if (isRecoverableFailure(err)) return true;
  const status = err?.response?.status;
  if (status === undefined) return true; // sem resposta: rede/timeout
  return status === 408 || status === 429 || status >= 500;
}

const ESPERAS_REVALIDACAO_MS = [400, 900, 1800];
const MAX_AUTO_REVALIDACOES = 24;
const ESPERA_AUTO_REVALIDACAO_MS = 5000;
// A validação inicial não pode herdar o timeout global de 30 s por tentativa:
// com retries (e refresh no interceptor), o skeleton da rota protegida podia
// ficar minutos sem saída e só o F5 recuperava. 10 s por /auth/me mantém
// folga para backend frio e devolve o controle à recuperação automática/manual.
export const TIMEOUT_VALIDACAO_SESSAO_MS = 10000;
export const LIMITE_AVISO_VALIDACAO_LENTA_MS = 8000;

function registrarDiagnosticoValidacao(detalhes: Record<string, unknown>) {
  try {
    sessionStorage.setItem('matopibalog:validacao-sessao', JSON.stringify({
      registrado_em: new Date().toISOString(),
      ...detalhes,
    }));
  } catch { /* diagnóstico nunca pode quebrar a sessão */ }
  if (detalhes.resultado !== 'sucesso') {
    console.warn('[Matopiba] Validação de sessão lenta ou indisponível.', detalhes);
  }
}

function isRecoverableFailure(err: any): boolean {
  if (err?._sec1RefreshRecoverable === true) return true;
  if (err?.config?._sec1RefreshRecoverable === true) return true;
  if (err?.response?.config?._sec1RefreshRecoverable === true) return true;
  return false;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [inicializando, setInicializando] = useState(true);
  const [sessionValidationUnavailable, setSessionValidationUnavailable] = useState(false);
  const [avisoExpiracao, setAvisoExpiracao] = useState(false);
  const loadingRef = useRef(true);
  // Guarda contra reentrância: processa o encerramento por 'auth:unauthorized'
  // uma única vez. Rearmado a cada login para novos ciclos de sessão.
  const encerrandoRef = useRef(false);
  const autoRevalidacoesRef = useRef(0);
  const validacaoAbortRef = useRef<AbortController | null>(null);
  const validacaoSeqRef = useRef(0);
  const [autoRevalidacaoTick, setAutoRevalidacaoTick] = useState(0);

  // R1A: Invariante PROTECTED_UI_REQUIRES_SUCCESSFUL_AUTHORITATIVE_/auth/me
  // Valida e hidrata a sessão autoritativa com o backend.
  const revalidarSessaoInterna = async (tentativas = ESPERAS_REVALIDACAO_MS.length + 1) => {
    const token = localStorage.getItem('auth_token');
    if (!token) {
      loadingRef.current = false;
      setLoading(false);
      setInicializando(false);
      setUser(null);
      setSessionValidationUnavailable(false);
      return;
    }

    // Na tela de validação indisponível, a nova tentativa não volta ao
    // skeleton: ela fica visível e se recupera sozinha quando a API volta.
    if (!sessionValidationUnavailable) setLoading(true);
    loadingRef.current = true;
    // Guarda de geração (fecha o PR #631): a rota pública pinta durante a
    // restauração; se um login rápido trocar o token enquanto esta
    // revalidação está em voo, a resposta antiga (sucesso ou erro) NÃO vale
    // mais — não apaga o token novo nem derruba o usuário recém-logado.
    let tokenDaRevalidacao = token;
    const seq = ++validacaoSeqRef.current;
    const controller = new AbortController();
    validacaoAbortRef.current = controller;
    const inicio = Date.now();
    let tentativasFeitas = 0;
    const respostaObsoleta = () => {
      const atual = localStorage.getItem('auth_token');
      return seq !== validacaoSeqRef.current || (!!atual && atual !== tokenDaRevalidacao);
    };
    try {
      // Retomada após idle: o access costuma já ter expirado. Renovar antes
      // evita a cadeia /auth/me 401 -> refresh -> retry dentro do skeleton e
      // reduz colisão com outra aba. Se o refresh falhar, /auth/me abaixo
      // continua sendo a autoridade fail-closed.
      const payloadInicial = decodificarPayloadJwt(tokenDaRevalidacao);
      const expiraEmInicial = payloadInicial && typeof payloadInicial.exp === 'number'
        ? payloadInicial.exp * 1000
        : null;
      if (expiraEmInicial !== null && expiraEmInicial <= Date.now() + 30000) {
        const refresh = await renovarAccessToken();
        if (seq !== validacaoSeqRef.current) return;
        const tokenAtual = localStorage.getItem('auth_token');
        if ((refresh.kind === 'success' || refresh.kind === 'collision') && tokenAtual) {
          tokenDaRevalidacao = tokenAtual;
        }
      }
      // Restauração/revalidação tem o mesmo retry transitório da hidratação
      // pós-login. Deploy novo recarrega a aba (versionCheck) justamente
      // enquanto o backend pode estar reiniciando: um único 502/503/rede
      // não pode fechar o sistema com "não foi possível validar".
      // Falha definitiva não repete; UI protegida só abre após /auth/me OK.
      let res: any;
      for (let tentativa = 0; ; tentativa++) {
        try {
          tentativasFeitas += 1;
          res = await api.get('/auth/me', {
            timeout: TIMEOUT_VALIDACAO_SESSAO_MS,
            signal: controller.signal,
          });
          break;
        } catch (err: any) {
          if (respostaObsoleta()) return;
          // Timeout já consumiu o orçamento da tentativa: repetir na hora só
          // prolonga o skeleton. Cai para validação indisponível, cujo retry
          // automático de 5 s continua tentando sem exigir F5.
          if (err?.code === 'ECONNABORTED') throw err;
          if (tentativa >= tentativas - 1 || !isTransientFailure(err)) throw err;
          await new Promise((r) => setTimeout(
            r,
            ESPERAS_REVALIDACAO_MS[Math.min(tentativa, ESPERAS_REVALIDACAO_MS.length - 1)],
          ));
          if (respostaObsoleta()) return;
        }
      }
      if (respostaObsoleta()) return;
      const duracaoMs = Date.now() - inicio;
      registrarDiagnosticoValidacao({
        resultado: duracaoMs >= LIMITE_AVISO_VALIDACAO_LENTA_MS ? 'sucesso_apos_demora' : 'sucesso',
        duracao_ms: duracaoMs,
        tentativas: tentativasFeitas,
      });
      setUser(mapMeToUser(res.data));
      setSessionValidationUnavailable(false);
      autoRevalidacoesRef.current = 0;
    } catch (err: any) {
      if (respostaObsoleta()) return;
      const status = err?.response?.status;
      registrarDiagnosticoValidacao({
        resultado: 'falha',
        duracao_ms: Date.now() - inicio,
        tentativas: tentativasFeitas,
        status: status ?? null,
        codigo: err?.code ?? null,
      });
      const recoverableRefresh = isRecoverableFailure(err);
      const authFalhouDefinitivo = !recoverableRefresh && (
        status === 401 ||
        (status === 403 && err?.response?.data?.error === 'Token inválido ou expirado.')
      );
      if (authFalhouDefinitivo) {
        // Token definitivamente inválido/expirado no servidor → limpa e desloga.
        localStorage.removeItem('auth_token');
        setUser(null);
        setSessionValidationUnavailable(false);
      } else {
        // Falha transitória (429, 5xx, offline/rede, ou refresh recuperável _sec1RefreshRecoverable=true):
        // NÃO apaga o token válido do localStorage, mas NUNCA constrói usuário
        // local nem autoriza UI protegida. Seta estado explícito recuperável.
        setUser(null);
        setSessionValidationUnavailable(true);
      }
    } finally {
      // Se o token foi trocado por um login em andamento, quem encerra o
      // loading é o login(); aqui só liberamos a inicialização.
      if (validacaoAbortRef.current === controller) validacaoAbortRef.current = null;
      if (!respostaObsoleta()) {
        loadingRef.current = false;
        setLoading(false);
        setInicializando(false);
      }
    }
  };

  const revalidarSessao = async () => {
    autoRevalidacoesRef.current = 0;
    // Recuperação sem F5: se uma validação ficou presa, cancela a tentativa
    // atual e começa outra. A guarda de sequência impede a resposta antiga
    // de apagar o estado da nova.
    validacaoAbortRef.current?.abort();
    await revalidarSessaoInterna();
  };

  // Verifica o cookie na montagem para restaurar a sessão
  useEffect(() => {
    void revalidarSessaoInterna();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Se a indisponibilidade durar mais que o retry inicial (deploy/restart
  // do backend), tenta de novo sozinho por até ~2 min, uma leitura por vez.
  // Continua fail-closed: nenhum conteúdo protegido aparece sem /auth/me OK,
  // e o token só é apagado em falha definitiva.
  useEffect(() => {
    if (!sessionValidationUnavailable) {
      autoRevalidacoesRef.current = 0;
      return;
    }
    if (autoRevalidacoesRef.current >= MAX_AUTO_REVALIDACOES) return;
    const timer = window.setTimeout(async () => {
      autoRevalidacoesRef.current += 1;
      await revalidarSessaoInterna(1);
      setAutoRevalidacaoTick((t) => t + 1);
    }, ESPERA_AUTO_REVALIDACAO_MS);
    return () => window.clearTimeout(timer);
    // revalidarSessaoInterna é recriada a cada render; o ciclo é controlado
    // por sessionValidationUnavailable + tick, sem disparar em loop de render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionValidationUnavailable, autoRevalidacaoTick]);

  // Reage a expiração de sessão detectada pelo interceptor do axios.
  useEffect(() => {
    const handleUnauthorized = () => {
      if (loadingRef.current) return;
      if (encerrandoRef.current) return;
      encerrandoRef.current = true;
      try { localStorage.removeItem('auth_token'); } catch (e) { /* ignore */ }
      setAvisoExpiracao(false);
      setUser(null);
      setSessionValidationUnavailable(false);
    };
    window.addEventListener('auth:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('auth:unauthorized', handleUnauthorized);
  }, []);

  // Atividade real do operador (mouse/teclado/rolagem/toque/foco) mantém a
  // sessão: preencher formulário longo sem clicar em botão renova o access
  // silenciosamente antes de expirar. Sem atividade, avisa antes do logout.
  // O idle absoluto de segurança continua no backend (sem atividade, expira).
  useEffect(() => {
    // Aviso é da sessão atual: sem usuário (logout/expiração) ele morre aqui,
    // para não reaparecer logo após o próximo login (regressão 2026-12-15).
    if (!user) { setAvisoExpiracao(false); return; }
    let ultimaAtividade = Date.now();
    let ultimoRegistro = 0;
    const registrar = () => {
      const agora = Date.now();
      if (agora - ultimoRegistro < 1000) return; // throttle 1s
      ultimoRegistro = agora;
      ultimaAtividade = agora;
      setAvisoExpiracao(false);
    };
    EVENTOS_ATIVIDADE.forEach((e) => window.addEventListener(e, registrar, { passive: true }));
    const aoVoltar = () => {
      if (document.visibilityState !== 'visible') return;
      registrar();
      // Timers ficam estrangulados em aba oculta. Ao retomar após idle, não
      // espera o próximo ciclo de 15 s: se o access venceu/está vencendo,
      // renova já para a primeira chamada da tela não cair no refresh preso.
      const token = localStorage.getItem('auth_token');
      const payload = token ? decodificarPayloadJwt(token) : null;
      const expiraEm = payload && typeof payload.exp === 'number' ? payload.exp * 1000 : null;
      if (expiraEm !== null && expiraEm <= Date.now() + 60000) {
        void renovarAccessToken().then((r) => {
          if (r.kind === 'success' || r.kind === 'collision') setAvisoExpiracao(false);
        });
      }
    };
    document.addEventListener('visibilitychange', aoVoltar);
    const timer = window.setInterval(async () => {
      const token = localStorage.getItem('auth_token');
      const payload = token ? decodificarPayloadJwt(token) : null;
      const expiraEm = payload && typeof payload.exp === 'number' ? payload.exp * 1000 : null;
      const decisao = decidirSessao({ agora: Date.now(), expiraEm, ultimaAtividade });
      if (decisao === 'renovar') {
        const r = await renovarAccessToken();
        if (r.kind === 'success' || r.kind === 'collision') setAvisoExpiracao(false);
      } else if (decisao === 'avisar') {
        setAvisoExpiracao(true);
      } else {
        // 'aguardar'/'expirada': fora da janela de aviso, nada de aviso velho.
        setAvisoExpiracao(false);
      }
    }, 15000);
    return () => {
      EVENTOS_ATIVIDADE.forEach((e) => window.removeEventListener(e, registrar));
      document.removeEventListener('visibilitychange', aoVoltar);
      window.clearInterval(timer);
    };
  }, [user]);

  // R1A: Post-login hydration.
  // Uma resposta de /auth/login sozinha NÃO torna rotas protegidas autorizadas se os
  // campos autoritativos não tiverem sido hidratados com sucesso por /auth/me.
  const login = async (_userParam?: User): Promise<User | null> => {
    encerrandoRef.current = false;
    setAvisoExpiracao(false);
    // Sem setLoading(true): a tela de login permanece montada com o spinner do
    // botão até navegar. loadingRef só protege o handler de unauthorized.
    loadingRef.current = true;
    try {
      // Hidratação pós-login com até 2 repetições em falha transitória:
      // a sessão já foi emitida; um soluço isolado de /auth/me não pode
      // barrar a entrada. Falha definitiva não repete (fail-closed R1A).
      let res: any;
      for (let tentativa = 0; ; tentativa++) {
        try {
          res = await api.get('/auth/me', { timeout: TIMEOUT_VALIDACAO_SESSAO_MS });
          break;
        } catch (err: any) {
          if (tentativa >= 2 || !isTransientFailure(err)) throw err;
          await new Promise((r) => setTimeout(r, tentativa === 0 ? 600 : 1500));
        }
      }
      const hydrated = mapMeToUser(res.data);
      setUser(hydrated);
      setSessionValidationUnavailable(false);
      return hydrated;
    } catch (err: any) {
      const status = err?.response?.status;
      const recoverableRefresh = isRecoverableFailure(err);
      const authFalhouDefinitivo = !recoverableRefresh && (
        status === 401 ||
        (status === 403 && err?.response?.data?.error === 'Token inválido ou expirado.')
      );
      if (authFalhouDefinitivo) {
        localStorage.removeItem('auth_token');
        setUser(null);
        setSessionValidationUnavailable(false);
        throw err;
      } else {
        // Falha transitória pós-login (ou refresh recuperável):
        // NÃO entra na aplicação nem constrói autoridade parcial.
        // Preserva a credencial recém-emitida no localStorage e sinaliza validação indisponível.
        setUser(null);
        setSessionValidationUnavailable(true);
        return null;
      }
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  };

  // motivo: por que a sessão terminou.
  const logout = async (motivo: MotivoSessao = 'manual') => {
    setAvisoExpiracao(false);
    definirMotivoSessao(motivo);
    try {
      await api.post('/auth/logout');
    } catch {}
    try { localStorage.removeItem('auth_token'); } catch(e) {}
    // matopibalog_logo* é a logo GLOBAL do sistema (config id=1), não do
    // tenant: manter no logout evita a sidebar abrir sem logo e a logo
    // "pular" depois. A logo da EMPRESA (documental) continua sendo limpa.
    ['matopibalog_company', 'choferlog_company',
     'matopibalog_empresa_logo',
     OPERATIONAL_GROUP_CONTEXT_KEY,
     OPERATIONAL_UNIT_CONTEXT_KEY,
    ].forEach(k => localStorage.removeItem(k));
    setUser(null);
    setSessionValidationUnavailable(false);
  };

  return (
    <AuthContext.Provider value={{ user, loading, inicializando, sessionValidationUnavailable, revalidarSessao, login, logout }}>
      {avisoExpiracao && user && (
        <div role="alert" className="fixed bottom-4 left-1/2 z-[9999] -translate-x-1/2 rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white shadow-lg">
          Sua sessão expira em breve por inatividade. Mova o mouse ou pressione uma tecla para continuar trabalhando.
        </div>
      )}
      {children}
    </AuthContext.Provider>
  );
};
