import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeftRight, CalendarDays, Check, ChevronRight, Clock,
  ExternalLink, FileText, Flame, Image as ImageIcon, KeyRound, LayoutGrid,
  LifeBuoy, List, Mail, MessageSquare, MoreVertical, Paperclip, Pause,
  Play, Plus, Search, Send, ShieldAlert, Ticket as TicketIcon, UserRound,
  Users, X,
} from 'lucide-react';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';
import { CampoParametro, classeCampoParametro } from '../components/CardParametros';
import {
  atualizarRascunhoResolucao, carregarRascunhosResolucao,
  limparRascunhoResolucao, rascunhoResolucao, salvarRascunhosResolucao,
  type RascunhosResolucao,
} from './ticketResolucaoRascunho';
import {
  formatarDuracaoSla, minutosDeValorUnidade, unidadeExataSla,
  valorInteiroNaUnidade, type UnidadeTempoSla,
} from './ticketSlaTempo';
import { acaoTeclaMensagem, inserirQuebraLinha } from './mensagemTeclado';

// Fila de tickets — evolução aprovada por Jordão em 2026-12-14 (prévia
// Kanban): balões por etapa ou lista, setores com cor, balões de SLA
// vencendo/vencido clicáveis, chamado centralizado abrindo no corpo,
// e-mail só dentro do chamado (De/Para configurados, anexos), transferir,
// agendamento, pausar aguardando situação/aprovação, nota interna, menu
// dos três pontinhos rolando com submenus ao passar o mouse e arrastar o
// ticket para outra seção pedindo a observação do porquê. Analista não
// assume ticket de outro (mas transfere); super-admin assume qualquer um.
// Sem a migration 109, a API responde o aviso honesto e nada aqui finge
// operação.

const classeBotao = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-800 outline-none transition hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600 disabled:opacity-50';
const classeBotaoPrimario = 'inline-flex min-h-11 items-center gap-2 rounded-lg bg-green-700 px-3 py-2 text-sm font-semibold text-white outline-none transition hover:bg-green-800 focus-visible:ring-2 focus-visible:ring-green-600 disabled:opacity-50';
const classeBotaoPequeno = 'inline-flex min-h-8 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-[12.5px] font-semibold text-gray-800 outline-none transition hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600 disabled:opacity-50';
const classeCartao = 'rounded-lg border border-gray-200 bg-white p-3 shadow-sm';
const classeCampo = 'min-h-10 w-full rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-sm text-gray-800 outline-none focus-visible:ring-2 focus-visible:ring-green-600';

const SETORES: Record<string, string> = {
  Financeiro: '#24507e',
  'Operação/Fretes': '#1d6b3c',
  'Acesso/Permissões': '#5b3a8e',
  Fiscal: '#8a5a00',
  'App do Motorista': '#0e6b6b',
};
const ETAPAS = [
  { id: 'novos', rotulo: 'Novos' },
  { id: 'atendimento', rotulo: 'Em atendimento' },
  { id: 'aguardando', rotulo: 'Aguardando cliente/gestor' },
  { id: 'resolvidos', rotulo: 'Resolvidos' },
] as const;
type Etapa = (typeof ETAPAS)[number]['id'];
const etapaRotulo = (id: string) => ETAPAS.find((e) => e.id === id)?.rotulo || id;
const MOTIVOS_PAUSA = [
  'Aguardando cliente', 'Aguardando aprovação', 'Aguardando documentos',
  'Aguardando outro setor/equipe', 'Aguardando terceiro/fornecedor',
  'Aguardando janela/agendamento', 'Outro motivo',
];
const APROVADORES = ['Gestor da empresa cliente', 'Super admin', 'Financeiro', 'Responsável técnico'];
const statusRotulo: Record<string, string> = {
  novo: 'Novo', em_atendimento: 'Em atendimento', aguardando_cliente: 'Aguardando cliente',
  aguardando_gestor: 'Aguardando gestor', escalado: 'Escalado', resolvido: 'Resolvido',
  fechado: 'Fechado', reaberto: 'Reaberto',
};
const categoriasPorParte: Record<string, { valor: string; rotulo: string }[]> = {
  'Mesa de Frete': [
    { valor: 'frete', rotulo: 'Frete' }, { valor: 'documento', rotulo: 'Documento' },
    { valor: 'duvida', rotulo: 'Dúvida' }, { valor: 'outro', rotulo: 'Outro' },
  ],
  'App do motorista': [
    { valor: 'frete', rotulo: 'Frete' }, { valor: 'acesso', rotulo: 'Acesso' },
    { valor: 'duvida', rotulo: 'Dúvida' }, { valor: 'outro', rotulo: 'Outro' },
  ],
  Financeiro: [
    { valor: 'pagamento', rotulo: 'Pagamento' }, { valor: 'documento', rotulo: 'Documento' },
    { valor: 'duvida', rotulo: 'Dúvida' }, { valor: 'outro', rotulo: 'Outro' },
  ],
  'Documentos fiscais (NF-e/MDF-e)': [
    { valor: 'documento', rotulo: 'Documento' }, { valor: 'frete', rotulo: 'Frete' },
    { valor: 'duvida', rotulo: 'Dúvida' }, { valor: 'outro', rotulo: 'Outro' },
  ],
  'Usuários e permissões': [
    { valor: 'acesso', rotulo: 'Acesso' }, { valor: 'duvida', rotulo: 'Dúvida' },
    { valor: 'outro', rotulo: 'Outro' },
  ],
  Relatórios: [
    { valor: 'documento', rotulo: 'Documento' }, { valor: 'duvida', rotulo: 'Dúvida' },
    { valor: 'outro', rotulo: 'Outro' },
  ],
  Outro: [
    { valor: 'frete', rotulo: 'Frete' }, { valor: 'acesso', rotulo: 'Acesso' },
    { valor: 'documento', rotulo: 'Documento' }, { valor: 'pagamento', rotulo: 'Pagamento' },
    { valor: 'duvida', rotulo: 'Dúvida' }, { valor: 'outro', rotulo: 'Outro' },
  ],
};
const MODELOS_EMAIL: Record<string, { rotulo: string; assunto: string; corpo: string }> = {
  atualizacao: {
    rotulo: 'Atualização do chamado',
    assunto: 'Atualização do seu chamado {codigo} — {titulo}',
    corpo: 'Olá, {solicitante},\n\nPassando para atualizar o seu chamado {codigo} ({titulo}): estamos trabalhando nele e o próximo passo é [descreva aqui].\n\nQualquer dúvida, responda este e-mail.\n\nAtenciosamente,\nEquipe Matopiba Log',
  },
  documentos: {
    rotulo: 'Solicitação de documentos',
    assunto: 'Precisamos de documentos — chamado {codigo}',
    corpo: 'Olá, {solicitante},\n\nPara avançar no chamado {codigo} ({titulo}), precisamos dos seguintes documentos:\n\n- [documento 1]\n- [documento 2]\n\nVocê pode responder este e-mail com os arquivos anexados (imagem ou PDF).\n\nAtenciosamente,\nEquipe Matopiba Log',
  },
  resolucao: {
    rotulo: 'Resolução do chamado',
    assunto: 'Chamado {codigo} resolvido — {titulo}',
    corpo: 'Olá, {solicitante},\n\nSeu chamado {codigo} ({titulo}) foi resolvido. [Explique em uma frase o que foi feito.]\n\nSe o problema voltar, responda este e-mail que reabrimos o atendimento.\n\nAtenciosamente,\nEquipe Matopiba Log',
  },
  financeiro: {
    rotulo: 'Financeiro / boleto',
    assunto: 'Sobre o chamado {codigo} — {titulo}',
    corpo: 'Olá, {solicitante},\n\nSobre o chamado {codigo} ({titulo}): [explique a situação do boleto/fatura e o que foi ajustado].\n\nSegue anexo o documento atualizado, se aplicável.\n\nAtenciosamente,\nEquipe Matopiba Log',
  },
};

function iniciais(nome?: string | null): string {
  return String(nome || '?').split(' ').filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
}
function prioridadeDe(t: any): { rotulo: string; classe: string } {
  if (t.urgencia === 'alta') return { rotulo: 'Alta', classe: 'border-red-200 bg-red-50 text-red-700' };
  if (t.urgencia === 'baixa') return { rotulo: 'Baixa', classe: 'border-blue-200 bg-blue-50 text-blue-800' };
  return { rotulo: 'Média', classe: 'border-amber-200 bg-amber-50 text-amber-800' };
}
function slaTexto(t: any): string {
  const sla = t.sla;
  if (!sla) return 'SLA —';
  if (sla.encerrado) return 'Resolvido';
  if (sla.pausado) return `Pausado — ${t.contexto?.pausa?.motivo || 'aguardando'}`;
  const min = sla.restante_min ?? 0;
  // Números fechados conforme a magnitude (42 min, 4 h, 2 dias e 21 h);
  // nunca fração de dia. O prazo real segue exato em restante_min.
  return sla.estourado
    ? `SLA: vencido há ${formatarDuracaoSla(Math.abs(min))}`
    : `SLA: ${formatarDuracaoSla(min)}`;
}
function slaClasse(t: any): string {
  if (t.etapa === 'resolvidos') return 'bg-green-50 text-green-800';
  if (t.sla?.pausado) return 'bg-gray-100 text-gray-600';
  if (t.sla?.estourado) return 'bg-red-50 text-red-700';
  if ((t.sla?.restante_min ?? 9999) <= 120) return 'bg-amber-50 text-amber-800';
  return 'bg-green-50 text-green-800';
}
function tempoEtapa(t: any): string {
  const base = t.atualizado_em || t.criado_em;
  if (!base) return '';
  const min = Math.max(0, Math.round((Date.now() - new Date(base).getTime()) / 60000));
  if (min < 60) return `há ${min} min na etapa`;
  if (min < 1440) return `há ${Math.floor(min / 60)} h na etapa`;
  return `há ${Math.floor(min / 1440)} d na etapa`;
}
function agendamentoTexto(t: any): string {
  const ag = t.contexto?.agendamento;
  if (!ag) return 'Sem agendamento';
  const [a, m, d] = String(ag.data || '').split('-');
  return `${ag.tipo} · ${d}/${m}/${a} às ${ag.hora} (${ag.duracao || '30 min'})${ag.responsavel_nome ? ` · ${ag.responsavel_nome}` : ''}`;
}
const ponteiroFino = () => typeof window !== 'undefined'
  && Boolean(window.matchMedia && window.matchMedia('(pointer:fine)').matches);

type PontoPonteiro = { x: number; y: number };

// Triângulo seguro (menu-aim): ao atravessar um item vizinho a caminho do
// submenu, as inclinações do ponteiro até os cantos próximos do submenu
// mostram a intenção. Nesse caso a troca de submenu espera um instante em
// vez de fechar no primeiro desvio diagonal do mouse.
export function movendoParaSubmenu(
  anterior: PontoPonteiro,
  atual: PontoPonteiro,
  submenu: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
): boolean {
  const paraDireita = submenu.left >= atual.x;
  const paraEsquerda = submenu.right <= atual.x;
  if (!paraDireita && !paraEsquerda) return false;
  // Espelha o eixo X quando o submenu abre para a esquerda, para usar a
  // mesma geometria dos dois lados. A folga vertical tolera o pequeno
  // desvio natural da mão ao mirar o submenu.
  const espelhar = (p: PontoPonteiro) => ({ x: paraEsquerda ? -p.x : p.x, y: p.y });
  const a = espelhar(anterior);
  const b = espelhar(atual);
  const bordaProxima = paraEsquerda ? -submenu.right : submenu.left;
  if (b.x >= bordaProxima || a.x >= bordaProxima) return false;
  const topo = submenu.top - 24;
  const base = submenu.bottom + 24;
  const inclinacao = (p: PontoPonteiro, y: number) => (y - p.y) / (bordaProxima - p.x);
  return inclinacao(b, topo) < inclinacao(a, topo)
    && inclinacao(b, base) > inclinacao(a, base);
}

type AreaTickets = 'fila' | 'novo' | 'sla' | 'ranking' | 'feedbacks' | 'email';
type Sobreposicao =
  | { tipo: 'email' } | { tipo: 'transferir' } | { tipo: 'agendamento' }
  | { tipo: 'pausar'; motivo?: string } | { tipo: 'aprovacao'; decisao: 'aprovado' | 'reprovado' }
  | { tipo: 'resolver' } | { tipo: 'reabrir' } | { tipo: 'mover'; etapa: Etapa; ticket: any }
  | { tipo: 'assumir-super'; ticket: any } | null;

export const Tickets: React.FC = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const isSuperAdmin = user?.is_super_admin === true;
  const ehFila = isSuperAdmin || user?.effective_permissions?.['tickets.view_all'] === true;
  const podeVerNovos = isSuperAdmin || user?.effective_permissions?.['tickets.view_new'] === true
    || user?.effective_permissions?.['tickets.view_team'] === true;
  const podeVerEquipe = isSuperAdmin || user?.effective_permissions?.['tickets.view_team'] === true;
  const podeAtribuir = isSuperAdmin || user?.effective_permissions?.['tickets.assign'] === true;
  const podeRanking = isSuperAdmin || user?.effective_permissions?.['support.ranking.view'] === true;
  const podeValidarFeedback = isSuperAdmin || user?.effective_permissions?.['support.feedback.validate'] === true;
  const emTrabalho = searchParams.get('modo') === 'trabalho';
  const ticketQuery = searchParams.get('ticket');
  const meuId = user?.uid;

  const [tickets, setTickets] = useState<any[]>([]);
  const [indicadores, setIndicadores] = useState<any>(null);
  const [detalhe, setDetalhe] = useState<any>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const [visao, setVisao] = useState<'baloes' | 'lista'>('baloes');
  // Filtro vindo do card do Dashboard (?filtro=...): mesmo recorte do
  // número clicado. "Ver todos os tickets" limpa como qualquer balão.
  const [balao, setBalao] = useState(() => {
    const filtro = searchParams.get('filtro') || '';
    return ['abertos', 'vencido', 'vencem-7-dias', 'agendadas-adiadas'].includes(filtro) ? filtro : '';
  });
  const [setorFiltro, setSetorFiltro] = useState('');
  const [prioridadeFiltro, setPrioridadeFiltro] = useState('');
  const [responsavelFiltro, setResponsavelFiltro] = useState('');
  const [responsavelTexto, setResponsavelTexto] = useState('');
  const [responsavelAberto, setResponsavelAberto] = useState(false);
  const [responsavelIndice, setResponsavelIndice] = useState(0);
  const [busca, setBusca] = useState('');
  const [area, setArea] = useState<AreaTickets>(searchParams.get('abrir') === '1' ? 'novo' : 'fila');
  const [carregandoArea, setCarregandoArea] = useState<AreaTickets | null>(null);
  const dadosAreaEmRef = useRef<Record<string, number>>({});
  const [enviando, setEnviando] = useState(false);
  const [mensagem, setMensagem] = useState('');
  const [interna, setInterna] = useState(false);
  const [slaDefs, setSlaDefs] = useState<any>(null);
  const [unidadesSla, setUnidadesSla] = useState<Record<string, UnidadeTempoSla>>({});
  const [rascunhosSla, setRascunhosSla] = useState<Record<string, string>>({});
  const [emailConfig, setEmailConfig] = useState<any>(null);
  const [emailTipo, setEmailTipo] = useState('criado');
  const [emailDraft, setEmailDraft] = useState<any>(null);
  const [emailPrevia, setEmailPrevia] = useState<any>(null);
  const [emailMsg, setEmailMsg] = useState('');
  const [ranking, setRanking] = useState<any>(null);
  const [feedbacks, setFeedbacks] = useState<any>(null);
  const [sobre, setSobre] = useState<Sobreposicao>(null);
  // Rascunho fora do formulário aninhado: assumir recarrega a página e
  // remonta o modal; o texto precisa sobreviver por ticket nesta sessão.
  const [rascunhosResolucao, setRascunhosResolucao] = useState<RascunhosResolucao>(
    () => carregarRascunhosResolucao(window.sessionStorage),
  );
  useEffect(() => {
    salvarRascunhosResolucao(window.sessionStorage, rascunhosResolucao);
  }, [rascunhosResolucao]);
  const [menu, setMenu] = useState<{ ticket: any; x: number; y: number; ancoraY: number; sub: string } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const ultimoPonteiroRef = useRef<PontoPonteiro | null>(null);
  const trocaSubmenuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [arrastandoSobre, setArrastandoSobre] = useState('');
  const formRef = useRef<HTMLFormElement | null>(null);
  const detalheScrollRef = useRef<HTMLDivElement | null>(null);
  const mensagemRef = useRef<HTMLTextAreaElement | null>(null);
  const [form, setForm] = useState({
    parte_sistema: 'Mesa de Frete', tipo: 'problema', categoria: 'frete',
    urgencia: 'normal', assunto: '', descricao: '',
    permissao_solicitada: '', gestor_id: '', justificativa: '',
  });
  const [gestores, setGestores] = useState<any[]>([]);
  const [responsaveis, setResponsaveis] = useState<any[]>([]);
  const [decidindoAutorizacao, setDecidindoAutorizacao] = useState(false);
  const tokenAutorizacao = searchParams.get('autorizar') === '1' ? searchParams.get('token') : null;
  const decisaoAutorizacao = searchParams.get('decisao');

  const carregarLista = useCallback(async (opcoes: { silencioso?: boolean } = {}) => {
    // Silencioso: atualiza a fila atrás do ticket aberto sem piscar a
    // página (nota interna/mensagem não pode parecer recarregamento).
    if (!opcoes.silencioso) { setCarregando(true); setErro(''); }
    try {
      const params: Record<string, string> = {};
      if (ehFila) params.fila = '1';
      const { data } = await api.get('/tickets', { params });
      if (data?.disponivel === false) setAviso(data.aviso || '');
      setTickets(data?.tickets || []);
      setIndicadores(data?.indicadores || null);
    } catch (e: any) {
      if (!opcoes.silencioso) setErro(e?.response?.data?.message || 'Não foi possível carregar os chamados.');
    } finally { if (!opcoes.silencioso) setCarregando(false); }
  }, [ehFila]);

  const carregarDetalhe = useCallback(async (ticketId?: string) => {
    const alvo = ticketId || id;
    if (!alvo) { setDetalhe(null); return; }
    try {
      const { data } = await api.get(`/tickets/${alvo}`);
      setDetalhe(data);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível carregar o chamado.');
    }
  }, [id]);

  // Ticket aberto é sempre sobreposto à fila (sem página separada):
  // fechar limpa o parâmetro e volta para a fila como estava.
  const fecharDetalhe = useCallback(() => {
    setDetalhe(null);
    if (ticketQuery) {
      const params = new URLSearchParams(searchParams);
      params.delete('ticket');
      const qs = params.toString();
      navigate(`/tickets${qs ? `?${qs}` : ''}`, { replace: true });
    }
  }, [ticketQuery, searchParams, navigate]);

  useEffect(() => {
    const abrir = () => setArea('novo');
    window.addEventListener('matopiba:abrir-chamado', abrir);
    return () => window.removeEventListener('matopiba:abrir-chamado', abrir);
  }, []);
  useEffect(() => {
    const avisoNav = (location.state as any)?.aviso;
    if (avisoNav) setAviso(avisoNav);
  }, [location.state]);
  // Deep link antigo /tickets/:id (inclusive retorno de Conversas e
  // e-mails) cai na fila com o mesmo ticket aberto sobreposto.
  useEffect(() => {
    if (!id) return;
    const params = new URLSearchParams(searchParams);
    params.set('ticket', id);
    navigate(`/tickets?${params.toString()}`, { replace: true });
  }, [id, searchParams, navigate]);
  useEffect(() => {
    queueMicrotask(() => {
      void carregarLista();
      if (ticketQuery) void carregarDetalhe(ticketQuery);
    });
  }, [ticketQuery, carregarDetalhe, carregarLista]);
  useEffect(() => {
    if (form.tipo !== 'acesso' || gestores.length > 0) return;
    api.get('/tickets/gestores').then((r) => setGestores(r.data?.gestores || [])).catch(() => setGestores([]));
  }, [form.tipo, gestores.length]);
  // Rótulo do combobox de responsável acompanha o filtro aplicado
  // (seleção, limpar e "Ver todos os tickets"); digitar não muda o
  // filtro até selecionar uma opção.
  useEffect(() => {
    if (!responsavelFiltro) { setResponsavelTexto(''); return; }
    if (responsavelFiltro === '__none') { setResponsavelTexto('Sem responsável'); return; }
    const r = responsaveis.find((x) => x.id === responsavelFiltro);
    if (r) setResponsavelTexto(`${r.nome}${r.id === meuId ? ' (você)' : ''}`);
  }, [responsavelFiltro, responsaveis, meuId]);
  useEffect(() => {
    if (!podeAtribuir || responsaveis.length > 0) return;
    api.get('/tickets/fila/responsaveis').then((r) => setResponsaveis(r.data?.responsaveis || [])).catch(() => setResponsaveis([]));
  }, [podeAtribuir, responsaveis.length]);
  // Trava a rolagem do fundo só com chamado/sobreposição abertos. O menu
  // dos três pontinhos NÃO trava a página: rolar fora dele fecha o menu
  // (efeito abaixo) e a página volta a rolar normalmente.
  useEffect(() => {
    const travar = Boolean(detalhe || sobre);
    document.body.style.overflow = travar ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [detalhe, sobre]);
  useEffect(() => {
    const fechar = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (menu) setMenu(null);
      else if (sobre) setSobre(null);
      else if (detalhe) fecharDetalhe();
    };
    document.addEventListener('keydown', fechar);
    return () => document.removeEventListener('keydown', fechar);
  }, [menu, sobre, detalhe, fecharDetalhe]);

  // Menu dos três pontinhos: posicionamento medido e fechamento previsível.
  // Mede a altura real e vira para cima quando não cabe abaixo do ticket,
  // para nunca estourar a parte inferior da tela (regressão 2026-12-15:
  // o clamp antigo só garantia 120px e o menu ficava cortado embaixo).
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const altura = menuRef.current.offsetHeight;
    if (!altura) return;
    const limite = window.innerHeight - 8;
    const y = menu.ancoraY + altura <= limite
      ? menu.ancoraY
      : Math.max(8, Math.min(menu.ancoraY - altura, limite - altura));
    if (Math.abs(y - menu.y) > 1) setMenu((m) => (m ? { ...m, y } : m));
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const dentroDoMenu = (alvo: EventTarget | null) =>
      alvo instanceof Element && Boolean(alvo.closest('[data-menu-ticket]'));
    const aoClicarFora = (ev: MouseEvent) => {
      if (ev.button !== 0) return;
      if (dentroDoMenu(ev.target)) return;
      if (ev.target instanceof Element && ev.target.closest('[data-menu-botao]')) return;
      setMenu(null);
    };
    const aoRolar = (ev: Event) => { if (!dentroDoMenu(ev.target)) setMenu(null); };
    const aoRedimensionar = () => setMenu(null);
    document.addEventListener('mousedown', aoClicarFora, true);
    document.addEventListener('scroll', aoRolar, true);
    window.addEventListener('resize', aoRedimensionar);
    return () => {
      document.removeEventListener('mousedown', aoClicarFora, true);
      document.removeEventListener('scroll', aoRolar, true);
      window.removeEventListener('resize', aoRedimensionar);
    };
  }, [menu]);
  // O respiro do triângulo seguro não sobrevive à página.
  useEffect(() => () => {
    if (trocaSubmenuTimerRef.current) clearTimeout(trocaSubmenuTimerRef.current);
  }, []);

  const podeAssumir = (t: any) => isSuperAdmin || t.responsavel_id === meuId || (!t.responsavel_id && podeVerNovos);
  const ehDeOutro = (t: any) => !podeVerEquipe && t.responsavel_id && t.responsavel_id !== meuId;

  async function confirmarAutorizacao() {
    const alvoAutorizacao = id || ticketQuery;
    if (!alvoAutorizacao || !tokenAutorizacao || decidindoAutorizacao) return;
    setDecidindoAutorizacao(true); setErro('');
    try {
      const { data } = await api.post(`/tickets/${alvoAutorizacao}/autorizar`, {
        token: tokenAutorizacao, decisao: decisaoAutorizacao,
      });
      setAviso(data.autorizacao_status === 'autorizada'
        ? 'Autorização registrada. A equipe de suporte aplica a permissão e confirma no chamado.'
        : 'Recusa registrada. Nenhuma permissão foi alterada.');
      navigate(`/tickets?ticket=${alvoAutorizacao}`, { replace: true });
      await carregarDetalhe(alvoAutorizacao);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível registrar a decisão.');
    } finally { setDecidindoAutorizacao(false); }
  }

  async function baixarAnexo(anexo: any) {
    if (!detalhe) return;
    try {
      const { data } = await api.get(`/tickets/${detalhe.id}/anexos/${anexo.id}/url`);
      window.open(data.url, '_blank', 'noreferrer');
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível abrir o anexo.');
    }
  }

  async function enviarChamado(event: React.FormEvent) {
    event.preventDefault();
    if (enviando) return;
    setEnviando(true); setErro('');
    try {
      const dados = new FormData();
      Object.entries(form).forEach(([k, v]) => { if (v) dados.append(k, v); });
      dados.append('tela', window.location.pathname);
      const input = formRef.current?.querySelector<HTMLInputElement>('input[type="file"]');
      Array.from(input?.files || []).slice(0, 5).forEach((f) => dados.append('anexos', f));
      const { data } = await api.post('/tickets', dados, { headers: { 'Content-Type': 'multipart/form-data' } });
      setArea('fila');
      if (data.anexos_falharam > 0) {
        setAviso(`Chamado aberto, mas ${data.anexos_falharam} anexo(s) não subiram. Adicione de novo dentro do chamado.`);
      }
      await carregarLista({ silencioso: true });
      await carregarDetalhe(data.id);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível abrir o chamado.');
    } finally { setEnviando(false); }
  }

  // Ação no chamado aberto (ou num ticket da fila): recarrega lista e detalhe.
  async function acaoEm(ticket: any, nome: string, extra: Record<string, unknown> = {},
    opcoes: { manterSobre?: boolean } = {}) {
    if (enviando) return false;
    setEnviando(true); setErro('');
    try {
      await api.post(`/tickets/${ticket.id}/acoes`, { acao: nome, ...extra });
      if (!opcoes.manterSobre) setSobre(null);
      setMenu(null);
      // Movimentação nunca reinicia a página: lista atualiza silenciosa
      // (sem estado de carregamento desmontando a fila), rolagem da
      // página e do chamado aberto preservadas, filtros/modal intactos.
      const rolagemPagina = window.scrollY;
      const rolagemDetalhe = detalheScrollRef.current?.scrollTop ?? null;
      await carregarLista({ silencioso: true });
      if (detalhe && detalhe.id === ticket.id) await carregarDetalhe(ticket.id);
      requestAnimationFrame(() => {
        window.scrollTo(0, rolagemPagina);
        if (rolagemDetalhe !== null && detalheScrollRef.current) {
          detalheScrollRef.current.scrollTop = rolagemDetalhe;
        }
      });
      return true;
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível executar a ação.');
      return false;
    } finally { setEnviando(false); }
  }

  async function assumir(ticket: any) {
    setMenu(null);
    if (isSuperAdmin && ticket.responsavel_id && ticket.responsavel_id !== meuId) {
      await carregarDetalhe(ticket.id);
      setSobre({ tipo: 'assumir-super', ticket });
      return;
    }
    // Atribuir a mim só desloca/atualiza o ticket na fila; abrir o
    // chamado é clique separado do analista.
    await acaoEm(ticket, 'assumir');
  }

  async function enviarMensagem() {
    if (!detalhe || !mensagem.trim() || enviando) return;
    const ticketId = detalhe.id;
    const rolagem = detalheScrollRef.current;
    const alturaAntes = rolagem?.scrollHeight ?? 0;
    const topoAntes = rolagem?.scrollTop ?? 0;
    setEnviando(true); setErro('');
    try {
      await api.post(`/tickets/${ticketId}/mensagens`, {
        corpo: mensagem.trim(), visibilidade: interna ? 'interna' : 'cliente',
      });
      // Sem recarregar a página nem fechar o ticket: limpa só o campo,
      // mantém o modo (nota interna/resposta) e atualiza a linha do
      // tempo no lugar. carregarDetalhe() sem id zerava o detalhe no
      // modo ?ticket= (causa do "reinicia a página").
      setMensagem('');
      await carregarDetalhe(ticketId);
      await carregarLista({ silencioso: true });
      // Ancora a rolagem: a nota nova entra acima do campo e o campo
      // fica onde estava na tela, com o foco de volta para digitar.
      requestAnimationFrame(() => {
        const atual = detalheScrollRef.current;
        if (atual) atual.scrollTop = topoAntes + (atual.scrollHeight - alturaAntes);
        mensagemRef.current?.focus();
      });
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível enviar a mensagem.');
    } finally { setEnviando(false); }
  }

  // Enter envia; Ctrl+Enter/Shift+Enter quebra a linha sem enviar.
  function aoTeclarMensagem(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const acao = acaoTeclaMensagem(e);
    if (acao === 'enviar') {
      e.preventDefault();
      void enviarMensagem();
    } else if (acao === 'quebra' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      const campo = e.currentTarget;
      const { texto, cursor } = inserirQuebraLinha(mensagem, campo.selectionStart, campo.selectionEnd);
      setMensagem(texto);
      requestAnimationFrame(() => campo.setSelectionRange(cursor, cursor));
    }
  }

  async function adicionarAnexos(arquivos: FileList | null) {
    if (!detalhe || !arquivos || arquivos.length === 0 || enviando) return;
    setEnviando(true); setErro('');
    try {
      const dados = new FormData();
      Array.from(arquivos).slice(0, 5).forEach((f) => dados.append('anexos', f));
      const { data } = await api.post(`/tickets/${detalhe.id}/anexos`, dados,
        { headers: { 'Content-Type': 'multipart/form-data' } });
      if (data.anexos_falharam > 0) setAviso(`${data.anexos_falharam} anexo(s) não subiram. Tente de novo.`);
      await carregarDetalhe(detalhe.id);
      await carregarLista({ silencioso: true });
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível adicionar os anexos.');
    } finally { setEnviando(false); }
  }

  // Uma área por vez (pedido 2026-12-17): clicar num botão troca a área
  // inteira, inclusive a fila — nada empilha. Dado já carregado fica em
  // cache por 30s e reaparece na hora; vencido, atualiza em segundo
  // plano sem esconder o que já está na tela. Hover/foco pré-carrega
  // Ranking/Validar para o clique responder sem espera.
  const CACHE_AREA_MS = 30000;
  function areaFresca(chave: string) {
    return Date.now() - (dadosAreaEmRef.current[chave] || 0) < CACHE_AREA_MS;
  }
  async function carregarArea(chave: AreaTickets) {
    if (chave === 'fila' || chave === 'novo' || areaFresca(chave)) return;
    setCarregandoArea(chave);
    try {
      if (chave === 'sla') {
        const { data } = await api.get('/tickets/sla/definicoes');
        setSlaDefs(data?.definicoes || null);
      } else if (chave === 'ranking') {
        const { data } = await api.get('/tickets/ranking/analistas');
        setRanking(data);
      } else if (chave === 'feedbacks') {
        const { data } = await api.get('/tickets/feedback/fila');
        setFeedbacks(data);
      } else if (chave === 'email') {
        const { data } = await api.get('/tickets/email/configuracao');
        setEmailConfig(data);
        selecionarEmailTipo(emailTipo, data);
      }
      dadosAreaEmRef.current[chave] = Date.now();
    } catch (e: any) {
      if (chave === 'email') setEmailConfig({ erro: true });
      else setErro(e?.response?.data?.message || 'Não foi possível carregar esta área.');
    } finally {
      setCarregandoArea((atual) => (atual === chave ? null : atual));
    }
  }
  function abrirArea(nova: AreaTickets) {
    setArea(nova);
    setErro('');
    void carregarArea(nova);
  }
  function preCarregarArea(chave: AreaTickets) {
    void carregarArea(chave);
  }
  async function salvarSla() {
    setEnviando(true);
    try {
      await api.put('/tickets/encerramento/configuracao', {
        reabertura_prazo_dias: Number(slaDefs.reabertura_prazo_dias ?? 7),
        avaliacao_prazo_dias: Number(slaDefs.avaliacao_prazo_dias ?? 30),
        reabertura_destino: slaDefs.reabertura_destino || 'mesmo_analista',
      });
      const { data } = await api.put('/tickets/sla/definicoes', { definicoes: slaDefs });
      dadosAreaEmRef.current.sla = Date.now();
      setAviso(data.aviso || 'Definições salvas para tickets novos.');
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível salvar o SLA.');
    } finally { setEnviando(false); }
  }

  async function validarFeedback(id: string, status: string) {
    const motivo = status === 'aprovado' ? '' : (window.prompt('Motivo para ocultar/invalidar este feedback:') || '');
    if (status !== 'aprovado' && motivo.trim().length < 5) return;
    setEnviando(true); setErro('');
    try {
      await api.post(`/tickets/feedback/${id}/validar`, { status, motivo });
      const { data } = await api.get('/tickets/feedback/fila'); setFeedbacks(data);
      dadosAreaEmRef.current.feedbacks = Date.now();
      dadosAreaEmRef.current.ranking = 0; // ranking muda com a validação
      setAviso('Feedback validado. Só feedback aprovado entra no ranking.');
    } catch (e: any) { setErro(e?.response?.data?.message || 'Não foi possível validar o feedback.'); }
    finally { setEnviando(false); }
  }

  const visiveis = useMemo(() => tickets.filter((t) => {
    if (balao === 'novos' && t.etapa !== 'novos') return false;
    if (balao === 'resolvidos' && t.etapa !== 'resolvidos') return false;
    if (balao === 'semresp' && (t.responsavel_id || t.etapa === 'resolvidos')) return false;
    if (balao === 'vencendo' && !(t.etapa !== 'resolvidos' && !t.sla?.pausado && !t.sla?.estourado
      && (t.sla?.restante_min ?? 9999) <= 120)) return false;
    if (balao === 'vencido' && !(t.etapa !== 'resolvidos' && t.sla?.estourado)) return false;
    if (balao === 'abertos' && t.etapa === 'resolvidos') return false;
    if (balao === 'vencem-7-dias' && !(t.etapa !== 'resolvidos' && !t.sla?.pausado && !t.sla?.estourado
      && t.sla?.restante_min !== null && t.sla?.restante_min !== undefined
      && t.sla.restante_min <= 7 * 24 * 60)) return false;
    if (balao === 'agendadas-adiadas' && !(t.etapa !== 'resolvidos'
      && (t.contexto?.agendamento || t.etapa === 'aguardando'))) return false;
    if (setorFiltro && t.setor !== setorFiltro) return false;
    if (prioridadeFiltro && prioridadeDe(t).rotulo !== prioridadeFiltro) return false;
    if (responsavelFiltro === '__none' && t.responsavel_id) return false;
    if (responsavelFiltro && responsavelFiltro !== '__none' && t.responsavel_id !== responsavelFiltro) return false;
    if (busca) {
      const q = busca.toLowerCase();
      const texto = `${t.codigo} ${t.assunto} ${t.empresa_nome || ''} ${t.solicitante_nome || ''} ${t.setor}`.toLowerCase();
      if (!texto.includes(q)) return false;
    }
    return true;
  }), [tickets, balao, setorFiltro, prioridadeFiltro, responsavelFiltro, busca]);

  const baloes = [
    { chave: 'novos', rotulo: 'Novos aguardando', numero: indicadores?.novos ?? 0, dica: 'clique para ver só os novos', classe: '' },
    { chave: 'vencendo', rotulo: 'SLA vencendo', numero: indicadores?.vencendo ?? 0, dica: 'vence em menos de 1 dia', classe: 'border-amber-300 bg-amber-50' },
    { chave: 'vencido', rotulo: 'SLA vencido', numero: indicadores?.vencidos ?? 0, dica: 'prazo já estourado', classe: 'border-red-300 bg-red-50' },
    { chave: 'semresp', rotulo: 'Sem responsável', numero: indicadores?.sem_responsavel ?? 0, dica: 'precisam de um analista', classe: '' },
    { chave: 'resolvidos', rotulo: 'Resolvidos', numero: indicadores?.resolvidos ?? 0, dica: 'na fila', classe: '' },
  ];

  function cancelarTrocaSubmenu() {
    if (trocaSubmenuTimerRef.current) {
      clearTimeout(trocaSubmenuTimerRef.current);
      trocaSubmenuTimerRef.current = null;
    }
  }
  function aplicarSubmenu(sub: string) {
    cancelarTrocaSubmenu();
    setMenu((m) => (m ? { ...m, sub } : m));
  }
  function aoEntrarItemMenu(sub: string, evento: React.MouseEvent, dentroSubmenu = false) {
    if (!ponteiroFino()) return;
    const atual = { x: evento.clientX, y: evento.clientY };
    const anterior = ultimoPonteiroRef.current;
    ultimoPonteiroRef.current = atual;
    if (dentroSubmenu) { cancelarTrocaSubmenu(); return; }
    if (!menu?.sub || menu.sub === sub) { aplicarSubmenu(sub); return; }
    const retangulo = submenuRef.current?.getBoundingClientRect();
    if (anterior && retangulo && movendoParaSubmenu(anterior, atual, retangulo)) {
      // Dentro do triângulo seguro: mantém o submenu aberto enquanto o
      // ponteiro atravessa o item vizinho. Entrar no submenu cancela a
      // troca; parar no item vizinho troca depois do respiro.
      cancelarTrocaSubmenu();
      const subAtual = menu.sub;
      const ticketId = menu.ticket.id;
      trocaSubmenuTimerRef.current = setTimeout(() => {
        trocaSubmenuTimerRef.current = null;
        setMenu((m) => (m && m.ticket.id === ticketId && m.sub === subAtual ? { ...m, sub } : m));
      }, 350);
      return;
    }
    aplicarSubmenu(sub);
  }
  function abrirMenu(ticket: any, x: number, y: number) {
    cancelarTrocaSubmenu();
    ultimoPonteiroRef.current = null;
    const largura = 272;
    // Estimativa inicial conservadora; o useLayoutEffect mede a altura
    // real e ajusta (vira para cima) antes de pintar.
    const alturaEstimada = Math.min(640, window.innerHeight - 16);
    setMenu({
      ticket,
      x: Math.max(8, Math.min(x, window.innerWidth - largura - 8)),
      y: Math.max(8, Math.min(y, window.innerHeight - alturaEstimada - 8)),
      ancoraY: y,
      sub: '',
    });
  }
  function alternarMenu(ticket: any, elemento: HTMLElement) {
    if (menu && menu.ticket.id === ticket.id) { cancelarTrocaSubmenu(); setMenu(null); return; }
    const r = elemento.getBoundingClientRect();
    abrirMenu(ticket, r.right - 272, r.bottom + 4);
  }
  function itemMenu(rotulo: React.ReactNode, onClick?: () => void, opcoes: { desativado?: boolean; sub?: string; dentroSubmenu?: boolean } = {}) {
    const temSub = Boolean(opcoes.sub);
    return (
      <button
        type="button"
        disabled={opcoes.desativado}
        aria-haspopup={temSub || undefined}
        aria-expanded={temSub ? menu?.sub === opcoes.sub : undefined}
        className={`flex min-h-9 w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm font-medium text-gray-800 outline-none hover:bg-green-50 focus-visible:ring-2 focus-visible:ring-green-600 disabled:opacity-45 ${temSub && menu?.sub === opcoes.sub ? 'bg-green-50' : ''}`}
        onMouseEnter={(evento) => aoEntrarItemMenu(temSub ? (opcoes.sub || '') : '', evento, opcoes.dentroSubmenu)}
        onFocus={() => { if (temSub) aplicarSubmenu(opcoes.sub || ''); }}
        onClick={() => {
          cancelarTrocaSubmenu();
          if (temSub && !ponteiroFino()) {
            setMenu((m) => (m ? { ...m, sub: m.sub === opcoes.sub ? '' : (opcoes.sub || '') } : m));
            return;
          }
          onClick?.();
        }}
      >
        {rotulo}
        {temSub && <ChevronRight size={14} className="ml-auto text-gray-400" aria-hidden="true" />}
      </button>
    );
  }
  function submenu(chave: string, filhos: React.ReactNode) {
    if (!menu || menu.sub !== chave) return null;
    const paraEsquerda = menu.x + 272 + 248 > window.innerWidth - 8;
    return (
      <div
        ref={submenuRef}
        role="menu"
        data-menu-ticket="submenu"
        className="fixed z-[91] max-h-[calc(100svh-16px)] w-[248px] overflow-y-scroll overscroll-contain rounded-lg border border-gray-200 bg-white p-1.5 shadow-xl [scrollbar-gutter:stable]"
        style={{
          left: paraEsquerda ? Math.max(8, menu.x - 245) : menu.x + 269,
          top: Math.max(8, Math.min(menu.y + 40, window.innerHeight - 280)),
        }}
        onMouseEnter={(evento) => {
          ultimoPonteiroRef.current = { x: evento.clientX, y: evento.clientY };
          cancelarTrocaSubmenu();
        }}
        onMouseMove={(evento) => { ultimoPonteiroRef.current = { x: evento.clientX, y: evento.clientY }; }}
        onMouseLeave={(evento) => {
          if (!ponteiroFino()) return;
          // Voltando para o menu principal, quem decide é o item sob o
          // ponteiro (com o triângulo seguro), não a saída do submenu.
          const destino = evento.relatedTarget;
          if (destino instanceof Element && destino.closest('[data-menu-ticket="principal"]')) {
            // Respiro para o item sob o ponteiro decidir; se for área sem
            // item (cabeçalho/divisor), o submenu fecha ao fim dele.
            cancelarTrocaSubmenu();
            const subAtual = menu.sub;
            const ticketId = menu.ticket.id;
            trocaSubmenuTimerRef.current = setTimeout(() => {
              trocaSubmenuTimerRef.current = null;
              setMenu((m) => (m && m.ticket.id === ticketId && m.sub === subAtual ? { ...m, sub: '' } : m));
            }, 350);
            return;
          }
          aplicarSubmenu('');
        }}
      >
        {filhos}
      </div>
    );
  }
  function renderMenu() {
    if (!menu) return null;
    const t = menu.ticket;
    const pausado = t.etapa === 'aguardando';
    const aguardandoAprovacao = pausado && t.contexto?.pausa?.motivo === 'Aguardando aprovação'
      && t.autorizacao_status !== 'pendente';
    const outrosAnalistas = responsaveis.filter((r) => r.id !== t.responsavel_id
      && !(ehDeOutro(t) && r.id === meuId));
    return (
      <>
        <div
          ref={menuRef} data-menu-ticket="principal"
          role="menu" aria-label={`Funções do ticket ${t.codigo}`}
          className="fixed z-[90] max-h-[calc(100svh-16px)] w-[272px] overflow-y-scroll overscroll-contain rounded-lg border border-gray-200 bg-white p-1.5 shadow-xl [scrollbar-gutter:stable]"
          style={{ left: menu.x, top: menu.y }}
          onMouseMove={(evento) => { ultimoPonteiroRef.current = { x: evento.clientX, y: evento.clientY }; }}
        >
          <div className="border-b border-gray-100 px-2.5 py-1.5">
            <div className="text-[11.5px] font-bold text-gray-500">{t.codigo} · {t.setor} · {etapaRotulo(t.etapa)}</div>
            <div className="text-[13.5px] font-bold leading-tight text-gray-800">{t.assunto}</div>
          </div>
          <a href={`/tickets/${t.id}?modo=trabalho`} target="_blank" rel="noreferrer"
            className="flex min-h-9 items-center gap-2 rounded-md px-2.5 py-1.5 text-sm font-medium text-gray-800 hover:bg-green-50"
            onMouseEnter={(evento) => aoEntrarItemMenu('', evento)}
            onClick={() => setMenu(null)}>
            <ExternalLink size={15} aria-hidden="true" /> Abrir em outra aba
          </a>
          {itemMenu(<><MessageSquare size={15} aria-hidden="true" /> Abrir chamado (centralizado)</>,
            () => { setMenu(null); void carregarDetalhe(t.id); })}
          {itemMenu(<><CalendarDays size={15} aria-hidden="true" /> Agendamento…</>,
            () => { setMenu(null); void carregarDetalhe(t.id).then(() => setSobre({ tipo: 'agendamento' })); })}
          <div className="my-1 border-t border-gray-100" />
          {itemMenu(<><UserRound size={15} aria-hidden="true" /> Atribuir a mim{!podeAssumir(t) ? ' (é de outro analista)' : ''}</>,
            () => void assumir(t), { desativado: !podeAssumir(t) })}
          {podeAtribuir && itemMenu(<><Users size={15} aria-hidden="true" /> {t.responsavel_id ? 'Transferir para outro analista…' : 'Atribuir a outro analista'}</>,
            () => { setMenu(null); void carregarDetalhe(t.id).then(() => setSobre({ tipo: 'transferir' })); })}
          {itemMenu(<><Flame size={15} aria-hidden="true" /> Escalar</>,
            () => void acaoEm(t, 'escalar'), { desativado: t.etapa === 'resolvidos' || t.status === 'escalado' })}
          <div className="my-1 border-t border-gray-100" />
          {itemMenu(<><Flame size={15} aria-hidden="true" /> Mudar prioridade</>, undefined, { sub: 'prioridade' })}
          {itemMenu(<><LayoutGrid size={15} aria-hidden="true" /> Mudar status/etapa</>, undefined, { sub: 'etapa' })}
          {itemMenu(<><FileText size={15} aria-hidden="true" /> Mudar setor</>, undefined, { sub: 'setor' })}
          {pausado ? (
            <>
              {itemMenu(<><Play size={15} aria-hidden="true" /> Retomar chamado</>,
                () => void acaoEm(t, 'retomar'), { desativado: t.autorizacao_status === 'pendente' })}
              {aguardandoAprovacao && itemMenu(<><Check size={15} aria-hidden="true" /> Registrar aprovação…</>,
                () => { setMenu(null); void carregarDetalhe(t.id).then(() => setSobre({ tipo: 'aprovacao', decisao: 'aprovado' })); })}
              {aguardandoAprovacao && itemMenu(<><X size={15} aria-hidden="true" /> Registrar reprovação…</>,
                () => { setMenu(null); void carregarDetalhe(t.id).then(() => setSobre({ tipo: 'aprovacao', decisao: 'reprovado' })); })}
            </>
          ) : itemMenu(<><Pause size={15} aria-hidden="true" /> Pausar chamado</>, undefined, { sub: 'pausar' })}
          <div className="my-1 border-t border-gray-100" />
          {itemMenu(<><Check size={15} aria-hidden="true" /> Resolver ticket</>,
            () => { setMenu(null); void carregarDetalhe(t.id).then(() => setSobre({ tipo: 'resolver' })); },
            { desativado: t.etapa === 'resolvidos' })}
        </div>
        {submenu('transferir', outrosAnalistas.length ? outrosAnalistas.map((r) => (
          <React.Fragment key={r.id}>
            {itemMenu(<>{r.nome}{r.id === meuId ? ' (você)' : ''}</>,
              () => void acaoEm(t, 'transferir', { responsavel_id: r.id }), { dentroSubmenu: true })}
          </React.Fragment>
        )) : <p className="px-2.5 py-2 text-sm text-gray-500">Nenhum analista disponível.</p>)}
        {submenu('prioridade', [['alta', 'Alta'], ['normal', 'Média'], ['baixa', 'Baixa']].map(([valor, rotulo]) => (
          <React.Fragment key={valor}>
            {itemMenu(<>{t.urgencia === valor && <Check size={14} aria-hidden="true" />}{rotulo}</>,
              () => void acaoEm(t, 'prioridade', { urgencia: valor }), { desativado: t.urgencia === valor, dentroSubmenu: true })}
          </React.Fragment>
        )))}
        {submenu('etapa', ETAPAS.map((e) => (
          <React.Fragment key={e.id}>
            {itemMenu(<>{t.etapa === e.id && <Check size={14} aria-hidden="true" />}{e.rotulo}</>,
              () => {
                setMenu(null);
                if (e.id === 'aguardando') void carregarDetalhe(t.id).then(() => setSobre({ tipo: 'pausar' }));
                else if (e.id === 'resolvidos') void carregarDetalhe(t.id).then(() => setSobre({ tipo: 'resolver' }));
                else setSobre({ tipo: 'mover', etapa: e.id, ticket: t });
              }, { desativado: t.etapa === e.id, dentroSubmenu: true })}
          </React.Fragment>
        )))}
        {submenu('setor', Object.keys(SETORES).map((setor) => (
          <React.Fragment key={setor}>
            {itemMenu(<>{t.setor === setor && <Check size={14} aria-hidden="true" />}{setor}</>,
              () => void acaoEm(t, 'setor', { setor }), { desativado: t.setor === setor, dentroSubmenu: true })}
          </React.Fragment>
        )))}
        {submenu('pausar', MOTIVOS_PAUSA.map((motivo) => (
          <React.Fragment key={motivo}>
            {itemMenu(motivo,
              () => { setMenu(null); void carregarDetalhe(t.id).then(() => setSobre({ tipo: 'pausar', motivo })); }, { dentroSubmenu: true })}
          </React.Fragment>
        )))}
      </>
    );
  }

  function cartaoTicket(t: any) {
    const prio = prioridadeDe(t);
    return (
      <article
        key={t.id}
        draggable={ponteiroFino()}
        onDragStart={(e) => { e.dataTransfer.setData('text/plain', t.id); e.dataTransfer.effectAllowed = 'move'; }}
        onContextMenu={(e) => { e.preventDefault(); abrirMenu(t, e.clientX, e.clientY); }}
        className="mb-1.5 overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm hover:border-gray-300"
        aria-label={`Ticket ${t.codigo}: ${t.assunto}`}
      >
        <div className="h-[5px]" style={{ background: SETORES[t.setor] || '#999' }} />
        <a
          href={`/tickets/${t.id}?modo=trabalho`}
          title="Clique abre sobreposto · Ctrl+clique abre em outra aba · Botão direito: funções"
          className="block px-2 pb-0.5 pt-1.5 text-inherit no-underline"
          onClick={(e) => {
            if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return;
            e.preventDefault(); void carregarDetalhe(t.id);
          }}
        >
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <span className="rounded px-1.5 py-0.5 text-[11px] font-bold text-white" style={{ background: SETORES[t.setor] || '#666' }}>{t.setor}</span>
            <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-bold ${prio.classe}`}>
              {prio.rotulo === 'Alta' && <Flame size={11} aria-hidden="true" />}{prio.rotulo}
            </span>
            {t.status === 'escalado' && <span className="rounded bg-red-700 px-1.5 py-0.5 text-[11px] font-bold text-white">Escalado</span>}
            <span className="ml-auto text-xs font-bold text-gray-500">{t.codigo}</span>
          </div>
          <h3 className="m-0 text-[13.5px] font-bold leading-snug text-gray-800">{t.assunto}</h3>
          <div className="mt-0.5 grid gap-0 text-[12px] leading-snug text-gray-500">
            <span className="font-semibold text-gray-700">{t.empresa_nome || 'Empresa'}</span>
            <span>Solicitante: {t.solicitante_nome || '—'}{t.parte_sistema ? ` · ${t.parte_sistema}` : ''}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${slaClasse(t)}`}>
              <Clock size={12} aria-hidden="true" />{slaTexto(t)}
            </span>
            <span className="text-xs text-gray-500">{tempoEtapa(t)}</span>
          </div>
        </a>
        <div className="mt-0.5 flex items-center gap-1 border-t border-gray-100 py-0.5 pl-2 pr-1">
          <span className="mr-auto flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[11px] font-semibold">
            {t.responsavel_id ? (
              <>
                <span className="grid h-[22px] w-[22px] flex-none place-items-center rounded-full bg-green-700 text-[9px] font-bold text-white" aria-hidden="true">
                  {iniciais(t.responsavel_nome)}
                </span>
                <span className="truncate">{t.responsavel_nome || 'Responsável'}{t.responsavel_id === meuId ? ' (você)' : ''}</span>
              </>
            ) : (
              <>
                <span className="grid h-[22px] w-[22px] flex-none place-items-center rounded-full border border-dashed border-gray-300 bg-gray-50 text-[9px] font-bold text-gray-500" aria-hidden="true">?</span>
                <span className="text-amber-700">Sem responsável</span>
              </>
            )}
          </span>
          <span className="whitespace-nowrap text-[10.5px] text-gray-500">
            {t.mensagens_qtd ? `${t.mensagens_qtd} mensagem(ns)` : ''}
            {t.mensagens_qtd && t.anexos_qtd ? ' · ' : ''}
            {t.anexos_qtd ? `${t.anexos_qtd} anexo(s)` : ''}
          </span>
          <button type="button" aria-label={`Funções do ticket ${t.codigo}`} title="Funções (ou botão direito no ticket)"
            className="grid h-[30px] w-7 flex-none place-items-center rounded-md text-gray-500 outline-none hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600"
            data-menu-botao="true" onClick={(e) => alternarMenu(t, e.currentTarget)}>
            <MoreVertical size={16} aria-hidden="true" />
          </button>
        </div>
      </article>
    );
  }

  function soltarNaEtapa(etapa: Etapa, ticketId: string) {
    const t = tickets.find((x) => x.id === ticketId);
    if (!t || t.etapa === etapa) return;
    if (etapa === 'aguardando') void carregarDetalhe(t.id).then(() => setSobre({ tipo: 'pausar' }));
    else if (etapa === 'resolvidos') void carregarDetalhe(t.id).then(() => setSobre({ tipo: 'resolver' }));
    else setSobre({ tipo: 'mover', etapa, ticket: t });
  }

  const formularioAbertura = (
    <form ref={formRef} onSubmit={enviarChamado} className={`${classeCartao} mb-3 space-y-3`} aria-label="Abrir chamado">
      <h2 className="text-sm font-bold uppercase tracking-wide text-gray-700">
        {form.tipo === 'acesso' ? 'Solicitar permissão' : 'Abrir chamado de suporte'}
      </h2>
      <p className="text-xs text-gray-500">
        Conte o que aconteceu. Você recebe o número e acompanha tudo por aqui.
        Seu e-mail já está no sistema e é reconhecido automaticamente
        {user?.email ? <>: <b className="text-gray-700">{user.email}</b></> : ''} — não precisa digitar.
      </p>
      <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="Tipo de abertura">
        <button type="button" aria-pressed={form.tipo !== 'acesso'}
          onClick={() => setForm({ ...form, tipo: 'problema', permissao_solicitada: '', gestor_id: '', justificativa: '' })}
          className={`rounded-lg border p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${form.tipo !== 'acesso' ? 'border-green-700 bg-green-50' : 'border-gray-200 bg-white hover:bg-gray-50'}`}>
          <span className="block text-sm font-bold text-gray-800">Chamado técnico / erro / dúvida</span>
          <span className="block text-xs text-gray-500">Não aciona o gestor. Vai direto ao suporte.</span>
        </button>
        <button type="button" aria-pressed={form.tipo === 'acesso'}
          onClick={() => setForm({ ...form, tipo: 'acesso', parte_sistema: 'Usuários e permissões', categoria: 'acesso' })}
          className={`rounded-lg border p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${form.tipo === 'acesso' ? 'border-green-700 bg-green-50' : 'border-gray-200 bg-white hover:bg-gray-50'}`}>
          <span className="block text-sm font-bold text-gray-800">Solicitar permissão / elevação</span>
          <span className="block text-xs text-gray-500">Aciona o gestor: ele aprova ou reprova por e-mail.</span>
        </button>
      </div>
      {form.tipo === 'acesso' ? (
        <p className="rounded-lg border border-purple-200 bg-purple-50 p-2.5 text-sm text-purple-900">
          Ao enviar, o ticket vai para a fila do suporte e um e-mail automático sai para o gestor
          com todos os detalhes e Aprovar / Reprovar, com você em cópia e registro dentro do chamado.
          O chamado fica aguardando o gestor, com o SLA pausado; aprovado, volta para o suporte conceder a permissão.
        </p>
      ) : (
        <p className="rounded-lg border border-green-200 bg-green-50 p-2.5 text-sm text-green-900">
          Sem aprovação do gestor: chamado técnico não envia e-mail ao gestor e não pausa o SLA por
          aprovação. Você e o analista recebem os registros por e-mail.
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-3">
        <CampoParametro label="Parte do sistema">
          <select className={classeCampoParametro} value={form.parte_sistema} onChange={(e) => {
            const parte = e.target.value;
            setForm({ ...form, parte_sistema: parte, categoria: categoriasPorParte[parte][0].valor });
          }}>
            {Object.keys(categoriasPorParte).map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </CampoParametro>
        <CampoParametro label="Tipo">
          <select className={classeCampoParametro} value={form.tipo} onChange={(e) => setForm({ ...form, tipo: e.target.value })}>
            {form.tipo === 'acesso'
              ? <option value="acesso">Solicitação de permissão</option>
              : (<>
                <option value="problema">Erro / problema</option>
                <option value="duvida">Dúvida</option>
                <option value="melhoria">Melhoria</option>
              </>)}
          </select>
        </CampoParametro>
        <CampoParametro label="Categoria">
          <select className={classeCampoParametro} value={form.categoria} onChange={(e) => setForm({ ...form, categoria: e.target.value })}>
            {categoriasPorParte[form.parte_sistema].map((c) => <option key={c.valor} value={c.valor}>{c.rotulo}</option>)}
          </select>
        </CampoParametro>
        <CampoParametro label="Prioridade do chamado">
          <select className={classeCampoParametro} value={form.urgencia} onChange={(e) => setForm({ ...form, urgencia: e.target.value })}>
            <option value="baixa">Baixa</option>
            <option value="normal">Normal</option>
            <option value="alta">Alta — operação parada</option>
          </select>
        </CampoParametro>
        <div className="md:col-span-2">
          <CampoParametro label="Assunto">
            <input className={classeCampoParametro} value={form.assunto} onChange={(e) => setForm({ ...form, assunto: e.target.value })} required />
          </CampoParametro>
        </div>
      </div>
      <CampoParametro label="Descrição">
        <textarea className={classeCampoParametro} rows={4} value={form.descricao}
          onChange={(e) => setForm({ ...form, descricao: e.target.value })} required
          placeholder="O que aconteceu, onde e desde quando. Não envie senha nem chave de acesso." />
      </CampoParametro>
      {form.tipo === 'acesso' && (
        <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p className="text-sm text-amber-900">
            Elevação de permissão só com autorização do gestor por e-mail. Sem a autorização dele, nada muda.
          </p>
          <div className="grid gap-3 md:grid-cols-3">
            <CampoParametro label="Permissão desejada">
              <input className={classeCampoParametro} value={form.permissao_solicitada}
                onChange={(e) => setForm({ ...form, permissao_solicitada: e.target.value })} required />
            </CampoParametro>
            <CampoParametro label="Gestor que aprova (pré-selecionado)">
              <select className={classeCampoParametro} value={form.gestor_id}
                onChange={(e) => setForm({ ...form, gestor_id: e.target.value })} required>
                <option value="">Selecione…</option>
                {gestores.map((g) => <option key={g.id} value={g.id}>{g.nome} ({g.email})</option>)}
              </select>
            </CampoParametro>
            <CampoParametro label="Justificativa">
              <input className={classeCampoParametro} value={form.justificativa}
                onChange={(e) => setForm({ ...form, justificativa: e.target.value })} required />
            </CampoParametro>
          </div>
        </div>
      )}
      <div>
        <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-gray-500" htmlFor="abertura-anexos">
          Anexos (imagens e documentos)
        </label>
        <input id="abertura-anexos" type="file" multiple
          accept="image/png,image/jpeg,image/webp,application/pdf,.doc,.docx,.xls,.xlsx,.txt"
          className={classeCampoParametro} aria-describedby="anexos-ajuda" />
        <p id="anexos-ajuda" className="mt-1 text-xs text-gray-500">
          Imagem (PNG/JPG/WebP), PDF, Word, Excel ou TXT — até 10 MB por arquivo, máximo 5.
        </p>
      </div>
      <div className="flex gap-2">
        <button type="submit" className={classeBotaoPrimario} disabled={enviando}>
          {form.tipo === 'acesso' ? 'Enviar solicitação' : 'Enviar chamado'}
        </button>
        <button type="button" className={classeBotao} onClick={() => setArea('fila')}>Cancelar</button>
      </div>
    </form>
  );

  // Campo de prazo SLA: valor inteiro + unidade (minutos/horas/dias),
  // conversão exata para minutos. Trocar para unidade que não divide o
  // prazo atual não inventa fração nem altera o prazo: o campo abre em
  // branco para digitar o novo valor inteiro naquela unidade.
  function campoPrazoSla(sev: string, campo: 'primeira_resposta_min' | 'resolucao_min', rotulo: string) {
    const chave = `${sev}.${campo}`;
    const minutos = slaDefs[sev]?.[campo];
    const unidade = unidadesSla[chave] || unidadeExataSla(minutos || 60);
    const inteiro = minutos != null ? valorInteiroNaUnidade(minutos, unidade) : null;
    const valor = rascunhosSla[chave] ?? (inteiro != null ? String(inteiro) : '');
    return (
      <CampoParametro label={rotulo}>
        <div className="flex gap-2">
          <input type="number" min="1" step="1" inputMode="numeric" className={classeCampoParametro}
            aria-label={`${rotulo} ${sev}`} value={valor}
            placeholder={minutos != null ? formatarDuracaoSla(minutos) : ''}
            onChange={(e) => {
              setRascunhosSla({ ...rascunhosSla, [chave]: e.target.value });
              const convertido = minutosDeValorUnidade(e.target.value, unidade);
              if (convertido != null) {
                setSlaDefs({ ...slaDefs, [sev]: { ...slaDefs[sev], [campo]: convertido } });
              }
            }}
            onBlur={() => {
              const { [chave]: _descartado, ...resto } = rascunhosSla;
              setRascunhosSla(resto);
              if (minutos != null && valorInteiroNaUnidade(minutos, unidade) == null) {
                setUnidadesSla({ ...unidadesSla, [chave]: unidadeExataSla(minutos) });
              }
            }} />
          <select className={classeCampoParametro} aria-label={`Unidade de ${rotulo.toLowerCase()} ${sev}`}
            value={unidade}
            onChange={(e) => {
              const nova = e.target.value as UnidadeTempoSla;
              setUnidadesSla({ ...unidadesSla, [chave]: nova });
              setRascunhosSla({
                ...rascunhosSla,
                [chave]: minutos != null && valorInteiroNaUnidade(minutos, nova) != null
                  ? String(valorInteiroNaUnidade(minutos, nova))
                  : '',
              });
            }}>
            <option value="minutos">minutos</option>
            <option value="horas">horas</option>
            <option value="dias">dias</option>
          </select>
        </div>
        {minutos != null && <span className="mt-0.5 block text-[11px] text-gray-400">= {formatarDuracaoSla(minutos)}</span>}
      </CampoParametro>
    );
  }

  const definicoesSla = isSuperAdmin && slaDefs && (
    <section className={`${classeCartao} mb-3`} aria-label="Definições de SLA">
      <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-700">Definições administrativas — só super-admin</h2>
      <p className="mb-3 text-xs text-gray-500">1ª resposta e resolução em valor inteiro + unidade (minutos, horas ou dias), sem fração: 4 horas, não 0,17 dia. Valem para tickets novos; aberto mantém a regra com que nasceu. Toda mudança entra na auditoria.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {['S1', 'S2', 'S3', 'S4'].map((sev) => (
          <div key={sev} className="space-y-2 rounded-lg border border-gray-100 p-3">
            <strong className="text-sm">{sev}</strong>
            {campoPrazoSla(sev, 'primeira_resposta_min', '1ª resposta')}
            {campoPrazoSla(sev, 'resolucao_min', 'Resolução')}
          </div>
        ))}
      </div>
      <div className="mt-3 grid gap-3 border-t border-gray-100 pt-3 sm:grid-cols-3">
        <CampoParametro label="Prazo para reabrir (dias)">
          <input type="number" min="0" max="365" step="1" className={classeCampoParametro}
            value={slaDefs.reabertura_prazo_dias ?? 7}
            onChange={(e) => setSlaDefs({ ...slaDefs, reabertura_prazo_dias: Number(e.target.value) })} />
        </CampoParametro>
        <CampoParametro label="Prazo para avaliar (dias)">
          <input type="number" min="0" max="365" step="1" className={classeCampoParametro}
            value={slaDefs.avaliacao_prazo_dias ?? 30}
            onChange={(e) => setSlaDefs({ ...slaDefs, avaliacao_prazo_dias: Number(e.target.value) })} />
        </CampoParametro>
        <CampoParametro label="Reabertura volta para">
          <select className={classeCampoParametro} value={slaDefs.reabertura_destino || 'mesmo_analista'}
            onChange={(e) => setSlaDefs({ ...slaDefs, reabertura_destino: e.target.value })}>
            <option value="mesmo_analista">Mesmo analista</option>
            <option value="fila">Fila geral</option>
          </select>
        </CampoParametro>
      </div>
      <button type="button" className={`${classeBotaoPrimario} mt-3`} onClick={salvarSla} disabled={enviando}>Salvar definições</button>
      <div className="mt-4 overflow-x-auto">
        <h3 className="mb-1 text-sm font-bold text-gray-700">O que significa cada nível?</h3>
        <p className="mb-2 text-xs text-gray-500">S1 a S4 são a gravidade do chamado. <strong>1ª resposta</strong> é o prazo do primeiro retorno ao cliente; <strong>resolução</strong> é o prazo para resolver o problema. Os dois aparecem em números fechados conforme a magnitude (minutos, horas ou dias).</p>
        <table className="w-full min-w-[640px] text-left text-xs text-gray-600">
          <thead>
            <tr className="border-b border-gray-200 text-gray-500">
              <th className="py-1.5 pr-3 font-bold">Nível</th>
              <th className="py-1.5 pr-3 font-bold">Gravidade</th>
              <th className="py-1.5 pr-3 font-bold">Exemplo</th>
              <th className="py-1.5 pr-3 font-bold">1ª resposta</th>
              <th className="py-1.5 font-bold">Resolução</th>
            </tr>
          </thead>
          <tbody>
            {[
              ['S1', 'Crítico', 'Sistema parado, ninguém consegue trabalhar'],
              ['S2', 'Alto', 'Função importante quebrada, operação prejudicada'],
              ['S3', 'Médio', 'Problema contornável ou parte da equipe afetada'],
              ['S4', 'Baixo', 'Dúvida, melhoria ou ajuste sem urgência'],
            ].map(([sev, gravidade, exemplo]) => (
              <tr key={sev} className="border-b border-gray-100">
                <td className="py-1.5 pr-3 font-bold text-gray-700">{sev}</td>
                <td className="py-1.5 pr-3">{gravidade}</td>
                <td className="py-1.5 pr-3">{exemplo}</td>
                <td className="py-1.5 pr-3">{slaDefs[sev]?.primeira_resposta_min != null ? formatarDuracaoSla(slaDefs[sev].primeira_resposta_min) : '—'}</td>
                <td className="py-1.5">{slaDefs[sev]?.resolucao_min != null ? formatarDuracaoSla(slaDefs[sev].resolucao_min) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );

  function renderFila() {
    return (
      <>
        <div className="mb-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3 xl:grid-cols-6" role="group" aria-label="Balões de SLA e fila">
          <button type="button" aria-pressed={!balao}
            onClick={() => {
              setBalao(''); setSetorFiltro(''); setPrioridadeFiltro(''); setResponsavelFiltro(''); setBusca('');
            }}
            className={`flex min-h-[72px] flex-col items-start gap-0.5 rounded-lg border border-gray-200 bg-white px-2.5 pb-2 pt-1.5 text-left shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${!balao ? 'outline outline-[3px] -outline-offset-1 outline-green-700' : ''}`}>
            <span className="text-[11px] font-bold uppercase leading-tight tracking-wide text-gray-500">Ver todos os tickets</span>
            <span className="text-[11.5px] leading-tight text-gray-500">sem filtro de balão</span>
            <span className="mt-auto pt-0.5 text-2xl font-extrabold leading-none text-green-800">{tickets.length}</span>
          </button>
          {baloes.map((b) => (
            <button key={b.chave} type="button" aria-pressed={balao === b.chave}
              onClick={() => setBalao(balao === b.chave ? '' : b.chave)}
              className={`flex min-h-[72px] flex-col items-start gap-0.5 rounded-lg border border-gray-200 bg-white px-2.5 pb-2 pt-1.5 text-left shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${b.classe} ${balao === b.chave ? 'outline outline-[3px] -outline-offset-1 outline-green-700' : ''}`}>
              <span className="text-[11px] font-bold uppercase leading-tight tracking-wide text-gray-500">{b.rotulo}</span>
              <span className="text-[11.5px] leading-tight text-gray-500">{b.dica}</span>
              <span className={`mt-auto pt-0.5 text-2xl font-extrabold leading-none ${b.chave === 'vencido' ? 'text-red-700' : b.chave === 'vencendo' || b.chave === 'semresp' ? 'text-amber-700' : 'text-green-800'}`}>
                {b.numero}
              </span>
            </button>
          ))}
        </div>
        <div className={`${classeCartao} mb-1.5 flex flex-wrap items-center gap-1.5 !p-1.5`} role="search">
          <label className="relative flex-[1_1_220px]">
            <Search size={16} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden="true" />
            <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar ticket…" aria-label="Buscar tickets"
              className={`${classeCampo} !pl-9`} />
          </label>
          <select aria-label="Filtrar por prioridade" className={`${classeCampo} !w-auto`} value={prioridadeFiltro}
            onChange={(e) => setPrioridadeFiltro(e.target.value)}>
            <option value="">Todas as prioridades</option><option>Alta</option><option>Média</option><option>Baixa</option>
          </select>
          {podeVerEquipe && (() => {
            const opcoesResp = [
              { id: '', nome: 'Todos os responsáveis' },
              { id: '__none', nome: 'Sem responsável' },
              ...responsaveis.map((r) => ({ id: r.id, nome: `${r.nome}${r.id === meuId ? ' (você)' : ''}` })),
            ];
            const normalizar = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
            const termo = normalizar(responsavelTexto.trim());
            const filtradas = termo && !opcoesResp.some((o) => normalizar(o.nome) === termo)
              ? opcoesResp.filter((o) => normalizar(o.nome).includes(termo))
              : opcoesResp;
            const selecionarResp = (opcao: { id: string; nome: string }) => {
              setResponsavelFiltro(opcao.id);
              setResponsavelTexto(opcao.id ? opcao.nome : '');
              setBalao('');
              setResponsavelAberto(false);
            };
            return (
              <div className="relative">
                <input type="text" role="combobox" aria-expanded={responsavelAberto}
                  aria-controls="lista-responsaveis" aria-autocomplete="list"
                  aria-activedescendant={responsavelAberto && filtradas[responsavelIndice]
                    ? `responsavel-opcao-${responsavelIndice}` : undefined}
                  aria-label="Filtrar por responsável" placeholder="Todos os responsáveis"
                  className={`${classeCampo} !w-56 !pr-8`} value={responsavelTexto}
                  onFocus={(e) => { setResponsavelAberto(true); setResponsavelIndice(0); e.target.select(); }}
                  onChange={(e) => { setResponsavelTexto(e.target.value); setResponsavelAberto(true); setResponsavelIndice(0); }}
                  onBlur={() => {
                    setResponsavelAberto(false);
                    const atual = opcoesResp.find((o) => o.id === responsavelFiltro);
                    setResponsavelTexto(responsavelFiltro && atual ? atual.nome : '');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      setResponsavelAberto(true);
                      setResponsavelIndice((i) => {
                        const total = filtradas.length;
                        if (!total) return 0;
                        return e.key === 'ArrowDown' ? (i + 1) % total : (i - 1 + total) % total;
                      });
                    } else if (e.key === 'Enter' && responsavelAberto && filtradas[responsavelIndice]) {
                      e.preventDefault();
                      selecionarResp(filtradas[responsavelIndice]);
                    } else if (e.key === 'Escape') {
                      setResponsavelAberto(false);
                    }
                  }} />
                {(responsavelFiltro || responsavelTexto) && (
                  <button type="button" aria-label="Limpar filtro de responsável"
                    className="absolute right-1 top-1/2 inline-flex min-h-8 min-w-8 -translate-y-1/2 items-center justify-center rounded text-gray-400 outline-none hover:text-gray-700 focus-visible:ring-2 focus-visible:ring-green-600"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => { setResponsavelFiltro(''); setResponsavelTexto(''); setBalao(''); setResponsavelAberto(false); }}>
                    <X size={15} aria-hidden="true" />
                  </button>
                )}
                {responsavelAberto && (
                  <ul id="lista-responsaveis" role="listbox" aria-label="Responsáveis"
                    className="absolute left-0 top-full z-40 mt-1 max-h-64 w-64 overflow-y-auto rounded-md border border-gray-200 bg-white py-1 shadow-lg">
                    {filtradas.length ? filtradas.map((opcao, i) => (
                      <li key={opcao.id || 'todos'} id={`responsavel-opcao-${i}`} role="option"
                        aria-selected={responsavelFiltro === opcao.id}
                        className={`cursor-pointer px-3 py-2 text-sm text-gray-800 ${i === responsavelIndice ? 'bg-green-50' : ''} ${responsavelFiltro === opcao.id ? 'font-bold' : ''}`}
                        onMouseDown={(e) => { e.preventDefault(); selecionarResp(opcao); }}
                        onMouseEnter={() => setResponsavelIndice(i)}>
                        {opcao.nome}
                      </li>
                    )) : (
                      <li className="px-3 py-2 text-sm text-gray-500">Nenhum responsável com esse nome.</li>
                    )}
                  </ul>
                )}
              </div>
            );
          })()}
          <div className="inline-flex overflow-hidden rounded-md border border-gray-200 bg-white" role="group" aria-label="Modo de visualização">
            <button type="button" aria-pressed={visao === 'baloes'} onClick={() => setVisao('baloes')}
              className={`inline-flex min-h-10 items-center gap-1.5 px-3.5 text-sm font-bold outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${visao === 'baloes' ? 'bg-green-700 text-white' : 'text-gray-500'}`}>
              <LayoutGrid size={15} aria-hidden="true" /> Balões
            </button>
            <button type="button" aria-pressed={visao === 'lista'} onClick={() => setVisao('lista')}
              className={`inline-flex min-h-10 items-center gap-1.5 px-3.5 text-sm font-bold outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${visao === 'lista' ? 'bg-green-700 text-white' : 'text-gray-500'}`}>
              <List size={15} aria-hidden="true" /> Lista
            </button>
          </div>
        </div>
        <div className="mb-1 flex flex-wrap gap-1.5" aria-label="Filtrar por setor">
          <button type="button" aria-pressed={!setorFiltro} onClick={() => setSetorFiltro('')}
            className={`inline-flex min-h-[34px] items-center gap-2 rounded-full border-[1.5px] px-3 text-[13px] font-bold outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${!setorFiltro ? 'border-green-700 bg-green-50 shadow-[inset_0_0_0_1px_#17453a]' : 'border-gray-200 bg-white'}`}>
            Todos os setores <span className="font-extrabold text-gray-500">{tickets.length}</span>
          </button>
          {Object.entries(SETORES).map(([setor, cor]) => (
            <button key={setor} type="button" aria-pressed={setorFiltro === setor}
              onClick={() => setSetorFiltro(setorFiltro === setor ? '' : setor)}
              className={`inline-flex min-h-[34px] items-center gap-2 rounded-full border-[1.5px] px-3 text-[13px] font-bold outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${setorFiltro === setor ? 'border-green-700 bg-green-50 shadow-[inset_0_0_0_1px_#17453a]' : 'border-gray-200 bg-white'}`}>
              <span className="h-2.5 w-2.5 flex-none rounded-[3px]" style={{ background: cor }} aria-hidden="true" />
              {setor} <span className="font-extrabold text-gray-500">{tickets.filter((t) => t.setor === setor).length}</span>
            </button>
          ))}
        </div>
        <p className="mb-1.5 mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-gray-500">
          <span><b className="text-gray-700">Clique</b> no ticket abre o chamado sobreposto.</span>
          <span><kbd className="rounded border border-gray-200 bg-white px-1 font-bold">Ctrl</kbd>+clique abre em <b className="text-gray-700">outra aba</b>, sem a sidebar.</span>
          <span><b className="text-gray-700">Botão direito</b> ou três pontinhos: funções do ticket.</span>
          <span><b className="text-gray-700">Arraste</b> para outra seção e explique o porquê na observação.</span>
          <span><b className="text-gray-700">E-mail só dentro do chamado.</b></span>
        </p>
        {visiveis.length === 0 ? (
          <div className={`${classeCartao} p-8 text-center`}>
            <TicketIcon className="mx-auto mb-2 text-green-700" size={22} aria-hidden="true" />
            <p className="text-sm text-gray-500">Nenhum ticket encontrado com esses filtros.</p>
          </div>
        ) : visao === 'baloes' ? (
          <div className="grid items-start gap-2 md:grid-cols-2 lg:grid-cols-4" aria-label="Colunas de tickets por etapa">
            {ETAPAS.map((etapa) => {
              const itens = visiveis.filter((t) => t.etapa === etapa.id);
              const abertos = itens.filter((t) => !t.sla?.pausado && t.sla?.restante_min !== null && t.sla?.restante_min !== undefined);
              const maisCurto = abertos.length
                ? abertos.slice().sort((a, b) => (a.sla.restante_min ?? 0) - (b.sla.restante_min ?? 0))[0] : null;
              return (
                <section key={etapa.id} aria-label={etapa.rotulo}
                  onDragOver={(e) => { e.preventDefault(); setArrastandoSobre(etapa.id); }}
                  onDragLeave={() => setArrastandoSobre('')}
                  onDrop={(e) => {
                    e.preventDefault(); setArrastandoSobre('');
                    soltarNaEtapa(etapa.id, e.dataTransfer.getData('text/plain'));
                  }}
                  className={`min-w-0 self-start rounded-lg border border-gray-200 bg-white/60 p-1.5 ${arrastandoSobre === etapa.id ? 'outline outline-2 -outline-offset-4 outline-dashed outline-green-700' : ''}`}>
                  <header className="mb-1.5 border-b-[3px] border-[var(--tema-sidebar-ativo,#17453a)] px-0.5 pb-1">
                    <h2 className="m-0 flex items-center gap-1.5 text-sm font-extrabold leading-tight text-[var(--tema-sidebar-ativo,#17453a)]">
                      {etapa.rotulo}
                      <span className="rounded-full bg-[var(--tema-sidebar-ativo,#17453a)] px-2 py-px text-xs font-extrabold text-white">{itens.length}</span>
                    </h2>
                    <div className="mt-0.5 text-[11.5px] leading-tight text-gray-500">
                      {etapa.id === 'resolvidos'
                        ? `${itens.length} resolvido(s)`
                        : `${itens.length} ticket(s)${maisCurto ? ` · SLA mais curto: ${slaTexto(maisCurto).replace('SLA: ', '')}` : ''}`}
                    </div>
                  </header>
                  {itens.length ? itens.map(cartaoTicket) : (
                    <div className="rounded-lg border-[1.5px] border-dashed border-gray-200 bg-white/60 px-2 py-3 text-center text-[12.5px] text-gray-500">
                      Nenhum ticket nesta etapa com os filtros atuais.<br />Arraste um ticket para cá.
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm" aria-label="Tickets em lista">
            <div className="hidden grid-cols-[132px_minmax(0,1.9fr)_minmax(0,1.05fr)_132px_138px_36px] items-center gap-2 border-b border-gray-200 bg-gray-50 px-2.5 py-1.5 text-[11.5px] font-bold uppercase tracking-wide text-gray-500 lg:grid">
              <span>Setor</span><span>Ticket</span><span>Empresa / Solicitante</span>
              <span>Prioridade · SLA</span><span>Responsável</span><span aria-hidden="true" />
            </div>
            {visiveis.slice().sort((a, b) => (a.sla?.restante_min ?? 1e9) - (b.sla?.restante_min ?? 1e9)).map((t) => {
              const prio = prioridadeDe(t);
              return (
                <div key={t.id}
                  onContextMenu={(e) => { e.preventDefault(); abrirMenu(t, e.clientX, e.clientY); }}
                  className="relative grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-0.5 border-b border-gray-100 px-2 py-1.5 last:border-0 hover:bg-gray-50 lg:grid-cols-[132px_minmax(0,1.9fr)_minmax(0,1.05fr)_132px_138px_36px] lg:px-2.5">
                  <div className="border-l-[5px] pl-2" style={{ borderColor: SETORES[t.setor] || '#999' }}>
                    <span className="whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-bold text-white" style={{ background: SETORES[t.setor] || '#666' }}>{t.setor}</span>
                    <div className="mt-px text-[11.5px] leading-tight text-gray-500">{etapaRotulo(t.etapa)}</div>
                  </div>
                  <div className="min-w-0">
                    <a href={`/tickets/${t.id}?modo=trabalho`}
                      title="Clique abre sobreposto · Ctrl+clique abre em outra aba · Botão direito: funções"
                      className="block truncate text-[13.5px] font-bold leading-tight text-gray-800 hover:underline"
                      onClick={(e) => {
                        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return;
                        e.preventDefault(); void carregarDetalhe(t.id);
                      }}>
                      {t.codigo} — {t.assunto}
                    </a>
                    <div className="truncate text-[11.5px] leading-tight text-gray-500">
                      {tempoEtapa(t)}{t.parte_sistema ? ` · via ${t.parte_sistema}` : ''}
                      {t.status === 'escalado' && <b className="text-red-700"> · Escalado</b>}
                      {t.mensagens_qtd ? ` · ${t.mensagens_qtd} mensagem(ns)` : ''}
                      {t.anexos_qtd ? ` · ${t.anexos_qtd} anexo(s)` : ''}
                    </div>
                  </div>
                  <div className="hidden min-w-0 lg:block">
                    <b className="block truncate text-[13px] text-gray-800">{t.empresa_nome || 'Empresa'}</b>
                    <div className="truncate text-[11.5px] leading-tight text-gray-500">{t.solicitante_nome || '—'}</div>
                  </div>
                  <div className="hidden lg:block">
                    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-bold ${prio.classe}`}>
                      {prio.rotulo === 'Alta' && <Flame size={11} aria-hidden="true" />}{prio.rotulo}
                    </span>
                    <div className="mt-0.5">
                      <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-1.5 py-px text-[11px] font-bold ${slaClasse(t)}`} title={slaTexto(t)}>
                        <Clock size={11} aria-hidden="true" />{t.sla?.pausado && t.etapa !== 'resolvidos' ? 'Pausado' : slaTexto(t).replace('SLA: ', '')}
                      </span>
                    </div>
                  </div>
                  <div className="hidden lg:block">
                    <span className="flex items-center gap-1.5 whitespace-nowrap text-[11px] font-semibold">
                      {t.responsavel_id ? (
                        <>
                          <span className="grid h-[22px] w-[22px] flex-none place-items-center rounded-full bg-green-700 text-[9px] font-bold text-white" aria-hidden="true">{iniciais(t.responsavel_nome)}</span>
                          <span className="truncate">{t.responsavel_nome || 'Responsável'}{t.responsavel_id === meuId ? ' (você)' : ''}</span>
                        </>
                      ) : <span className="text-amber-700">Sem responsável</span>}
                    </span>
                  </div>
                  <button type="button" aria-label={`Funções do ticket ${t.codigo}`} title="Funções (ou botão direito)"
                    className="grid h-8 w-8 place-items-center justify-self-end rounded-md text-gray-500 outline-none hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600"
                    data-menu-botao="true" onClick={(e) => alternarMenu(t, e.currentTarget)}>
                    <MoreVertical size={16} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </>
    );
  }

  function meta(rotulo: string, valor: React.ReactNode) {
    return (
      <div className="rounded-md border border-gray-200 bg-white px-2 py-1">
        <div className="text-[10px] font-bold uppercase tracking-wide text-gray-500">{rotulo}</div>
        <div className="break-words text-[12.5px] font-semibold leading-snug text-gray-800">{valor}</div>
      </div>
    );
  }

  function renderDetalhe() {
    const t = detalhe;
    if (!t) return null;
    const prio = prioridadeDe(t);
    const pausa = t.contexto?.pausa;
    const permPendente = t.tipo === 'acesso' && t.autorizacao_status === 'pendente';
    const permAprovada = t.tipo === 'acesso' && t.autorizacao_status === 'autorizada';
    const permRecusada = t.tipo === 'acesso' && t.autorizacao_status === 'recusada';
    const linhaTempo = [
      ...(t.mensagens || []).map((m: any) => ({ ...m, _tipo: 'mensagem' })),
      ...(t.eventos || []).map((e: any) => ({ ...e, _tipo: 'evento' })),
    ].sort((a, b) => String(a.criado_em).localeCompare(String(b.criado_em)));
    const rotuloEvento: Record<string, string> = {
      criado: 'Chamado criado', assumir: 'Assumido', transferir: 'Transferido',
      escalar: 'Escalado', pausar: 'Pausado', retomar: 'Retomado',
      aprovacao_pausa: 'Decisão da pausa registrada', resolver: 'Resolvido',
      reabrir: 'Reaberto', mover: 'Movido de etapa', prioridade: 'Prioridade alterada',
      setor: 'Setor alterado', agendar: 'Agendamento criado',
      cancelar_agendamento: 'Agendamento cancelado', email_analista: 'E-mail do analista',
      anexo_adicionado: 'Anexo adicionado', anexo_falhou: 'Anexo falhou',
      assumido_super_admin: 'Assumido pela administração',
      autorizacao_autorizada: 'Gestor autorizou', autorizacao_recusada: 'Gestor recusou',
      mensagem: 'Mensagem', nota_interna: 'Nota interna',
      feedback_registrado: 'Avaliação registrada', feedback_validado: 'Avaliação validada',
    };
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="border-b border-gray-200 bg-white px-3 pb-2 pt-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded px-1.5 py-0.5 text-[11px] font-bold text-white" style={{ background: SETORES[t.setor] || '#666' }}>{t.setor}</span>
            <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-bold ${prio.classe}`}>
              {prio.rotulo === 'Alta' && <Flame size={11} aria-hidden="true" />}{prio.rotulo}
            </span>
            {t.status === 'escalado' && <span className="rounded bg-red-700 px-1.5 py-0.5 text-[11px] font-bold text-white">Escalado</span>}
            <span className="ml-auto text-xs font-bold text-gray-500">{t.codigo}</span>
            <span className="rounded-full border border-green-300 bg-green-50 px-2 py-0.5 text-[11px] font-bold text-green-800">
              Status: {statusRotulo[t.status] || etapaRotulo(t.etapa)}
            </span>
            {!ehFila && (
              <span className="rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-[11px] font-semibold text-gray-700">
                {t.responsavel?.nome ? `Analista responsável: ${t.responsavel.nome}` : 'Aguardando analista responsável'}
              </span>
            )}
            {(
              <button type="button" aria-label="Fechar chamado" onClick={fecharDetalhe}
                className="grid h-8 w-8 place-items-center rounded-md text-gray-500 outline-none hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600">
                <X size={17} aria-hidden="true" />
              </button>
            )}
          </div>
          <h2 className="mb-0.5 mt-1 text-[17px] font-bold leading-tight text-gray-800">{t.assunto}</h2>
          <p className="whitespace-pre-wrap text-[12.5px] leading-snug text-gray-500">{t.descricao}</p>
          {ehFila && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button type="button" className={classeBotaoPequeno} onClick={() => setSobre({ tipo: 'email' })}>
                <Mail size={14} aria-hidden="true" /> Enviar e-mail
              </button>
              {podeAtribuir && (
              <button type="button" className={classeBotaoPequeno} onClick={() => setSobre({ tipo: 'transferir' })}>
                <ArrowLeftRight size={14} aria-hidden="true" /> Transferir
              </button>
              )}
              <button type="button" className={classeBotaoPequeno} onClick={() => setSobre({ tipo: 'agendamento' })}>
                <CalendarDays size={14} aria-hidden="true" /> Agendamento
              </button>
              {t.etapa === 'aguardando' ? (
                <button type="button" className={classeBotaoPequeno} disabled={enviando || permPendente}
                  title={permPendente ? 'Aguardando a decisão do gestor pelo e-mail' : undefined}
                  onClick={() => void acaoEm(t, 'retomar')}>
                  <Play size={14} aria-hidden="true" /> Retomar
                </button>
              ) : (
                <button type="button" className={classeBotaoPequeno} disabled={t.etapa === 'resolvidos'}
                  onClick={() => setSobre({ tipo: 'pausar' })}>
                  <Pause size={14} aria-hidden="true" /> Pausar
                </button>
              )}
              {(t.contato?.whatsapp_disponivel ?? Boolean(t.contato?.whatsapp)) ? (<>
                <a href={`/conversas?ticket=${t.id}`} className={classeBotaoPequeno} title="Abrir Conversas vinculada a este chamado">
                  <MessageSquare size={14} aria-hidden="true" /> WhatsApp
                </a>
                {t.contato?.whatsapp && (
                  <a href={t.contato.whatsapp} target="_blank" rel="noreferrer" className={classeBotaoPequeno} title="Abrir WhatsApp externo (fallback)">
                    <ExternalLink size={14} aria-hidden="true" /> Externo
                  </a>
                )}
              </>) : (
                <button type="button" className={classeBotaoPequeno} disabled
                  aria-label="WhatsApp indisponível: solicitante sem telefone válido"
                  title="Solicitante sem telefone válido cadastrado. Peça o WhatsApp por e-mail ou Teams e atualize o cadastro.">
                  <MessageSquare size={14} aria-hidden="true" /> WhatsApp (sem telefone)
                </button>
              )}
              {t.contato?.teams && (
                <a href={t.contato.teams} target="_blank" rel="noreferrer" className={classeBotaoPequeno}>
                  <Users size={14} aria-hidden="true" /> Teams
                </a>
              )}
              <button type="button" className={classeBotaoPequeno} disabled={enviando || !podeAssumir(t)}
                title={!podeAssumir(t) ? 'Ticket de outro analista não pode ser assumido por si' : undefined}
                onClick={() => void assumir(t)}>
                <UserRound size={14} aria-hidden="true" /> Atribuir a mim
              </button>
              {!emTrabalho && (
                <a href={`/tickets/${t.id}?modo=trabalho`} target="_blank" rel="noreferrer" className={classeBotaoPequeno}>
                  <ExternalLink size={14} aria-hidden="true" /> Outra aba
                </a>
              )}
              <button type="button" className={classeBotaoPequeno} disabled={t.etapa === 'resolvidos'}
                onClick={() => setSobre({ tipo: 'resolver' })}>
                <Check size={14} aria-hidden="true" /> Resolver
              </button>
            </div>
          )}
          {ehFila && ehDeOutro(t) && (
            <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[13px] text-amber-900">
              Este chamado é de <b>{t.responsavel?.nome || 'outro analista'}</b> — você <b>não pode assumi-lo</b>,
              mas pode <b>transferi-lo</b> para outro analista pelo botão “Transferir”.
            </p>
          )}
        </div>
        <div ref={detalheScrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4 pt-2">
          {t.tipo === 'acesso' && (
            <section className="mb-2 rounded-lg border border-purple-200 bg-purple-50 px-2.5 py-2 text-[12.5px]" aria-label="Fluxo de aprovação de permissão">
              <div className="flex flex-wrap items-center gap-2 font-bold text-gray-800">
                <KeyRound size={15} aria-hidden="true" />
                Fluxo de aprovação de permissão — {t.permissao_solicitada}
                <span className={`ml-auto rounded-full border px-2 py-0.5 text-[11px] font-bold ${permAprovada ? 'border-green-300 bg-green-50 text-green-800' : permRecusada ? 'border-red-300 bg-red-50 text-red-700' : 'border-amber-300 bg-amber-50 text-amber-800'}`}>
                  {permPendente ? 'Aguardando o gestor' : permAprovada ? 'Aprovado pelo gestor' : 'Reprovado pelo gestor'}
                </span>
              </div>
              <div className="my-1.5 flex flex-wrap items-center gap-1">
                {['1 · Usuário solicita', '2 · Ticket ao suporte', '3 · E-mail automático ao gestor', '4 · Aprovação do gestor', '5 · Suporte concede e avisa'].map((passo, i) => {
                  const feito = i < 3 || (i === 3 && !permPendente) || (i === 4 && t.etapa === 'resolvidos');
                  const atual = (i === 3 && permPendente) || (i === 4 && permAprovada && t.etapa !== 'resolvidos');
                  return (
                    <React.Fragment key={passo}>
                      {i > 0 && <span className="text-[11px] font-bold text-purple-400" aria-hidden="true">→</span>}
                      <span className={`rounded-full border px-2 py-0.5 text-[11.5px] font-semibold ${feito ? 'border-green-300 bg-green-50 text-green-800' : atual ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-purple-200 bg-white text-gray-500'}`}>
                        {passo}
                      </span>
                    </React.Fragment>
                  );
                })}
              </div>
              <p className="m-0 text-gray-600">
                {permPendente
                  ? 'O e-mail automático com Aprovar / Reprovar já foi disparado ao solicitar. Chamado aguardando o gestor, SLA pausado: aprovado, volta para a fila do suporte conceder; reprovado, o suporte comunica o solicitante.'
                  : permAprovada
                    ? 'O gestor aprovou pelo e-mail. O suporte concede a permissão e avisa o solicitante aqui no chamado.'
                    : 'O gestor reprovou pelo e-mail. Nenhuma permissão foi alterada; o suporte comunica o solicitante.'}
                {t.justificativa ? ` Justificativa: ${t.justificativa}` : ''}
              </p>
            </section>
          )}
          {t.etapa === 'aguardando' && !permPendente && (
            <section className="mb-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-[13px]" aria-label="Chamado pausado">
              <div className="flex flex-wrap items-center gap-2 font-bold text-amber-900">
                <Pause size={14} aria-hidden="true" />
                Chamado pausado — {pausa?.motivo || statusRotulo[t.status]}
                {pausa?.aprovador ? ` · quem aprova/responde: ${pausa.aprovador}` : ''}
                {pausa?.previsao ? ` · previsão de retorno: ${pausa.previsao.split('-').reverse().join('/')}` : ''}
              </div>
              {pausa?.detalhe && <p className="mb-0 mt-1 text-gray-600">{pausa.detalhe}</p>}
              <p className="mb-0 mt-1 text-gray-600">O SLA fica pausado enquanto aguarda. Ao retomar, o chamado volta para o atendimento e o SLA volta a contar.</p>
              {ehFila && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {pausa?.motivo === 'Aguardando aprovação' && (
                    <>
                      <button type="button" className={classeBotaoPequeno} onClick={() => setSobre({ tipo: 'aprovacao', decisao: 'aprovado' })}>
                        <Check size={14} aria-hidden="true" /> Registrar aprovação
                      </button>
                      <button type="button" className={classeBotaoPequeno} onClick={() => setSobre({ tipo: 'aprovacao', decisao: 'reprovado' })}>
                        <X size={14} aria-hidden="true" /> Registrar reprovação
                      </button>
                    </>
                  )}
                  <button type="button" className={classeBotaoPequeno} disabled={enviando} onClick={() => void acaoEm(t, 'retomar')}>
                    <Play size={14} aria-hidden="true" /> Retomar chamado
                  </button>
                  <button type="button" className={classeBotaoPequeno} onClick={() => setSobre({ tipo: 'pausar', motivo: pausa?.motivo })}>
                    Alterar motivo da pausa
                  </button>
                </div>
              )}
            </section>
          )}
          <div className="mb-2 grid grid-cols-2 gap-1.5 md:grid-cols-4">
            {meta('Empresa', t.empresa?.nome || t.empresa_nome || '—')}
            {meta('Solicitante', `${t.solicitante?.nome || '—'}${t.solicitante?.tipo ? ` · ${t.solicitante.tipo}` : ''}`)}
            {meta('E-mail do solicitante', ehFila ? (t.solicitante?.email || '—') : '—')}
            {meta('Responsável', t.responsavel ? `${t.responsavel.nome}${t.responsavel_id === meuId ? ' (você)' : ''}` : 'Sem responsável')}
            {meta('SLA', slaTexto(t).replace('SLA: ', ''))}
            {meta('Etapa / tempo', `${etapaRotulo(t.etapa)} · ${tempoEtapa(t)}`)}
            {meta('Agendamento', agendamentoTexto(t))}
            {meta('Canal / anexos', `${t.parte_sistema || 'Painel'} · ${(t.anexos || []).length} anexo(s)`)}
          </div>
          {t.encerramento?.encerrado && (
            <section className="mb-2 rounded-lg border border-green-200 bg-green-50 px-2.5 py-2 text-[13px]" aria-label="Chamado encerrado">
              <div className="flex flex-wrap items-center gap-2 font-bold text-green-900">
                <Check size={14} aria-hidden="true" /> Chamado {statusRotulo[t.status]?.toLowerCase()}
                {t.encerramento.base_encerramento ? ` em ${new Date(t.encerramento.base_encerramento).toLocaleString('pt-BR')}` : ''}
                {Number(t.reaberturas_qtd || 0) > 0 ? ` · reaberto ${t.reaberturas_qtd}x` : ''}
              </div>
              {t.resolucao && <p className="mb-0 mt-1 whitespace-pre-wrap text-gray-700"><b>Resolução:</b> {t.resolucao}</p>}
              <p className="mb-0 mt-1 text-gray-600">
                Histórico completo abaixo: conversa, anexos, responsáveis, prazos e eventos.
                {t.encerramento.reabrir_ate ? ` Reabertura até ${new Date(t.encerramento.reabrir_ate).toLocaleDateString('pt-BR')}.` : ''}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button type="button" className={classeBotaoPequeno} disabled={enviando || (!ehFila && !t.encerramento.pode_reabrir)}
                  title={!ehFila && !t.encerramento.pode_reabrir ? 'Prazo de reabertura encerrado' : undefined}
                  onClick={() => setSobre({ tipo: 'reabrir' })}>
                  Reabrir chamado
                </button>
              </div>
              {!ehFila && t.solicitante_id === meuId && !t.feedback && t.encerramento.pode_avaliar && (
                <FormularioSatisfacao ticket={t} />
              )}
              {t.feedback && (
                <p className="mb-0 mt-2 text-gray-700">
                  <b>Avaliação registrada:</b> analista {t.feedback.nota_analista ?? '—'}/5 · sistema {t.feedback.nota_sistema ?? '—'}/5
                  {typeof t.feedback.resolveu === 'boolean' ? ` · ${t.feedback.resolveu ? 'resolveu' : 'não resolveu'}` : ''}
                  {t.feedback.status ? ` · ${t.feedback.status === 'pendente' ? 'aguardando validação' : t.feedback.status}` : ''}
                </p>
              )}
            </section>
          )}
          <section className={`${classeCartao} mb-2`} aria-label="Anexos do chamado">
            <h3 className="mb-1.5 flex items-center gap-2 text-sm font-bold text-gray-800">
              <Paperclip size={15} aria-hidden="true" /> Anexos do chamado
            </h3>
            <div className="flex flex-wrap items-center gap-1.5">
              <label className={`${classeBotaoPequeno} cursor-pointer`}>
                <ImageIcon size={14} aria-hidden="true" /> Adicionar imagens
                <input type="file" multiple accept="image/png,image/jpeg,image/webp" className="sr-only"
                  aria-label="Adicionar imagens" onChange={(e) => { void adicionarAnexos(e.target.files); e.target.value = ''; }} />
              </label>
              <label className={`${classeBotaoPequeno} cursor-pointer`}>
                <FileText size={14} aria-hidden="true" /> Adicionar documentos
                <input type="file" multiple accept=".pdf,.doc,.docx,.xls,.xlsx,.txt" className="sr-only"
                  aria-label="Adicionar documentos" onChange={(e) => { void adicionarAnexos(e.target.files); e.target.value = ''; }} />
              </label>
              <span className="text-[13px] text-gray-500">Ficam registrados no chamado, sem sair dele.</span>
            </div>
            {(t.anexos || []).length ? (
              <ul className="mt-2 grid gap-1.5">
                {t.anexos.map((a: any) => (
                  <li key={a.id} className="flex items-center gap-2 rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-[13.5px]">
                    {String(a.mimetype || '').startsWith('image/')
                      ? <ImageIcon size={16} aria-hidden="true" /> : <FileText size={16} aria-hidden="true" />}
                    <span className="min-w-0 break-all font-semibold">{a.nome}</span>
                    <span className="whitespace-nowrap text-[12.5px] text-gray-500">
                      {a.tamanho ? `${Math.max(1, Math.round(a.tamanho / 1024))} KB` : ''}
                    </span>
                    <button type="button" className={`${classeBotaoPequeno} ml-auto`} onClick={() => void baixarAnexo(a)}>
                      Abrir
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="mb-0 mt-2 text-[13px] text-gray-500">Nenhum anexo neste chamado ainda.</p>}
          </section>
          {t.contexto?.agendamento && (
            <section className={`${classeCartao} mb-2`} aria-label="Agendamento">
              <h3 className="mb-1.5 flex items-center gap-2 text-sm font-bold text-gray-800">
                <CalendarDays size={15} aria-hidden="true" /> Agendamento
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold">{agendamentoTexto(t)}</span>
                <span className="text-[13px] text-gray-500">
                  Lembrete: {t.contexto.agendamento.lembrete || 'Sem lembrete'}
                  {t.contexto.agendamento.observacao ? ` · ${t.contexto.agendamento.observacao}` : ''}
                </span>
                {ehFila && (
                  <span className="ml-auto flex flex-wrap gap-1.5">
                    <button type="button" className={classeBotaoPequeno} onClick={() => setSobre({ tipo: 'agendamento' })}>Reagendar</button>
                    <button type="button" className={`${classeBotaoPequeno} !text-red-700`} disabled={enviando}
                      onClick={() => void acaoEm(t, 'cancelar_agendamento', { motivo: agendamentoTexto(t) })}>
                      Cancelar agendamento
                    </button>
                  </span>
                )}
              </div>
            </section>
          )}
          <section className={`${classeCartao} mb-2`} aria-label="Conversa e linha do tempo">
            <h3 className="mb-1 flex items-center gap-2 text-sm font-bold text-gray-800">
              <MessageSquare size={15} aria-hidden="true" /> Conversa e linha do tempo
            </h3>
            <ol className="grid">
              {linhaTempo.map((item: any) => (
                <li key={`${item._tipo}-${item.id}`} className="grid grid-cols-[28px_1fr] gap-2 border-b border-gray-100 py-1.5 last:border-0">
                  <span className={`grid h-7 w-7 place-items-center rounded-full ${item.visibilidade === 'interna' ? 'bg-amber-50 text-amber-800' : 'bg-green-50 text-green-800'}`} aria-hidden="true">
                    {item._tipo === 'evento' ? <Clock size={13} /> : item.visibilidade === 'interna' ? <FileText size={13} /> : <MessageSquare size={13} />}
                  </span>
                  <div className="min-w-0">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-gray-500">
                      {item._tipo === 'mensagem'
                        ? (item.visibilidade === 'interna' ? 'Nota interna (cliente não vê)' : item.visibilidade === 'sistema' ? 'Sistema' : 'Mensagem')
                        : `${rotuloEvento[item.tipo] || item.tipo}${item.autor_nome ? ` · por ${item.autor_nome}` : ''}`}
                    </div>
                    <div className="text-[12.5px] text-gray-500">{new Date(item.criado_em).toLocaleString('pt-BR')}</div>
                    {item._tipo === 'mensagem'
                      ? <p className="mb-0 mt-0.5 whitespace-pre-wrap break-words text-sm text-gray-800">{item.corpo}</p>
                      : (item.detalhe?.motivo || item.detalhe?.pausa?.detalhe) && (
                        <p className="mb-0 mt-0.5 whitespace-pre-wrap break-words text-sm text-gray-700">
                          {item.detalhe?.pausa ? `${item.detalhe.pausa.motivo}. ` : ''}{item.detalhe?.motivo || item.detalhe?.pausa?.detalhe}
                        </p>
                      )}
                  </div>
                </li>
              ))}
            </ol>
            {(t.emails || []).length > 0 && (
              <section className="mt-2" aria-label="E-mails registrados neste chamado">
                <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-gray-500">
                  E-mails registrados neste chamado
                </h4>
                <div className="space-y-1">
                  {(t.emails || []).map((e: any) => (
                    <details key={e.id} className="rounded-md border border-gray-100 bg-gray-50 px-2.5 py-1.5 text-xs text-gray-600">
                      <summary className="cursor-pointer font-semibold text-gray-700">
                        Ver e-mail — {e.evento} → {e.para} ({e.enviado ? 'enviado' : e.motivo || 'não enviado'})
                      </summary>
                      <p className="mb-0 mt-1"><b>Assunto:</b> {e.assunto}</p>
                      {e.copia && <p className="mb-0"><b>Cópia:</b> {e.copia}</p>}
                      <p className="mb-0 whitespace-pre-wrap break-words">
                        {e.corpo || 'Corpo não registrado em e-mails anteriores a esta auditoria.'}
                      </p>
                      <p className="mb-0 text-gray-500">
                        {e.enviado
                          ? 'Envio confirmado pelo sistema. Entrega/leitura: ainda não confirmado (sem evidência do provedor).'
                          : `Não enviado${e.motivo ? ` (${e.motivo})` : ''} — registro mantido para auditoria.`}
                      </p>
                    </details>
                  ))}
                </div>
              </section>
            )}
            <div className="mt-2 space-y-2">
              <CampoParametro label={interna ? 'Nota interna (cliente não vê)' : 'Responder'}>
                <textarea ref={mensagemRef} className={classeCampoParametro} rows={3} value={mensagem}
                  placeholder={interna ? 'Informações técnicas internas — não vai para o cliente nem por e-mail.' : 'Escreva a resposta ao cliente…'}
                  onChange={(e) => setMensagem(e.target.value)}
                  onKeyDown={aoTeclarMensagem} />
                <span className="text-[12px] text-gray-500">Enter envia · Ctrl+Enter quebra a linha</span>
              </CampoParametro>
              <div className="flex flex-wrap items-center gap-3">
                {ehFila && (
                  <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-gray-700">
                    <input type="checkbox" checked={interna} onChange={(e) => setInterna(e.target.checked)} className="h-5 w-5" />
                    Nota interna
                  </label>
                )}
                <button type="button" className={classeBotaoPrimario} disabled={enviando || !mensagem.trim()} onClick={enviarMensagem}>
                  <Send size={15} aria-hidden="true" /> {interna ? 'Adicionar nota interna' : 'Enviar'}
                </button>
              </div>
            </div>
          </section>
          {ehFila && (
            <section className={classeCartao} aria-label="Contexto do solicitante">
              <h3 className="mb-1 flex items-center gap-2 text-sm font-bold text-gray-800">
                <Users size={15} aria-hidden="true" /> Contexto do solicitante
              </h3>
              <p className="m-0 text-[13px] text-gray-600">
                {t.solicitante?.nome || '—'}{t.solicitante?.tipo ? ` (${t.solicitante.tipo})` : ''} · {t.empresa?.nome || '—'}
                <br />Canal de abertura: {t.parte_sistema || 'Painel'} · E-mail: {t.solicitante?.email || '—'}
                {t.solicitante?.telefone ? ` · Telefone: ${t.solicitante.telefone}` : ''}
              </p>
            </section>
          )}
        </div>
      </div>
    );
  }

  function cabecalhoSobre(titulo: string, sub: React.ReactNode) {
    return (
      <div className="mb-2 flex items-start gap-2">
        <div>
          <h3 className="m-0 text-[19px] font-bold text-gray-800">{titulo}</h3>
          <p className="mb-0 mt-0.5 text-[13px] text-gray-500">{sub}</p>
        </div>
        <button type="button" aria-label="Voltar ao chamado" onClick={() => setSobre(null)}
          className="ml-auto grid h-8 w-8 flex-none place-items-center rounded-md text-gray-500 outline-none hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600">
          <X size={17} aria-hidden="true" />
        </button>
      </div>
    );
  }
  function molduraSobre(filhos: React.ReactNode) {
    return (
      <div className="fixed inset-0 z-[95] grid place-items-center bg-black/50 p-3.5"
        role="dialog" aria-modal="true"
        onClick={(e) => { if (e.target === e.currentTarget) setSobre(null); }}>
        <div className="max-h-[94svh] w-[min(720px,100%)] overflow-y-auto overscroll-contain rounded-xl border border-gray-200 bg-white p-3.5 shadow-xl">
          {filhos}
        </div>
      </div>
    );
  }

  function selecionarEmailTipo(chave: string, config: any) {
    setEmailTipo(chave); setEmailPrevia(null); setEmailMsg('');
    if (!config) { setEmailDraft(null); return; }
    if (chave.startsWith('modelo:')) {
      const modelo = config.modelos?.[chave.slice(7)];
      setEmailDraft(modelo ? { ...modelo.atual } : null);
    } else {
      const tpl = config.templates?.[chave];
      setEmailDraft(tpl ? { ...tpl.atual } : null);
    }
  }
  async function salvarEmailTemplate(restaurar = false) {
    const ehModelo = emailTipo.startsWith('modelo:');
    const chave = ehModelo ? emailTipo.slice(7) : emailTipo;
    const corpo = ehModelo
      ? { modelos: { [chave]: restaurar ? null : { assunto: emailDraft?.assunto, corpo: emailDraft?.corpo } } }
      : { templates: { [chave]: restaurar ? null : emailDraft } };
    try {
      const { data } = await api.put('/tickets/email/configuracao', corpo);
      const nova = { ...emailConfig, templates: data.templates, modelos: data.modelos };
      setEmailConfig(nova);
      dadosAreaEmRef.current.email = Date.now();
      selecionarEmailTipo(emailTipo, nova);
      setEmailMsg(restaurar ? 'Texto padrão restaurado.' : 'Salvo! Vale para os próximos e-mails deste tipo.');
    } catch (e: any) {
      setEmailMsg(e?.response?.data?.message || 'Não foi possível salvar.');
    }
  }
  async function preverEmailTemplate() {
    if (emailTipo.startsWith('modelo:')) {
      const preencher = (txt: string) => String(txt || '')
        .replace(/\{codigo\}/g, 'ML-1004').replace(/\{titulo\}/g, 'Teste real whatsapp')
        .replace(/\{solicitante\}/g, 'Maria');
      setEmailPrevia({ assunto: preencher(emailDraft?.assunto), corpo: preencher(emailDraft?.corpo) });
      return;
    }
    try {
      const { data } = await api.post('/tickets/email/previa', { chave: emailTipo, ...emailDraft });
      setEmailPrevia(data); setEmailMsg('');
    } catch (e: any) {
      setEmailPrevia(null);
      setEmailMsg(e?.response?.data?.message || 'Não foi possível gerar a prévia.');
    }
  }

  function renderSobre() {
    if (!sobre) return null;
    const t = sobre.tipo === 'mover' || sobre.tipo === 'assumir-super' ? sobre.ticket : detalhe;
    if (!t) return null;
    if (sobre.tipo === 'email') return molduraSobre(<FormularioEmail key={t.id} ticket={t} />);
    if (sobre.tipo === 'transferir') return molduraSobre(<FormularioTransferir key={t.id} ticket={t} />);
    if (sobre.tipo === 'agendamento') return molduraSobre(<FormularioAgendamento key={t.id} ticket={t} />);
    if (sobre.tipo === 'pausar') return molduraSobre(<FormularioPausar key={`${t.id}-${sobre.motivo || ''}`} ticket={t} motivoInicial={sobre.motivo} />);
    if (sobre.tipo === 'aprovacao') return molduraSobre(<FormularioAprovacao key={t.id} ticket={t} decisao={sobre.decisao} />);
    if (sobre.tipo === 'resolver') return molduraSobre(<FormularioResolver key={t.id} ticket={t} />);
    if (sobre.tipo === 'reabrir') return molduraSobre(<FormularioReabrir key={t.id} ticket={t} />);
    if (sobre.tipo === 'mover') return molduraSobre(<FormularioMover key={`${t.id}-${sobre.etapa}`} ticket={t} etapa={sobre.etapa} />);
    if (sobre.tipo === 'assumir-super') return molduraSobre(<FormularioAssumirSuper key={t.id} ticket={t} />);
    return null;
  }

  function FormularioEmail({ ticket }: { ticket: any }) {
    const [modelo, setModelo] = useState('');
    const [modelosServidor, setModelosServidor] = useState<any>(null);
    useEffect(() => {
      api.get('/tickets/email/modelos')
        .then((r) => setModelosServidor(r.data.modelos))
        .catch(() => setModelosServidor(null));
    }, []);
    const modelosEmail = modelosServidor || MODELOS_EMAIL;
    const [assunto, setAssunto] = useState(`Re: [${ticket.codigo}] ${ticket.assunto}`);
    const [corpo, setCorpo] = useState('');
    const [arquivos, setArquivos] = useState<File[]>([]);
    const preencher = (txt: string) => txt
      .replace(/\{codigo\}/g, ticket.codigo)
      .replace(/\{titulo\}/g, ticket.assunto)
      .replace(/\{solicitante\}/g, String(ticket.solicitante?.nome || '').split(' ')[0]);
    async function enviar() {
      if (enviando) return;
      setEnviando(true); setErro('');
      try {
        const dados = new FormData();
        dados.append('assunto', assunto);
        dados.append('corpo', corpo);
        arquivos.slice(0, 5).forEach((f) => dados.append('anexos', f));
        const { data } = await api.post(`/tickets/${ticket.id}/email`, dados,
          { headers: { 'Content-Type': 'multipart/form-data' } });
        setAviso(data.enviado
          ? `E-mail enviado para ${data.para.email} e registrado no chamado.`
          : `E-mail registrado no chamado, mas o envio está desligado no gate (${data.motivo || 'sem envio'}). Nada saiu de verdade.`);
        setSobre(null);
        await carregarDetalhe(ticket.id);
        await carregarLista({ silencioso: true });
      } catch (e: any) {
        setErro(e?.response?.data?.message || 'Não foi possível enviar o e-mail.');
      } finally { setEnviando(false); }
    }
    return (
      <>
        {cabecalhoSobre(`Enviar e-mail — chamado ${ticket.codigo}`,
          <>Página de e-mail sobreposta ao chamado, sem sair da fila. De e Para já vêm configurados: edite o texto, anexe imagens ou documentos e clique em <b>Enviar</b>.</>)}
        <div className="grid gap-2 sm:grid-cols-2">
          <div>
            <span className="mb-1 block text-xs font-bold uppercase tracking-wide text-gray-500">De (analista — já configurado)</span>
            <div className="min-h-11 rounded-md border border-gray-200 bg-gray-50 px-2.5 py-2">
              <b className="block text-sm">{user?.nome} (você)</b>
              <span className="break-all text-[13px] text-gray-500">{user?.email}</span>
            </div>
          </div>
          <div>
            <span className="mb-1 block text-xs font-bold uppercase tracking-wide text-gray-500">Para (usuário cliente — já configurado)</span>
            <div className="min-h-11 rounded-md border border-gray-200 bg-gray-50 px-2.5 py-2">
              <b className="block text-sm">{ticket.solicitante?.nome} · {ticket.empresa?.nome || ''}</b>
              <span className="break-all text-[13px] text-gray-500">{ticket.solicitante?.email}</span>
            </div>
          </div>
        </div>
        <div className="mt-2 grid gap-2">
          <CampoParametro label="Modelo de e-mail">
            <select className={classeCampo} value={modelo} onChange={(e) => {
              setModelo(e.target.value);
              const m = modelosEmail[e.target.value];
              if (m) { setAssunto(preencher(m.assunto)); setCorpo(preencher(m.corpo)); }
            }}>
              <option value="">Sem modelo (escrever do zero)</option>
              {Object.entries(modelosEmail).map(([chave, m]: any) => <option key={chave} value={chave}>{m.rotulo}</option>)}
            </select>
          </CampoParametro>
          <CampoParametro label="Assunto">
            <input className={classeCampo} value={assunto} onChange={(e) => setAssunto(e.target.value)} />
          </CampoParametro>
          <CampoParametro label="Texto do e-mail (editável)">
            <textarea className={classeCampo} rows={6} value={corpo} onChange={(e) => setCorpo(e.target.value)}
              placeholder="Escreva o e-mail para o cliente… ou escolha um modelo acima." />
          </CampoParametro>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <label className={`${classeBotaoPequeno} cursor-pointer`}>
            <ImageIcon size={14} aria-hidden="true" /> Anexar imagens
            <input type="file" multiple accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label="Anexar imagens"
              onChange={(e) => { setArquivos((a) => [...a, ...Array.from(e.target.files || [])].slice(0, 5)); e.target.value = ''; }} />
          </label>
          <label className={`${classeBotaoPequeno} cursor-pointer`}>
            <FileText size={14} aria-hidden="true" /> Anexar documentos
            <input type="file" multiple accept=".pdf,.doc,.docx,.xls,.xlsx,.txt" className="sr-only" aria-label="Anexar documentos"
              onChange={(e) => { setArquivos((a) => [...a, ...Array.from(e.target.files || [])].slice(0, 5)); e.target.value = ''; }} />
          </label>
          <span className="text-[13px] text-gray-500">Imagens, PDF, Word, Excel… até 10 MB, máximo 5.</span>
        </div>
        {arquivos.length > 0 && (
          <ul className="mt-2 grid gap-1.5">
            {arquivos.map((f, i) => (
              <li key={`${f.name}-${i}`} className="flex items-center gap-2 rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-[13.5px]">
                {f.type.startsWith('image/') ? <ImageIcon size={16} aria-hidden="true" /> : <FileText size={16} aria-hidden="true" />}
                <span className="min-w-0 break-all font-semibold">{f.name}</span>
                <span className="whitespace-nowrap text-[12.5px] text-gray-500">{Math.max(1, Math.round(f.size / 1024))} KB</span>
                <button type="button" className={`${classeBotaoPequeno} ml-auto !text-red-700`}
                  aria-label={`Remover anexo ${f.name}`}
                  onClick={() => setArquivos((a) => a.filter((_, j) => j !== i))}>
                  Remover
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 flex flex-wrap justify-end gap-1.5">
          <button type="button" className={classeBotao} onClick={() => setSobre(null)}>Voltar ao chamado</button>
          <button type="button" className={classeBotaoPrimario} disabled={enviando || !assunto.trim() || !corpo.trim()} onClick={enviar}>
            <Send size={15} aria-hidden="true" /> Enviar
          </button>
        </div>
        <p className="mb-0 mt-2 text-[13px] text-gray-500">
          O envio real segue o gate de e-mail existente; o resultado (enviado ou desligado) fica registrado na linha do tempo.
        </p>
      </>
    );
  }

  function FormularioTransferir({ ticket }: { ticket: any }) {
    const opcoes = responsaveis.filter((r) => r.id !== ticket.responsavel_id);
    const primeira = opcoes.find((r) => !(ehDeOutro(ticket) && r.id === meuId));
    const [destino, setDestino] = useState(primeira?.id || '');
    const [motivo, setMotivo] = useState('');
    return (
      <>
        {cabecalhoSobre(`Transferir chamado ${ticket.codigo}`,
          <>{ticket.responsavel_id
            ? <>Responsável atual: <b>{ticket.responsavel?.nome || 'analista'}</b>. </>
            : <>Este chamado está <b>sem responsável</b>. </>}
            Escolha o analista que recebe o chamado — sem sair da fila.
            {ehDeOutro(ticket) ? ' Você não assume este ticket, mas pode transferi-lo.' : ''}</>)}
        {opcoes.map((r) => {
          const bloqueado = ehDeOutro(ticket) && r.id === meuId;
          return (
            <label key={r.id} className={`mb-1.5 flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-1.5 ${destino === r.id ? 'border-green-700 bg-green-50 shadow-[inset_0_0_0_1px_#17453a]' : 'border-gray-200 bg-white'} ${bloqueado ? 'cursor-not-allowed opacity-50' : ''}`}>
              <input type="radio" name="transferir-para" value={r.id} disabled={bloqueado}
                checked={destino === r.id} onChange={() => setDestino(r.id)}
                aria-label={`Transferir para ${r.nome}`} className="h-[18px] w-[18px] flex-none" />
              <span className="grid h-[26px] w-[26px] flex-none place-items-center rounded-full bg-green-700 text-[10.5px] font-bold text-white" aria-hidden="true">{iniciais(r.nome)}</span>
              <span>
                <b>{r.nome}{r.id === meuId ? ' (você)' : ''}</b>
                <br /><span className="text-[13px] text-gray-500">{r.email}</span>
              </span>
              {bloqueado && <span className="ml-auto text-right text-xs font-bold text-amber-700">Você não assume<br />ticket de outro</span>}
            </label>
          );
        })}
        {opcoes.length === 0 && <p className="text-sm text-gray-500">Nenhum analista disponível para receber.</p>}
        <div className="mt-3">
          <CampoParametro label="Motivo da transferência (obrigatório)">
            <textarea className={classeCampo} rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)}
              placeholder="Ex.: assunto fiscal, melhor com a Marina…" />
          </CampoParametro>
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-1.5">
          <button type="button" className={classeBotao} onClick={() => setSobre(null)}>Voltar ao chamado</button>
          <button type="button" className={classeBotaoPrimario} disabled={enviando || !destino || motivo.trim().length < 5}
            onClick={() => void acaoEm(ticket, 'transferir', { responsavel_id: destino, motivo })}>
            <ArrowLeftRight size={15} aria-hidden="true" /> Transferir
          </button>
        </div>
      </>
    );
  }

  function FormularioAgendamento({ ticket }: { ticket: any }) {
    const atual = ticket.contexto?.agendamento || {};
    const hoje = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const [tipo, setTipo] = useState(atual.tipo || 'Retorno ao cliente');
    const [responsavelId, setResponsavelId] = useState(atual.responsavel_id || ticket.responsavel_id || meuId || '');
    const [data, setData] = useState(atual.data || hoje);
    const [hora, setHora] = useState(atual.hora || '09:00');
    const [duracao, setDuracao] = useState(atual.duracao || '30 min');
    const [lembrete, setLembrete] = useState(atual.lembrete || '15 min antes');
    const [observacao, setObservacao] = useState(atual.observacao || '');
    const tipos = ['Retorno ao cliente', 'Ligação', 'Reunião com o cliente', 'Visita / atendimento agendado', 'Follow-up interno'];
    return (
      <>
        {cabecalhoSobre(`${ticket.contexto?.agendamento ? 'Reagendar' : 'Agendamento'} — chamado ${ticket.codigo}`,
          'Página de agendamento sobreposta ao chamado, sem sair da fila. O compromisso fica registrado no chamado e na linha do tempo.')}
        <div className="grid gap-2 sm:grid-cols-2">
          <CampoParametro label="Tipo de agendamento">
            <select className={classeCampo} value={tipo} onChange={(e) => setTipo(e.target.value)}>
              {tipos.map((t) => <option key={t}>{t}</option>)}
            </select>
          </CampoParametro>
          <CampoParametro label="Responsável pelo compromisso">
            <select className={classeCampo} value={responsavelId} onChange={(e) => setResponsavelId(e.target.value)}>
              {responsaveis.map((r) => <option key={r.id} value={r.id}>{r.nome}{r.id === meuId ? ' (você)' : ''}</option>)}
            </select>
          </CampoParametro>
          <CampoParametro label="Data">
            <input type="date" aria-label="Data do agendamento" className={classeCampo} value={data} onChange={(e) => setData(e.target.value)} />
          </CampoParametro>
          <CampoParametro label="Hora">
            <input type="time" aria-label="Hora do agendamento" className={classeCampo} value={hora} onChange={(e) => setHora(e.target.value)} />
          </CampoParametro>
          <CampoParametro label="Duração">
            <select className={classeCampo} value={duracao} onChange={(e) => setDuracao(e.target.value)}>
              {['15 min', '30 min', '1 h', '2 h'].map((d) => <option key={d}>{d}</option>)}
            </select>
          </CampoParametro>
          <CampoParametro label="Lembrete">
            <select className={classeCampo} value={lembrete} onChange={(e) => setLembrete(e.target.value)}>
              {['Sem lembrete', '15 min antes', '1 h antes', '1 dia antes'].map((d) => <option key={d}>{d}</option>)}
            </select>
          </CampoParametro>
        </div>
        <div className="mt-2">
          <CampoParametro label="Observação (opcional)">
            <textarea className={classeCampo} rows={3} value={observacao} onChange={(e) => setObservacao(e.target.value)}
              placeholder="Ex.: ligar depois que o cliente enviar os documentos…" />
          </CampoParametro>
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-1.5">
          <button type="button" className={classeBotao} onClick={() => setSobre(null)}>Voltar ao chamado</button>
          <button type="button" className={classeBotaoPrimario} disabled={enviando || !data || !hora}
            onClick={() => void acaoEm(ticket, 'agendar', {
              agendamento: {
                tipo, data, hora, duracao, lembrete, observacao,
                responsavel_id: responsavelId,
                responsavel_nome: responsaveis.find((r) => r.id === responsavelId)?.nome || null,
              },
            })}>
            <CalendarDays size={15} aria-hidden="true" /> {ticket.contexto?.agendamento ? 'Salvar reagendamento' : 'Agendar'}
          </button>
        </div>
      </>
    );
  }

  function FormularioPausar({ ticket, motivoInicial }: { ticket: any; motivoInicial?: string }) {
    const atual = ticket.contexto?.pausa || {};
    const [motivo, setMotivo] = useState(motivoInicial || atual.motivo || MOTIVOS_PAUSA[0]);
    const [aprovador, setAprovador] = useState(atual.aprovador || '');
    const [previsao, setPrevisao] = useState(atual.previsao || '');
    const [detalhePausa, setDetalhePausa] = useState(atual.detalhe || '');
    return (
      <>
        {cabecalhoSobre(`Pausar chamado ${ticket.codigo}`,
          <>Página sobreposta ao chamado, sem sair da fila. O chamado vai para <b>Aguardando cliente/gestor</b> e o <b>SLA pausa</b> enquanto aguarda a situação se resolver.</>)}
        {MOTIVOS_PAUSA.map((m) => (
          <label key={m} className={`mb-1.5 flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-1.5 ${motivo === m ? 'border-green-700 bg-green-50 shadow-[inset_0_0_0_1px_#17453a]' : 'border-gray-200 bg-white'}`}>
            <input type="radio" name="motivo-pausa" value={m} checked={motivo === m}
              onChange={() => setMotivo(m)} aria-label={m} className="h-[18px] w-[18px] flex-none" />
            <b>{m}</b>
          </label>
        ))}
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <CampoParametro label="Quem precisa aprovar / responder">
            <select className={classeCampo} value={aprovador} onChange={(e) => setAprovador(e.target.value)}>
              <option value="">— selecionar (obrigatório se for aprovação) —</option>
              {APROVADORES.map((a) => <option key={a}>{a}</option>)}
            </select>
          </CampoParametro>
          <CampoParametro label="Previsão de retorno (opcional)">
            <input type="date" aria-label="Previsão de retorno" className={classeCampo} value={previsao} onChange={(e) => setPrevisao(e.target.value)} />
          </CampoParametro>
        </div>
        <div className="mt-2">
          <CampoParametro label="Detalhe do que está aguardando">
            <textarea className={classeCampo} rows={3} value={detalhePausa} onChange={(e) => setDetalhePausa(e.target.value)}
              placeholder="Ex.: aguardando o gestor aprovar o cancelamento do boleto duplicado…" />
          </CampoParametro>
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-1.5">
          <button type="button" className={classeBotao} onClick={() => setSobre(null)}>Voltar ao chamado</button>
          <button type="button" className={classeBotaoPrimario}
            disabled={enviando || (motivo === 'Aguardando aprovação' && !aprovador)}
            onClick={() => void acaoEm(ticket, 'pausar', {
              pausa: { motivo, aprovador: aprovador || null, previsao: previsao || null, detalhe: detalhePausa || null },
            })}>
            <Pause size={15} aria-hidden="true" /> Pausar chamado
          </button>
        </div>
      </>
    );
  }

  function FormularioAprovacao({ ticket, decisao }: { ticket: any; decisao: 'aprovado' | 'reprovado' }) {
    const [observacao, setObservacao] = useState('');
    const aprovado = decisao === 'aprovado';
    const quem = ticket.contexto?.pausa?.aprovador || 'quem aprovava';
    return (
      <>
        {cabecalhoSobre(`${aprovado ? 'Registrar aprovação' : 'Registrar reprovação'} — chamado ${ticket.codigo}`,
          <>Decisão de <b>{quem}</b> registrada na linha do tempo, sem sair do chamado. Ao confirmar, o chamado <b>volta para o atendimento</b> e o SLA volta a contar.</>)}
        <CampoParametro label="Observação da decisão (opcional)">
          <textarea className={classeCampo} rows={3} value={observacao} onChange={(e) => setObservacao(e.target.value)}
            placeholder={aprovado ? 'Ex.: aprovado o cancelamento do boleto duplicado.' : 'Ex.: reprovado porque falta o comprovante…'} />
        </CampoParametro>
        <div className="mt-3 flex flex-wrap justify-end gap-1.5">
          <button type="button" className={classeBotao} onClick={() => setSobre(null)}>Voltar ao chamado</button>
          <button type="button" className={classeBotaoPrimario} disabled={enviando}
            onClick={() => void acaoEm(ticket, 'aprovacao_pausa', { decisao, motivo: observacao })}>
            {aprovado ? <Check size={15} aria-hidden="true" /> : <X size={15} aria-hidden="true" />}
            {aprovado ? ' Confirmar aprovação' : ' Confirmar reprovação'}
          </button>
        </div>
      </>
    );
  }


  function FormularioReabrir({ ticket }: { ticket: any }) {
    const [motivo, setMotivo] = useState('');
    return (
      <>
        {cabecalhoSobre(`Reabrir chamado ${ticket.codigo}`,
          'O histórico continua no mesmo chamado, sem duplicar. Informe o que voltou a acontecer.')}
        <CampoParametro label="Motivo da reabertura">
          <textarea className={classeCampo} rows={4} value={motivo} onChange={(e) => setMotivo(e.target.value)}
            placeholder="Ex.: o problema voltou ao lançar o frete…" />
        </CampoParametro>
        <div className="mt-3 flex flex-wrap justify-end gap-1.5">
          <button type="button" className={classeBotao} onClick={() => setSobre(null)}>Voltar ao chamado</button>
          <button type="button" className={classeBotaoPrimario} disabled={enviando || motivo.trim().length < 5}
            onClick={() => void acaoEm(ticket, 'reabrir', { motivo: motivo.trim() })}>
            Reabrir chamado
          </button>
        </div>
      </>
    );
  }

  function FormularioSatisfacao({ ticket }: { ticket: any }) {
    const [notaAnalista, setNotaAnalista] = useState(5);
    const [notaSistema, setNotaSistema] = useState(5);
    const [resolveu, setResolveu] = useState(true);
    const [comentario, setComentario] = useState('');
    async function enviar() {
      if (enviando) return;
      setEnviando(true); setErro('');
      try {
        await api.post(`/tickets/${ticket.id}/feedback`, {
          nota_analista: notaAnalista, nota_sistema: notaSistema, resolveu,
          comentario: comentario.trim() || null,
        });
        setAviso('Obrigado! Avaliação registrada e aguardando validação.');
        await carregarDetalhe(ticket.id);
      } catch (e: any) { setErro(e?.response?.data?.message || 'Não foi possível registrar a avaliação.'); }
      finally { setEnviando(false); }
    }
    const estrelas = (valor: number, definir: (n: number) => void, rotulo: string) => (
      <div className="flex gap-1" role="radiogroup" aria-label={rotulo}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={valor === n}
            aria-label={`${rotulo}: ${n} de 5`} onClick={() => definir(n)}
            className={`min-h-11 min-w-11 rounded-md border text-lg ${valor >= n ? 'border-amber-300 bg-amber-50 text-amber-600' : 'border-gray-200 bg-white text-gray-300'}`}>
            ★
          </button>
        ))}
      </div>
    );
    return (
      <div className="mt-3 border-t border-green-200 pt-2" aria-label="Pesquisa de satisfação">
        <p className="mb-2 font-bold text-green-900">Como foi o atendimento?</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <div><span className="mb-1 block text-xs font-bold uppercase tracking-wide text-gray-500">Analista</span>
            {estrelas(notaAnalista, setNotaAnalista, 'Nota do analista')}</div>
          <div><span className="mb-1 block text-xs font-bold uppercase tracking-wide text-gray-500">Sistema</span>
            {estrelas(notaSistema, setNotaSistema, 'Nota do sistema')}</div>
        </div>
        <label className="mt-2 flex min-h-11 items-center gap-2 text-sm font-medium text-gray-700">
          <input type="checkbox" checked={resolveu} onChange={(e) => setResolveu(e.target.checked)} className="h-5 w-5" />
          O atendimento resolveu meu problema
        </label>
        <CampoParametro label="Comentário (opcional)">
          <textarea className={classeCampo} rows={3} maxLength={1000} value={comentario}
            onChange={(e) => setComentario(e.target.value)} placeholder="Conte como foi…" />
        </CampoParametro>
        <button type="button" className={`${classeBotaoPrimario} mt-2`} disabled={enviando} onClick={enviar}>
          Enviar avaliação
        </button>
      </div>
    );
  }

  function FormularioResolver({ ticket }: { ticket: any }) {
    const { resolucao, motivoAssumir } = rascunhoResolucao(rascunhosResolucao, ticket.id);
    const setResolucao = (valor: string) => setRascunhosResolucao(
      (atuais) => atualizarRascunhoResolucao(atuais, ticket.id, { resolucao: valor }),
    );
    const setMotivoAssumir = (valor: string) => setRascunhosResolucao(
      (atuais) => atualizarRascunhoResolucao(atuais, ticket.id, { motivoAssumir: valor }),
    );
    const [erroLocal, setErroLocal] = useState('');
    const deOutro = Boolean(ticket.responsavel_id && ticket.responsavel_id !== meuId);
    const precisaAssumir = !['resolvido', 'fechado'].includes(ticket.status)
      && (!ticket.responsavel_id || deOutro || ['novo', 'reaberto'].includes(ticket.status));
    const aguardandoGestor = ticket.autorizacao_status === 'pendente' || ticket.status === 'aguardando_gestor';
    const bloqueadoOutro = deOutro && !isSuperAdmin;
    const exigeMotivo = Boolean(isSuperAdmin && deOutro);
    const podeEnviar = !aguardandoGestor && !bloqueadoOutro && resolucao.trim().length >= 5
      && (!exigeMotivo || motivoAssumir.trim().length >= 5);
    async function enviar() {
      setErroLocal('');
      const ok = precisaAssumir
        ? await acaoEm(ticket, 'assumir_e_resolver', { resolucao, motivo_assumir: motivoAssumir })
        : await acaoEm(ticket, 'resolver', { resolucao });
      // Erro não fecha o modal nem apaga a resolução digitada.
      if (ok) {
        setRascunhosResolucao((atuais) => limparRascunhoResolucao(atuais, ticket.id));
      } else {
        setErroLocal('Não foi possível concluir. A resolução digitada foi mantida aqui para você tentar de novo.');
      }
    }
    async function assumirPrimeiro() {
      setErroLocal('');
      if (exigeMotivo) {
        setErroLocal('Como o chamado é de outro analista, informe o motivo e use “Assumir e resolver”.');
        return;
      }
      const ok = await acaoEm(ticket, 'assumir', {}, { manterSobre: true });
      if (!ok) setErroLocal('Não foi possível assumir agora. A resolução digitada foi mantida aqui.');
    }
    return (
      <>
        {cabecalhoSobre(`Resolver chamado ${ticket.codigo}`,
          'Registre a resolução: ela fica na linha do tempo e é o que o cliente vê como desfecho.')}
        {precisaAssumir && !aguardandoGestor && !bloqueadoOutro && (
          <p className="mb-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[13px] text-amber-900" role="status">
            <b>Este chamado ainda não foi assumido por você.</b> Para resolver, assuma primeiro —
            pode fazer agora em <b>“Assumir e resolver”</b>, sem perder a resolução digitada.
          </p>
        )}
        {bloqueadoOutro && (
          <p className="mb-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[13px] text-amber-900" role="alert">
            Este chamado é de <b>{ticket.responsavel?.nome || 'outro analista'}</b>. Você não pode
            assumi-lo nem resolvê-lo por cima; transfira ou escale pelo chamado.
          </p>
        )}
        {aguardandoGestor && (
          <p className="mb-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[13px] text-amber-900" role="alert">
            Aguardando a decisão do gestor: o chamado só resolve depois da decisão pelo e-mail.
          </p>
        )}
        {erroLocal && (
          <p className="mb-2 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-[13px] text-red-700" role="alert">{erroLocal}</p>
        )}
        <CampoParametro label="Resolução">
          <textarea className={classeCampo} rows={4} value={resolucao} onChange={(e) => setResolucao(e.target.value)}
            placeholder="Ex.: boleto duplicado cancelado e novo boleto enviado ao cliente." />
        </CampoParametro>
        {exigeMotivo && (
          <CampoParametro label="Motivo para assumir de outro analista">
            <textarea className={classeCampo} rows={2} value={motivoAssumir}
              onChange={(e) => setMotivoAssumir(e.target.value)}
              placeholder="Ex.: SLA vencido e analista ausente; assumo para resolver agora." />
          </CampoParametro>
        )}
        <div className="mt-3 flex flex-wrap justify-end gap-1.5">
          <button type="button" className={classeBotao} onClick={() => setSobre(null)}>Voltar ao chamado</button>
          {precisaAssumir && !bloqueadoOutro && !aguardandoGestor && (
            <button type="button" className={classeBotao} disabled={enviando}
              onClick={() => void assumirPrimeiro()}>
              <UserRound size={15} aria-hidden="true" /> Assumir primeiro
            </button>
          )}
          <button type="button" className={classeBotaoPrimario} disabled={enviando || !podeEnviar}
            onClick={() => void enviar()}>
            <Check size={15} aria-hidden="true" /> {precisaAssumir ? 'Assumir e resolver' : 'Resolver ticket'}
          </button>
        </div>
      </>
    );
  }

  function FormularioMover({ ticket, etapa }: { ticket: any; etapa: Etapa }) {
    const [observacao, setObservacao] = useState('');
    return (
      <>
        {cabecalhoSobre(`Mover ${ticket.codigo} para “${etapaRotulo(etapa)}”`,
          <>De <b>{etapaRotulo(ticket.etapa)}</b> para <b>{etapaRotulo(etapa)}</b>. Explique o porquê na observação — ela fica registrada na linha do tempo.
            {etapa === 'atendimento' && !ticket.responsavel_id ? ' O chamado fica atribuído a você.' : ''}
            {etapa === 'novos' ? ' O chamado volta para a fila sem responsável.' : ''}</>)}
        <CampoParametro label="Observação — por que está movendo?">
          <textarea className={classeCampo} rows={3} value={observacao} onChange={(e) => setObservacao(e.target.value)}
            placeholder="Ex.: cliente respondeu e vou retomar agora; ou: precisa de nova triagem." />
        </CampoParametro>
        <div className="mt-3 flex flex-wrap justify-end gap-1.5">
          <button type="button" className={classeBotao} onClick={() => setSobre(null)}>Cancelar</button>
          <button type="button" className={classeBotaoPrimario} disabled={enviando || !observacao.trim()}
            onClick={() => void acaoEm(ticket, 'mover', { etapa, observacao })}>
            Mover para {etapaRotulo(etapa)}
          </button>
        </div>
      </>
    );
  }

  function FormularioAssumirSuper({ ticket }: { ticket: any }) {
    const [motivo, setMotivo] = useState('');
    async function confirmar() {
      if (enviando) return;
      setEnviando(true); setErro('');
      try {
        await api.post(`/tickets/${ticket.id}/assumir-super`, { motivo });
        setSobre(null);
        await carregarLista({ silencioso: true });
        await carregarDetalhe(ticket.id);
      } catch (e: any) {
        setErro(e?.response?.data?.message || 'Não foi possível assumir o chamado.');
      } finally { setEnviando(false); }
    }
    return (
      <>
        {cabecalhoSobre(`Assumir ${ticket.codigo} como super-admin`,
          <>Você assume qualquer ticket; o analista anterior, o solicitante e a empresa são notificados, com SLA e histórico preservados.</>)}
        <CampoParametro label="Motivo">
          <textarea className={classeCampo} rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)}
            placeholder="Ex.: SLA vencendo e analista ausente; assumo para resolver agora." />
        </CampoParametro>
        <div className="mt-3 flex flex-wrap justify-end gap-1.5">
          <button type="button" className={classeBotao} onClick={() => setSobre(null)}>Voltar ao chamado</button>
          <button type="button" className={classeBotaoPrimario} disabled={enviando || motivo.trim().length < 5} onClick={confirmar}>
            <ShieldAlert size={15} aria-hidden="true" /> Assumir chamado
          </button>
        </div>
      </>
    );
  }

  return (
    <div className={`mx-auto ${ehFila ? 'max-w-none p-2 sm:p-3' : 'max-w-6xl p-3 sm:p-4'}`}>
      <div className="mb-0.5 flex flex-wrap items-center gap-2">
        <LifeBuoy className="text-green-700" size={21} aria-hidden="true" />
        <h1 className="text-xl font-bold text-gray-800">{ehFila ? 'Fila de tickets' : 'Meus chamados'}</h1>
        <span className="ml-auto flex flex-wrap gap-2" role="group" aria-label="Áreas da fila de tickets">
          <button type="button" className={classeBotaoPrimario} aria-pressed={area === 'novo'}
            onClick={() => { setForm({ ...form, tipo: 'problema' }); abrirArea('novo'); }}>
            <Plus size={16} aria-hidden="true" /> {ehFila ? 'Novo ticket' : 'Solicitar Suporte'}
          </button>
          <button type="button" className={area === 'fila' ? classeBotaoPrimario : classeBotao}
            aria-pressed={area === 'fila'} onClick={() => abrirArea('fila')}>
            <TicketIcon size={15} aria-hidden="true" /> {ehFila ? 'Fila de tickets' : 'Meus chamados'}
          </button>
          {isSuperAdmin && (
            <button type="button" className={area === 'sla' ? classeBotaoPrimario : classeBotao}
              aria-pressed={area === 'sla'} onClick={() => abrirArea('sla')}
              onMouseEnter={() => preCarregarArea('sla')} onFocus={() => preCarregarArea('sla')}>
              Definições SLA (super-admin)
            </button>
          )}
          {podeRanking && (
            <button type="button" className={area === 'ranking' ? classeBotaoPrimario : classeBotao}
              aria-pressed={area === 'ranking'} onClick={() => abrirArea('ranking')}
              onMouseEnter={() => preCarregarArea('ranking')} onFocus={() => preCarregarArea('ranking')}>
              Ranking de atendimentos
            </button>
          )}
          {podeValidarFeedback && (
            <button type="button" className={area === 'feedbacks' ? classeBotaoPrimario : classeBotao}
              aria-pressed={area === 'feedbacks'} onClick={() => abrirArea('feedbacks')}
              onMouseEnter={() => preCarregarArea('feedbacks')} onFocus={() => preCarregarArea('feedbacks')}>
              Validar feedbacks
            </button>
          )}
          {isSuperAdmin && (
            <button type="button" className={area === 'email' ? classeBotaoPrimario : classeBotao}
              aria-pressed={area === 'email'} onClick={() => abrirArea('email')}
              onMouseEnter={() => preCarregarArea('email')} onFocus={() => preCarregarArea('email')}>
              <Mail size={15} aria-hidden="true" /> Configurações de e-mail
            </button>
          )}
        </span>
      </div>
      <p className={`${ehFila ? 'mb-2' : 'mb-3'} text-xs text-gray-500`}>
        {ehFila
          ? 'Tickets por etapa, setor e SLA — balões ou lista, a mesma informação dos dois jeitos.'
          : 'Abra um chamado e acompanhe aqui: status, responsável, prazo e respostas da equipe.'}
      </p>
      {aviso && <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800" role="status">{aviso}</p>}
      {erro && <p className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700" role="alert">{erro}</p>}
      {carregandoArea === area && area !== 'fila' && area !== 'novo' && (
        <p className="mb-2 text-xs text-gray-500" role="status">Atualizando…</p>
      )}
      {tokenAutorizacao && detalhe && (
        <section className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-4" aria-label="Autorização do gestor">
          <h2 className="text-sm font-bold uppercase tracking-wide text-amber-900">Decisão do gestor</h2>
          <p className="mt-1 text-sm text-amber-900">
            Você está prestes a <b>{decisaoAutorizacao === 'autorizada' ? 'autorizar' : 'recusar'}</b> a
            permissão “{detalhe.permissao_solicitada}” do chamado {detalhe.codigo}. Confirme para registrar.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={classeBotaoPrimario} disabled={decidindoAutorizacao} onClick={confirmarAutorizacao}>
              Confirmar {decisaoAutorizacao === 'autorizada' ? 'autorização' : 'recusa'}
            </button>
            <button type="button" className={classeBotao} onClick={() => navigate(`/tickets?ticket=${id || ticketQuery}`, { replace: true })}>
              Voltar sem decidir
            </button>
          </div>
        </section>
      )}
      {area === 'sla' && (definicoesSla || (
        <section className={`${classeCartao} mb-3`} aria-label="Definições de SLA">
          <p className="text-sm text-gray-500">Carregando definições de SLA…</p>
        </section>
      ))}

      {area === 'ranking' && !ranking && (
        <section className={`${classeCartao} mb-3`} aria-label="Ranking de atendimentos">
          <p className="text-sm text-gray-500">Carregando ranking…</p>
        </section>
      )}
      {area === 'ranking' && ranking && (
        <section className={`${classeCartao} mb-3`} aria-label="Ranking de atendimentos">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-700">Ranking de atendimentos</h2>
          <p className="mb-2 text-xs text-gray-500">{ranking.aviso || ranking.regra}</p>
          {(ranking.ranking || []).length ? (
            <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm text-gray-700">
              <thead><tr className="border-b border-gray-200 text-xs uppercase tracking-wide text-gray-500">
                <th className="py-1.5 pr-3">#</th><th className="py-1.5 pr-3">Analista</th>
                <th className="py-1.5 pr-3">Média analista</th><th className="py-1.5 pr-3">Média sistema</th>
                <th className="py-1.5 pr-3">Avaliações</th><th className="py-1.5 pr-3">Resolveu</th>
                <th className="py-1.5 pr-3">Resolvidos</th><th className="py-1.5 pr-3">Reabertura</th>
                <th className="py-1.5">SLA</th></tr></thead>
              <tbody>{ranking.ranking.map((r: any, i: number) => (
                <tr key={r.analista_id} className="border-b border-gray-100">
                  <td className="py-1.5 pr-3 font-bold">{i + 1}</td><td className="py-1.5 pr-3 font-semibold">{r.nome}</td>
                  <td className="py-1.5 pr-3">{r.media_analista ?? '—'}</td><td className="py-1.5 pr-3">{r.media_sistema ?? '—'}</td>
                  <td className="py-1.5 pr-3">{r.avaliacoes}</td><td className="py-1.5 pr-3">{r.resolveu_pct != null ? `${r.resolveu_pct}%` : '—'}</td>
                  <td className="py-1.5 pr-3">{r.resolvidos}</td><td className="py-1.5 pr-3">{r.reabertura_pct != null ? `${r.reabertura_pct}%` : '—'}</td>
                  <td className="py-1.5">{r.sla_pct != null ? `${r.sla_pct}%` : '—'}</td>
                </tr>))}</tbody>
            </table></div>
          ) : <p className="text-sm text-gray-500">Nenhum atendimento avaliado ainda.</p>}
        </section>
      )}
      {area === 'feedbacks' && isSuperAdmin && !feedbacks && (
        <section className={`${classeCartao} mb-3`} aria-label="Validação de feedbacks">
          <p className="text-sm text-gray-500">Carregando feedbacks…</p>
        </section>
      )}
      {area === 'feedbacks' && isSuperAdmin && feedbacks && (
        <section className={`${classeCartao} mb-3`} aria-label="Validação de feedbacks">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-700">Validação de feedbacks</h2>
          <p className="mb-2 text-xs text-gray-500">Só feedback aprovado entra no ranking. Ocultar/invalidar exige motivo e nada é apagado.</p>
          {feedbacks.aviso && <p className="text-sm text-amber-700">{feedbacks.aviso}</p>}
          {(feedbacks.feedbacks || []).length ? (feedbacks.feedbacks || []).map((f: any) => (
            <div key={f.id} className="mb-1.5 flex flex-wrap items-center gap-2 rounded-md border border-gray-200 px-2.5 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <b>{f.ticket_codigo || 'Chamado'} · {f.ticket_assunto || ''}</b>
                <p className="m-0 text-xs text-gray-500">
                  {f.solicitante_nome || 'Usuário'} → {f.analista_nome || 'sem analista'} · analista {f.nota_analista}/5 · sistema {f.nota_sistema}/5 · {f.resolveu ? 'resolveu' : 'não resolveu'} · <b>{f.status}</b>
                </p>
                {f.comentario && <p className="mb-0 mt-1 whitespace-pre-wrap text-gray-700">“{f.comentario}”</p>}
                {f.motivo_validacao && <p className="mb-0 mt-1 text-xs text-gray-500">Motivo: {f.motivo_validacao}</p>}
              </div>
              {f.status !== 'aprovado' && <button type="button" className={classeBotaoPequeno} disabled={enviando} onClick={() => void validarFeedback(f.id, 'aprovado')}>Aprovar</button>}
              {f.status !== 'oculto' && <button type="button" className={classeBotaoPequeno} disabled={enviando} onClick={() => void validarFeedback(f.id, 'oculto')}>Ocultar</button>}
              {f.status !== 'invalido' && <button type="button" className={`${classeBotaoPequeno} !text-red-700`} disabled={enviando} onClick={() => void validarFeedback(f.id, 'invalido')}>Invalidar</button>}
            </div>
          )) : <p className="text-sm text-gray-500">Nenhum feedback registrado ainda.</p>}
        </section>
      )}
      {area === 'email' && isSuperAdmin && !emailConfig && (
        <section className={`${classeCartao} mb-3`} aria-label="Configurações de e-mail dos chamados">
          <p className="text-sm text-gray-500">Carregando configurações de e-mail…</p>
        </section>
      )}
      {area === 'email' && isSuperAdmin && emailConfig && (
        <section className={`${classeCartao} mb-3`} aria-label="Configurações de e-mail dos chamados">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-700">
            E-mail dos chamados — configurações do super-admin
          </h2>
          {emailConfig.erro ? (
            <p className="text-sm text-red-700">Não foi possível carregar a configuração agora.</p>
          ) : (
            <>
              <p className="mb-2 text-sm text-gray-600">
                Envio {emailConfig.envio_habilitado && emailConfig.provedor_configurado
                  ? <b className="text-green-800">habilitado</b>
                  : <b className="text-amber-700">desligado no gate</b>}
                {emailConfig.remetente ? <> · remetente <b>{emailConfig.remetente}</b></> : ' · remetente não configurado'}.
                Edite assunto e texto de cada e-mail do chamado. Variáveis entre chaves duplas são
                preenchidas no envio; texto inválido não salva e o padrão do sistema continua valendo.
                Cada e-mail enviado fica registrado dentro do chamado para auditoria.
              </p>
              <div className="grid gap-2">
                <CampoParametro label="Tipo de e-mail">
                  <select className={classeCampo} value={emailTipo}
                    onChange={(e) => selecionarEmailTipo(e.target.value, emailConfig)}>
                    <optgroup label="E-mails automáticos do chamado">
                      {Object.entries(emailConfig.templates || {}).map(([chave, tpl]: any) => (
                        <option key={chave} value={chave}>
                          {tpl.rotulo}{tpl.personalizado ? ' (personalizado)' : ''}{tpl.atual?.ativo === false ? ' — desativado' : ''}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Modelos do analista (Enviar e-mail no chamado)">
                      {Object.entries(emailConfig.modelos || {}).map(([chave, modelo]: any) => (
                        <option key={chave} value={`modelo:${chave}`}>
                          {modelo.rotulo}{modelo.personalizado ? ' (personalizado)' : ''}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </CampoParametro>
                {emailDraft && (
                  <>
                    {!emailTipo.startsWith('modelo:') && (
                      <p className="m-0 text-[13px] text-gray-500">
                        Variáveis permitidas: {(emailConfig.templates?.[emailTipo]?.variaveis || [])
                          .map((v: string) => `{{${v}}}`).join(' ')}
                        {emailConfig.templates?.[emailTipo]?.obrigatorio
                          ? ' Este e-mail não pode ser desativado e precisa manter os links de decisão do gestor.'
                          : ''}
                      </p>
                    )}
                    {emailTipo.startsWith('modelo:') && (
                      <p className="m-0 text-[13px] text-gray-500">
                        Variáveis permitidas: {'{codigo} {titulo} {solicitante}'}. O analista pode ajustar o texto antes de enviar.
                      </p>
                    )}
                    <CampoParametro label="Assunto">
                      <input className={classeCampo} value={emailDraft.assunto || ''}
                        onChange={(e) => setEmailDraft({ ...emailDraft, assunto: e.target.value })} />
                    </CampoParametro>
                    <CampoParametro label="Texto do e-mail">
                      <textarea className={classeCampo} rows={7} value={emailDraft.corpo || ''}
                        onChange={(e) => setEmailDraft({ ...emailDraft, corpo: e.target.value })} />
                    </CampoParametro>
                    {!emailTipo.startsWith('modelo:') && (
                      <label className="flex min-h-11 items-center gap-2 text-sm font-semibold text-gray-700">
                        <input type="checkbox" className="h-4 w-4"
                          checked={emailDraft.ativo !== false}
                          disabled={Boolean(emailConfig.templates?.[emailTipo]?.obrigatorio)}
                          onChange={(e) => setEmailDraft({ ...emailDraft, ativo: e.target.checked })} />
                        Enviar este e-mail automaticamente
                      </label>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      <button type="button" className={classeBotaoPrimario} onClick={() => void salvarEmailTemplate(false)}>
                        Salvar texto
                      </button>
                      <button type="button" className={classeBotao} onClick={() => void preverEmailTemplate()}>
                        Prévia (sem enviar)
                      </button>
                      <button type="button" className={classeBotao} onClick={() => void salvarEmailTemplate(true)}>
                        Restaurar padrão
                      </button>
                    </div>
                    {emailMsg && <p className="m-0 text-sm font-semibold text-gray-700" role="status">{emailMsg}</p>}
                    {emailPrevia && (
                      <div className="rounded-md border border-gray-200 bg-white p-3">
                        <p className="m-0 text-xs font-bold uppercase tracking-wide text-gray-500">Prévia com valores de exemplo — nada foi enviado</p>
                        <p className="mb-1 mt-2 font-bold text-gray-800">{emailPrevia.assunto}</p>
                        <p className="m-0 whitespace-pre-wrap text-sm text-gray-700">{emailPrevia.corpo}</p>
                      </div>
                    )}
                  </>
                )}
              </div>
              <ul className="mb-0 mt-3 list-disc space-y-0.5 pl-5 text-sm text-gray-600">
                {(emailConfig.automatico || []).map((item: string) => <li key={item}>{item}</li>)}
              </ul>
            </>
          )}
        </section>
      )}
      {area === 'novo' && formularioAbertura}
      {area !== 'fila' ? null : carregando ? (
        <p className="py-8 text-center text-sm text-gray-500">Carregando chamados…</p>
      ) : ehFila ? renderFila() : (
        <div className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
          {visiveis.length === 0 ? (
            <div className="p-8 text-center">
              <TicketIcon className="mx-auto mb-2 text-green-700" size={22} aria-hidden="true" />
              <p className="text-sm text-gray-500">Nenhum chamado aqui. Abra um chamado pelo botão acima.</p>
            </div>
          ) : visiveis.map((t) => (
            <article key={t.id} role="button" tabIndex={0}
              aria-label={`Abrir chamado ${t.codigo}: ${t.assunto}`}
              className="flex cursor-pointer flex-wrap items-center gap-2 border-b border-gray-100 px-3 py-2 outline-none last:border-0 hover:bg-green-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-green-600"
              onClick={() => void carregarDetalhe(t.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void carregarDetalhe(t.id); }
              }}>
              <span className="rounded px-1.5 py-0.5 text-[11px] font-bold text-white" style={{ background: SETORES[t.setor] || '#666' }}>{t.setor}</span>
              <div className="min-w-0 flex-1">
                <span className="font-semibold text-gray-800">{t.codigo} · {t.assunto}</span>
                <p className="m-0 text-xs text-gray-500">
                  Status: {statusRotulo[t.status] || t.status}
                  {t.responsavel_nome
                    ? ` · Analista responsável: ${t.responsavel_nome}`
                    : ' · aguardando analista responsável'}
                </p>
              </div>
              <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${slaClasse(t)}`}>
                <Clock size={12} aria-hidden="true" />{slaTexto(t)}
              </span>
            </article>
          ))}
        </div>
      )}
      {detalhe && (
        <>
          <div className="fixed inset-0 z-[70] bg-black/50" onClick={fecharDetalhe} aria-hidden="true" />
          <aside
            role="dialog" aria-modal="true" aria-label={`Chamado ${detalhe.codigo}`}
            className="fixed left-1/2 top-1/2 z-[80] flex h-[calc(100svh-24px)] w-[min(1180px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-gray-200 bg-gray-50 shadow-2xl"
          >
            {renderDetalhe()}
          </aside>
        </>
      )}
      {renderMenu()}
      {renderSobre()}
    </div>
  );
};
