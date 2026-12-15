import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Bell, Check, CheckCheck, X } from 'lucide-react';
import { Spinner } from './Spinner';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';
import { agendarIdle } from '../utils/idle';

// Evento global do browser disparado quando chega notificação nova (o contador
// sobe no polling). Páginas com listas relevantes (Dashboard, Gerenciamento de
// Fretes) ouvem e refazem apenas o fetch da tela aberta — sem recarregar a página.
export const EVENTO_NOTIFICACOES_NOVAS = 'matopiba:notificacoes:novas';

type Notificacao = {
  id: string;
  tipo: string;
  titulo: string;
  mensagem: string;
  lida: boolean;
  created_at: string;
  read_at?: string | null;
  agrupadas?: number;
  nao_lidas_agrupadas?: number;
};

export const NotificacoesDropdown: React.FC = () => {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const [aberto, setAberto] = useState(false);
  const [notificacoes, setNotificacoes] = useState<Notificacao[]>([]);
  const [naoLidas, setNaoLidas] = useState(0);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState('');
  const [toast, setToast] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // Ultimo contador conhecido. null enquanto nao houve o primeiro carregamento,
  // para nao disparar toast ao abrir o painel com notificacoes antigas.
  const contadorAnterior = useRef<number | null>(null);
  const empresaIdUrl = searchParams.get('empresa_id') || '';
  const feedEmpresaSelecionada = user?.is_super_admin === true && !!empresaIdUrl;

  const carregarContador = async () => {
    try {
      const config = feedEmpresaSelecionada
        ? { params: { empresa_id: empresaIdUrl } }
        : undefined;
      const { data } = await api.get('/notificacoes/nao-lidas/count', config);
      const novo = Number(data?.count) || 0;
      // So alerta quando SUBIU em relacao ao ultimo valor conhecido (chegou algo
      // novo). Como o toast so dispara no aumento, o polling repetido com o mesmo
      // contador nao repete o alerta para a mesma notificacao.
      if (contadorAnterior.current !== null && novo > contadorAnterior.current) {
        setToast(true);
        // Avisa as telas abertas para refazerem o fetch (refresh automático).
        window.dispatchEvent(new CustomEvent(EVENTO_NOTIFICACOES_NOVAS));
      }
      contadorAnterior.current = novo;
      setNaoLidas(novo);
    } catch {
      // O sino nao deve interromper o restante do painel se o endpoint falhar.
    }
  };

  const carregarLista = async () => {
    setCarregando(true);
    setErro('');
    try {
      const params = feedEmpresaSelecionada
        ? { limite: 20, empresa_id: empresaIdUrl }
        : { limite: 20 };
      // Timeout curto: o sino não pode ficar girando os 30s padrão da API.
      const { data } = await api.get('/notificacoes', { params, timeout: 10_000 });
      setNotificacoes(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setErro(err?.code === 'ECONNABORTED'
        ? 'Demorou demais para carregar as notificações.'
        : 'Não foi possível carregar as notificações.');
    } finally {
      setCarregando(false);
    }
  };

  useEffect(() => {
    contadorAnterior.current = null;
    // Só consulta se autenticado (há token) e a aba está visível — evita 429 por
    // polling em segundo plano / abas ocultas / usuário deslogado. 30s equilibra
    // proximidade do tempo real com carga leve no rate limit.
    const tick = () => {
      try { if (!localStorage.getItem('auth_token')) return; } catch { /* ignore */ }
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      carregarContador();
    };
    // Primeira contagem em idle: o badge não compete com os dados úteis da
    // primeira pintura; o polling de 30s segue igual depois dela.
    const cancelarIdle = agendarIdle(tick, 1500);
    const timer = window.setInterval(tick, 30_000);
    return () => { cancelarIdle(); window.clearInterval(timer); };
  }, [feedEmpresaSelecionada, empresaIdUrl]);

  // Auto-dismiss do toast (3,5s). Cada novo alerta reinicia o timer.
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(false), 3_500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (aberto) carregarLista();
  }, [aberto, feedEmpresaSelecionada, empresaIdUrl]);

  useEffect(() => {
    const fecharAoClicarFora = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setAberto(false);
    };
    const fecharComEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAberto(false);
    };
    document.addEventListener('mousedown', fecharAoClicarFora);
    document.addEventListener('keydown', fecharComEscape);
    return () => {
      document.removeEventListener('mousedown', fecharAoClicarFora);
      document.removeEventListener('keydown', fecharComEscape);
    };
  }, []);

  const marcarLida = async (id: string) => {
    if (feedEmpresaSelecionada) return;
    try {
      await api.patch(`/notificacoes/${id}/lida`);
      setNotificacoes((atuais) => atuais.map((item) =>
        item.id === id ? { ...item, lida: true, read_at: new Date().toISOString() } : item
      ));
      setNaoLidas((atual) => Math.max(0, atual - 1));
      // Mantem a baseline do toast em sincronia com a leitura local, para nao
      // "perder" um alerta futuro nem disparar um falso ao proximo polling.
      contadorAnterior.current = Math.max(0, (contadorAnterior.current ?? 0) - 1);
    } catch {
      setErro('Não foi possível marcar a notificação como lida.');
    }
  };

  const marcarTodas = async () => {
    if (feedEmpresaSelecionada) return;
    try {
      await api.patch('/notificacoes/lidas');
      setNotificacoes((atuais) => atuais.map((item) => ({ ...item, lida: true })));
      setNaoLidas(0);
      contadorAnterior.current = 0;
    } catch {
      setErro('Não foi possível marcar todas como lidas.');
    }
  };

  const dataAmigavel = (valor: string) => {
    const data = new Date(valor);
    return Number.isNaN(data.getTime())
      ? ''
      : data.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  };

  return (
    <div className="relative" ref={ref}>
      {toast && (
        <div
          role="status"
          className="fixed top-6 right-6 z-[100] flex items-start gap-2 px-5 py-3 rounded-xl shadow-2xl bg-green-600 text-white max-w-xs"
        >
          <Bell size={18} className="mt-0.5 flex-shrink-0" />
          <div className="text-sm">
            <p className="font-bold">Nova notificação</p>
            <p className="text-white/90">Você recebeu uma nova atualização.</p>
          </div>
          <button
            type="button"
            onClick={() => setToast(false)}
            title="Fechar"
            aria-label="Fechar alerta"
            className="ml-1 p-0.5 rounded-full hover:bg-white/20"
          >
            <X size={16} />
          </button>
        </div>
      )}
      <button
        type="button"
        aria-label={naoLidas > 0 ? `${naoLidas} notificações não lidas` : 'Notificações'}
        aria-expanded={aberto}
        onClick={() => setAberto((valor) => !valor)}
        className="relative p-2.5 rounded-lg text-gray-600 hover:bg-gray-100 transition-colors"
      >
        <Bell size={21} />
        {naoLidas > 0 && (
          <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 flex items-center justify-center rounded-full bg-red-600 text-white text-[10px] font-bold">
            {naoLidas > 99 ? '99+' : naoLidas}
          </span>
        )}
      </button>

      {aberto && (
        <div className="absolute right-0 mt-2 w-[min(24rem,calc(100vw-2rem))] bg-white border border-gray-200 rounded-xl shadow-xl z-30 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
            <div>
              <p className="font-bold text-gray-900">Notificações</p>
              <p className="text-xs text-gray-500">
                {feedEmpresaSelecionada
                  ? `Feed da empresa selecionada · ${naoLidas} não lida${naoLidas === 1 ? '' : 's'}`
                  : `${naoLidas} não lida${naoLidas === 1 ? '' : 's'}`}
              </p>
            </div>
            {naoLidas > 0 && !feedEmpresaSelecionada && (
              <button type="button" onClick={marcarTodas} className="flex items-center gap-1 text-xs font-semibold text-green-700 hover:underline">
                <CheckCheck size={15} /> Marcar todas
              </button>
            )}
          </div>

          <div className="max-h-96 overflow-y-auto">
            {carregando ? (
              <div className="p-4" role="status" aria-label="Carregando notificações">
                <div className="flex items-center gap-2 text-sm font-medium text-gray-600">
                  <Spinner size={18} className="text-green-700" label="Carregando notificações" />
                  Carregando notificações…
                </div>
                <div className="mt-4 space-y-3 animate-pulse" aria-hidden="true">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="flex gap-3">
                      <span className="mt-2 w-2 h-2 rounded-full bg-gray-200 flex-shrink-0" />
                      <span className="flex-1 space-y-2">
                        <span className="block h-3.5 w-3/4 rounded bg-gray-100" />
                        <span className="block h-3 w-1/2 rounded bg-gray-100" />
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : erro ? (
              <div className="p-5 text-center text-sm text-red-600">
                <p>{erro}</p>
                <button type="button" onClick={carregarLista} className="mt-3 rounded-lg border border-red-200 px-3 py-1.5 font-semibold text-red-700 hover:bg-red-50">
                  Tentar novamente
                </button>
              </div>
            ) : notificacoes.length === 0 ? (
              <div className="p-8 text-center text-sm text-gray-500">Nenhuma notificação por enquanto.</div>
            ) : notificacoes.map((item) => (
              <div key={item.id} className={`flex gap-3 p-4 border-b border-gray-100 last:border-0 ${item.lida ? 'bg-white' : 'bg-green-50/60'}`}>
                <span className={`mt-2 w-2 h-2 rounded-full flex-shrink-0 ${item.lida ? 'bg-gray-300' : 'bg-green-600'}`} />
                <div className="flex-1 min-w-0">
                  <p className={`text-sm text-gray-900 ${item.lida ? 'font-medium' : 'font-bold'}`}>{item.titulo}</p>
                  <p className="text-sm text-gray-600 mt-0.5">{item.mensagem}</p>
                  {(item.agrupadas ?? 1) > 1 && (
                    <p className="text-xs font-semibold text-green-700 mt-1">
                      {item.agrupadas} ocorrências agrupadas
                      {(item.nao_lidas_agrupadas ?? 0) > 1 ? ` · ${item.nao_lidas_agrupadas} não lidas` : ''}
                    </p>
                  )}
                  <p className="text-xs text-gray-400 mt-1">{dataAmigavel(item.created_at)}</p>
                </div>
                {!item.lida && !feedEmpresaSelecionada && (
                  <button type="button" title="Marcar como lida" onClick={() => marcarLida(item.id)} className="self-start p-1.5 text-green-700 hover:bg-green-100 rounded-lg">
                    <Check size={16} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
