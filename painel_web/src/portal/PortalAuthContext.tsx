import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import portalApi, { EVENTO_SESSAO_EXPIRADA, classificarFalhaSessaoPortal, expiracaoTokenPortal, guardarTokenPortal, limparTokenPortal, lerTokenPortal } from './portalApi';

// Contexto de sessão do Portal do Embarcador. Deliberadamente separado do
// `AuthContext` interno (§15/§26): nunca há fusão de privilégios, e este
// contexto não conhece `empresa_id` nem papéis internos. Ele sabe apenas quem é
// o usuário externo e com quais transportadoras ele tem relacionamento ativo.

export type Transportadora = { relationship_id: string; nome: string };
export type UsuarioPortal = { id: string; nome: string; email: string };

type PortalAuthValor = {
  carregando: boolean;
  autenticado: boolean;
  // P1-3: falha transitória ao validar a sessão. Token preservado, UI
  // protegida fechada (fail-closed) e recuperação automática/manual sem
  // exigir novo login. Só 401/403 definitivo encerra a sessão.
  sessaoIndisponivel: boolean;
  tentarNovamente: () => Promise<void>;
  usuario: UsuarioPortal | null;
  embarcador: { id: string; nome: string } | null;
  transportadoras: Transportadora[];
  // Transportadora ativa. Com uma só, é escolhida automaticamente (§16); com
  // mais de uma, a tela oferece o seletor.
  transportadoraAtiva: Transportadora | null;
  selecionarTransportadora: (relationshipId: string) => void;
  aplicarSessao: (token: string) => Promise<void>;
  sair: () => Promise<void>;
  renovarSePreciso: () => Promise<void>;
  trocarSenha: (senhaAtual: string, senhaNova: string) => Promise<void>;
};

const PortalAuthContext = createContext<PortalAuthValor | null>(null);
const REL_ATIVO_KEY = 'matopibalog_portal_relacionamento';

const ESPERAS_REVALIDACAO_MS = [400, 900];
const MAX_AUTO_REVALIDACOES = 24;
const ESPERA_AUTO_REVALIDACAO_MS = 5000;
const BACKOFF_RENOVACAO_MS = 30000;

export function PortalAuthProvider({ children }: { children: ReactNode }) {
  const [carregando, setCarregando] = useState(true);
  const [sessaoIndisponivel, setSessaoIndisponivel] = useState(false);
  const [usuario, setUsuario] = useState<UsuarioPortal | null>(null);
  const [embarcador, setEmbarcador] = useState<{ id: string; nome: string } | null>(null);
  const [transportadoras, setTransportadoras] = useState<Transportadora[]>([]);
  const [relAtivo, setRelAtivo] = useState<string | null>(null);
  const validacaoSeqRef = useRef(0);
  const autoRevalidacoesRef = useRef(0);
  const [autoRevalidacaoTick, setAutoRevalidacaoTick] = useState(0);
  const renovandoRef = useRef(false);
  const ultimaFalhaRenovacaoRef = useRef(0);

  const carregarContexto = useCallback(async (tentativas = ESPERAS_REVALIDACAO_MS.length + 1) => {
    const token = lerTokenPortal();
    if (!token) { setCarregando(false); setSessaoIndisponivel(false); return; }
    const seq = ++validacaoSeqRef.current;
    // Resposta de uma validação antiga (token trocado por login rápido) não
    // vale: não apaga o token novo nem derruba quem acabou de entrar.
    const obsoleta = () => seq !== validacaoSeqRef.current || lerTokenPortal() !== token;
    try {
    for (let tentativa = 0; ; tentativa++) {
      try {
        const { data } = await portalApi.get('/portal/embarcador/contexto');
        if (obsoleta()) return;
        setUsuario(data.usuario);
        setEmbarcador(data.embarcador);
        setTransportadoras(data.transportadoras || []);
        const salvo = (() => { try { return localStorage.getItem(REL_ATIVO_KEY); } catch { return null; } })();
        const valido = (data.transportadoras || []).some((t: Transportadora) => t.relationship_id === salvo);
        setRelAtivo(valido ? salvo : (data.transportadoras?.[0]?.relationship_id ?? null));
        setSessaoIndisponivel(false);
        autoRevalidacoesRef.current = 0;
        break;
      } catch (erro) {
        if (obsoleta()) return;
        if (classificarFalhaSessaoPortal(erro) === 'definitiva') {
          // Sessão expirada/revogada ou acesso revogado: limpar é o correto —
          // manter um token morto só produziria 401 silenciosos.
          limparTokenPortal();
          setUsuario(null);
          setEmbarcador(null);
          setTransportadoras([]);
          setSessaoIndisponivel(false);
          break;
        }
        // Transitória (rede/timeout/408/429/5xx): repete com espera curta e,
        // persistindo, preserva o token e sinaliza indisponível — nunca
        // desloga por soluço (P1-3). Sem usuário = UI protegida fechada.
        if (tentativa >= tentativas - 1) {
          setUsuario(null);
          setEmbarcador(null);
          setTransportadoras([]);
          setSessaoIndisponivel(true);
          break;
        }
        await new Promise((r) => setTimeout(r, ESPERAS_REVALIDACAO_MS[Math.min(tentativa, ESPERAS_REVALIDACAO_MS.length - 1)]));
        if (obsoleta()) return;
      }
    }
    } finally {
      // P1-3: a validação mais recente SEMPRE encerra o carregando — inclusive
      // quando o interceptor removeu o token (401) e obsoleta() fez return
      // antes do fim do loop. Validação antiga não mexe no estado da nova.
      if (seq === validacaoSeqRef.current) setCarregando(false);
    }
  }, []);

  useEffect(() => { void carregarContexto(); }, [carregarContexto]);

  // Indisponibilidade persistente (deploy/restart): tenta sozinho a cada 5 s
  // por até ~2 min, uma leitura por vez; depois resta o botão manual.
  useEffect(() => {
    if (!sessaoIndisponivel) { autoRevalidacoesRef.current = 0; return; }
    if (autoRevalidacoesRef.current >= MAX_AUTO_REVALIDACOES) return;
    const timer = window.setTimeout(async () => {
      autoRevalidacoesRef.current += 1;
      await carregarContexto(1);
      setAutoRevalidacaoTick((t) => t + 1);
    }, ESPERA_AUTO_REVALIDACAO_MS);
    return () => window.clearTimeout(timer);
  }, [sessaoIndisponivel, autoRevalidacaoTick, carregarContexto]);

  const tentarNovamente = useCallback(async () => {
    autoRevalidacoesRef.current = 0;
    await carregarContexto();
  }, [carregarContexto]);

  // 401 em qualquer chamada (expirou/revogou): token já limpo pelo
  // interceptor; aqui derrubamos o estado e a rota protegida volta ao login.
  useEffect(() => {
    const aoExpirar = (ev: Event) => {
      const tokenEvento = (ev as CustomEvent<{ token?: string }>).detail?.token;
      if (tokenEvento && lerTokenPortal() && lerTokenPortal() !== tokenEvento) return;
      setUsuario(null); setEmbarcador(null); setTransportadoras([]); setRelAtivo(null);
      setSessaoIndisponivel(false); setCarregando(false);
    };
    window.addEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
    return () => window.removeEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
  }, []);

  async function aplicarSessao(token: string) {
    guardarTokenPortal(token);
    setCarregando(true);
    await carregarContexto();
  }


  function selecionarTransportadora(relationshipId: string) {
    setRelAtivo(relationshipId);
    try { localStorage.setItem(REL_ATIVO_KEY, relationshipId); } catch { /* ignora */ }
  }

  // Logout no servidor (revoga a sessão) e só então limpa local. Se a rede
  // falhar, limpa mesmo assim — o token morre no teto de 8h e a inatividade
  // da tela já encerrou o uso aqui.
  async function sair() {
    const token = lerTokenPortal();
    try { await portalApi.post('/portal/embarcador/logout'); } catch { /* limpa local */ }
    // Login novo durante o logout pendente não pode ser derrubado por ele.
    if (lerTokenPortal() !== token) return;
    limparTokenPortal();
    try { localStorage.removeItem(REL_ATIVO_KEY); } catch { /* ignora */ }
    setUsuario(null);
    setEmbarcador(null);
    setTransportadoras([]);
    setRelAtivo(null);
    setSessaoIndisponivel(false);
  }

  // Renovação deslizante igual ao painel: atividade com token perto do fim
  // renova no servidor em vez de cair no login no meio do trabalho.
  async function renovarSePreciso() {
    const exp = expiracaoTokenPortal();
    if (!exp || exp - Date.now() > 60 * 60 * 1000) return;
    // P1-3: falha transitória preserva a sessão e entra em backoff — sem
    // isto, cada movimento do mouse repetia a renovação durante a queda.
    if (renovandoRef.current) return;
    if (Date.now() - ultimaFalhaRenovacaoRef.current < BACKOFF_RENOVACAO_MS) return;
    renovandoRef.current = true;
    const tokenOrigem = lerTokenPortal();
    try {
      const { data } = await portalApi.post('/portal/embarcador/sessao/renovar');
      if (data?.token && lerTokenPortal() === tokenOrigem) guardarTokenPortal(data.token);
      ultimaFalhaRenovacaoRef.current = 0;
    } catch (erro) {
      // 401 definitivo cai no interceptor e volta ao login; transitória só
      // agenda a próxima tentativa para depois do backoff.
      if (classificarFalhaSessaoPortal(erro) === 'transitoria') {
        ultimaFalhaRenovacaoRef.current = Date.now();
      }
    } finally {
      renovandoRef.current = false;
    }
  }

  async function trocarSenha(senhaAtual: string, senhaNova: string) {
    const tokenOrigem = lerTokenPortal();
    const { data } = await portalApi.post('/portal/embarcador/trocar-senha', {
      senha_atual: senhaAtual, senha_nova: senhaNova,
    });
    if (data?.token && lerTokenPortal() === tokenOrigem) guardarTokenPortal(data.token);
  }

  const valor = useMemo<PortalAuthValor>(() => ({
    carregando,
    autenticado: Boolean(usuario),
    sessaoIndisponivel,
    tentarNovamente,
    usuario,
    embarcador,
    transportadoras,
    transportadoraAtiva: transportadoras.find((t) => t.relationship_id === relAtivo) || transportadoras[0] || null,
    selecionarTransportadora,
    aplicarSessao,
    sair,
    renovarSePreciso,
    trocarSenha,
  }), [carregando, sessaoIndisponivel, tentarNovamente, usuario, embarcador, transportadoras, relAtivo ]);

  return <PortalAuthContext.Provider value={valor}>{children}</PortalAuthContext.Provider>;
}

export function usePortalAuth() {
  const ctx = useContext(PortalAuthContext);
  if (!ctx) throw new Error('usePortalAuth precisa estar dentro de PortalAuthProvider');
  return ctx;
}
