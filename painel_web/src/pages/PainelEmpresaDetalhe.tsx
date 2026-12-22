import InputSenha from '../components/InputSenha';
import { senhaValida } from '../utils/senha';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, Archive, ArchiveRestore, ArrowLeft, Ban, CalendarClock, Check,
  CreditCard, ExternalLink, FileText, History, KeyRound, Receipt, ShieldAlert,
  Settings, TowerControl, Trash2, Truck, Unlock, UserPlus, Users, X,
} from 'lucide-react';
import api from '../api';
import { ErroCarregamento } from '../components/ErroCarregamento';
import { ResumoCard } from '../components/ResumoCard';
import { CampoParametro, classeCampoParametro } from '../components/CardParametros';
import { TorreControle } from './TorreControle';
import {
  contratoPrincipal, estadoAssinatura, formatData, formatDia, mensagemApi, trialVencido,
  type DadosContratacao, type EventoContratacao, type SignatarioContratacao,
} from './PainelEmpresas';
import { maskCNPJ, maskCPF, maskPhone } from '../utils/masks';
import { PLACEHOLDER_TELEFONE } from '../utils/telefone';
import { comContextoEmpresa, modoTrabalhoAtivo } from '../utils/empresaDeepLink';
import { useAuth } from '../contexts/AuthContext';

// Subpágina da empresa (Lote 4, 2026-12-14) — prévia aprovada por Jordão.
// A lista de Empresas virou compacta e clicável, sem botões-ícone: TODAS
// as ações da conta vivem aqui, agrupadas por risco e com rótulo de texto.
// Métricas, gráfico e pendências são clicáveis e levam à resolução.
// Histórico/Acerto/Torre/Auditoria abrem já filtrados e travados nesta
// empresa (?empresa=). Modo de trabalho abre em outra aba por link real
// (?modo=trabalho), com registro + notificação ao assumir.

type Aba = 'operacao' | 'pessoas' | 'financeiro' | 'relatorios' | 'auditoria' | 'conta';
const ABAS: { id: Aba; rotulo: string }[] = [
  { id: 'operacao', rotulo: 'Operação' },
  { id: 'pessoas', rotulo: 'Pessoas' },
  { id: 'financeiro', rotulo: 'Financeiro' },
  { id: 'relatorios', rotulo: 'Relatórios' },
  { id: 'auditoria', rotulo: 'Auditoria' },
  { id: 'conta', rotulo: 'Conta' },
];

const classeBotaoRotina = 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-4 py-2 text-sm font-semibold text-green-900 outline-none transition hover:bg-green-100 focus-visible:ring-2 focus-visible:ring-green-600 disabled:opacity-50';
const classeBotaoSensivel = 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900 outline-none transition hover:bg-amber-100 focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50';
const classeBotaoRisco = 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-red-300 bg-red-50 px-4 py-2 text-sm font-semibold text-red-800 outline-none transition hover:bg-red-100 focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-50';
const classeCartao = 'rounded-2xl border border-gray-100 bg-white p-4 shadow-sm';

function GrupoAcoes({ titulo, descricao, children }: { titulo: string; descricao: string; children: React.ReactNode }) {
  return (
    <section className={classeCartao} aria-label={titulo}>
      <h3 className="text-sm font-bold uppercase tracking-wide text-gray-700">{titulo}</h3>
      <p className="mb-3 text-xs text-gray-500">{descricao}</p>
      <div className="flex flex-wrap gap-2">{children}</div>
    </section>
  );
}

export const PainelEmpresaDetalhe: React.FC = () => {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const emModoTrabalho = modoTrabalhoAtivo(searchParams.toString() ? `?${searchParams.toString()}` : '', user?.is_super_admin === true);
  const abaParam = searchParams.get('aba') as Aba | null;
  const aba: Aba = ABAS.some((a) => a.id === abaParam) ? (abaParam as Aba) : 'operacao';
  const irParaAba = (nova: Aba) => {
    const params = new URLSearchParams(searchParams);
    params.set('aba', nova);
    setSearchParams(params);
  };

  const [empresa, setEmpresa] = useState<any>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; tipo: 'sucesso' | 'erro' } | null>(null);
  const [planos, setPlanos] = useState<any[]>([]);
  const [admins, setAdmins] = useState<any[] | null>(null);
  const [motoristasQtd, setMotoristasQtd] = useState<number | null>(null);
  const [torreResumo, setTorreResumo] = useState<any>(null);
  const [eventosAuditoria, setEventosAuditoria] = useState<any[] | null>(null);

  // Formulário de edição (direção B: campo padronizado, alvo ≥44px, foco verde)
  const [form, setForm] = useState({ nome: '', cnpj: '', email: '', telefone: '', plano_id: '' });
  const [salvando, setSalvando] = useState(false);
  const [qcValue, setQcValue] = useState('');
  const [qcPreview, setQcPreview] = useState<any>(null);
  const [qcMsg, setQcMsg] = useState('');
  const [qcLoading, setQcLoading] = useState(false);
  const [qcConfirmarAbaixo, setQcConfirmarAbaixo] = useState(false);
  const [qcMotivo, setQcMotivo] = useState('');
  // Conversão guiada de tipo de conta (Lote 5, só super-admin nesta tela)
  const [convAberta, setConvAberta] = useState(false);
  const [convPlanoId, setConvPlanoId] = useState('');
  const [convQuantidade, setConvQuantidade] = useState('');
  const [convMotivo, setConvMotivo] = useState('');
  const [convConfirmacao, setConvConfirmacao] = useState('');
  const [convVigencia, setConvVigencia] = useState('');
  const [convPre, setConvPre] = useState<any>(null);
  const [convMsg, setConvMsg] = useState('');
  const [convLoading, setConvLoading] = useState(false);

  // Modais de ação (mesmas APIs da antiga lista; só mudou o lugar)
  const [modal, setModal] = useState<null | 'trial' | 'prazo' | 'arquivar' | 'excluir' | 'assinatura' | 'reset-senha' | 'contratacao'>(null);
  const [customDate, setCustomDate] = useState('');
  const [confirmAtivo, setConfirmAtivo] = useState(false);
  const [prazoInfo, setPrazoInfo] = useState<any>(null);
  const [prazoLoading, setPrazoLoading] = useState(false);
  const [prazoData, setPrazoData] = useState('');
  const [prazoMotivo, setPrazoMotivo] = useState('');
  const [archiveMotivo, setArchiveMotivo] = useState('');
  const [assinaturaEnviando, setAssinaturaEnviando] = useState(false);
  const [novaSenha, setNovaSenha] = useState('');
  const [agindo, setAgindo] = useState(false);
  const assumindoRef = useRef(false);

  // Contratação comercial
  const [contratacaoDados, setContratacaoDados] = useState<DadosContratacao | null>(null);
  const [contratacaoLoading, setContratacaoLoading] = useState(false);
  const [contratacaoEnviando, setContratacaoEnviando] = useState(false);
  const [reenvioResultado, setReenvioResultado] = useState<{ enviado: boolean; link?: string; email_mascarado?: string | null; ja_concluido?: boolean } | null>(null);
  const [matopibaSenha, setMatopibaSenha] = useState('');
  const [matopibaCodigo, setMatopibaCodigo] = useState('');
  const [matopibaConsentimento, setMatopibaConsentimento] = useState(false);
  const [matopibaPoderes, setMatopibaPoderes] = useState(false);
  const [matopibaDesafio, setMatopibaDesafio] = useState<{ email_mascarado?: string } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const carregarEmpresa = useCallback(async () => {
    setCarregando(true);
    setErro(null);
    try {
      const { data } = await api.get(`/painel-admin/empresas/${id}`);
      setEmpresa(data);
      setForm({
        nome: data.nome || '', cnpj: data.cnpj || '', email: data.email_contato || '',
        telefone: data.telefone_contato || '', plano_id: data.plano_id || '',
      });
      setQcValue(data.quantidade_contratada != null ? String(data.quantidade_contratada) : '');
    } catch (err: any) {
      setErro(err?.response?.status === 404 ? 'Empresa não encontrada. Ela pode ter sido excluída.' : 'Não foi possível carregar esta empresa.');
    } finally {
      setCarregando(false);
    }
  }, [id]);

  useEffect(() => { void carregarEmpresa(); }, [carregarEmpresa]);

  useEffect(() => {
    let vivo = true;
    api.get('/painel-admin/planos').then((r) => { if (vivo) setPlanos(r.data || []); }).catch(() => {});
    api.get(`/admin/usuarios?empresa_id=${id}`)
      .then((r) => { if (vivo) setAdmins((r.data || []).filter((u: any) => u.tipo === 'admin' && u.empresa_id === id)); })
      .catch(() => { if (vivo) setAdmins(null); });
    api.get('/admin/motoristas', { params: { empresa_id: id } })
      .then((r) => { if (vivo) setMotoristasQtd((r.data || []).length); })
      .catch(() => { if (vivo) setMotoristasQtd(null); });
    const hoje = new Date();
    const inicio = new Date(hoje.getFullYear(), hoje.getMonth(), 1).toISOString().slice(0, 10);
    const fim = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).toISOString().slice(0, 10);
    api.get('/relatorios/torre-controle', { params: { empresa_id: id, inicio, fim } })
      .then((r) => { if (vivo) setTorreResumo(r.data?.resumo || null); })
      .catch(() => { if (vivo) setTorreResumo(null); });
    const de = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const ate = hoje.toISOString().slice(0, 10);
    api.get('/relatorios/auditoria-operadores', { params: { empresa_id: id, de, ate, limite: 5 } })
      .then((r) => { if (vivo) setEventosAuditoria(r.data?.eventos || r.data?.itens || []); })
      .catch(() => { if (vivo) setEventosAuditoria(null); });
    return () => { vivo = false; };
  }, [id]);

  const isAutonomo = empresa?.tipo === 'autonomo';
  const assinatura = empresa ? estadoAssinatura(empresa) : null;

  const pendencias = useMemo(() => {
    if (!empresa) return [];
    const lista: { rotulo: string; detalhe: string; aba: Aba }[] = [];
    if (admins !== null && admins.length === 0) lista.push({ rotulo: 'Sem administrador', detalhe: 'A conta não tem quem administre o acesso.', aba: 'pessoas' });
    if (empresa.trial_ends_at && trialVencido(empresa.trial_ends_at)) lista.push({ rotulo: 'Trial vencido', detalhe: `Venceu em ${formatData(empresa.trial_ends_at)}.`, aba: 'financeiro' });
    if (assinatura?.showAction) lista.push({ rotulo: assinatura.label, detalhe: 'Assinatura do plano ainda não está ativa.', aba: 'financeiro' });
    if (!empresa.plano_id) lista.push({ rotulo: 'Sem plano', detalhe: 'Nenhum plano vinculado à conta.', aba: 'financeiro' });
    if (empresa.status === 'suspenso') lista.push({ rotulo: 'Conta suspensa', detalhe: 'Usuários sem acesso até a reativação.', aba: 'conta' });
    if (empresa.arquivada_em) lista.push({ rotulo: 'Conta arquivada', detalhe: `Arquivada em ${formatData(empresa.arquivada_em)}; fora da operação.`, aba: 'conta' });
    if (torreResumo?.criticos > 0) lista.push({ rotulo: `${torreResumo.criticos} alerta(s) crítico(s) na Torre`, detalhe: 'Viagens do mês precisando de intervenção.', aba: 'operacao' });
    return lista;
  }, [empresa, admins, assinatura, torreResumo]);

  // ---------- ações ----------
  async function salvarDados() {
    if (salvando || !empresa) return;
    if (!form.nome.trim()) { setToast({ message: 'Nome é obrigatório', tipo: 'erro' }); return; }
    const emailTrim = form.email.trim();
    if (emailTrim && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim)) { setToast({ message: 'E-mail inválido', tipo: 'erro' }); return; }
    setSalvando(true);
    try {
      await api.put(`/painel-admin/empresas/${id}`, {
        nome: form.nome, cnpj: form.cnpj, email: form.email, telefone: form.telefone,
        plano_id: form.plano_id || null,
        remover_plano: !!(empresa.plano_id && !form.plano_id),
      });
      setToast({ message: 'Empresa atualizada!', tipo: 'sucesso' });
      await carregarEmpresa();
    } catch (err: any) {
      setToast({ message: err?.response?.data?.message || 'Não foi possível salvar a conta.', tipo: 'erro' });
    } finally { setSalvando(false); }
  }

  async function suspenderOuReativar() {
    if (!empresa || agindo) return;
    const acao = empresa.status === 'suspenso' ? 'Reativar' : 'Suspender';
    if (!window.confirm(`${acao} a empresa "${empresa.nome}"? ${empresa.status === 'suspenso' ? 'Ela volta a acessar o sistema.' : 'Os usuários dela perdem o acesso até a reativação.'}`)) return;
    setAgindo(true);
    try {
      await api.put(`/painel-admin/empresas/${id}`, { status: empresa.status === 'suspenso' ? 'ativo' : 'suspenso' });
      setToast({ message: 'Status alterado!', tipo: 'sucesso' });
      await carregarEmpresa();
    } catch { setToast({ message: 'Erro ao alterar status', tipo: 'erro' }); }
    finally { setAgindo(false); }
  }

  async function confirmarArquivar() {
    if (!empresa || agindo) return;
    const arquivando = !empresa.arquivada_em;
    setAgindo(true);
    try {
      await api.put(`/painel-admin/empresas/${id}`, arquivando ? { arquivar: true, motivo: archiveMotivo.trim() || null } : { arquivar: false });
      setToast({ message: arquivando ? 'Conta arquivada!' : 'Conta restaurada!', tipo: 'sucesso' });
      setModal(null); setArchiveMotivo('');
      await carregarEmpresa();
    } catch { setToast({ message: arquivando ? 'Erro ao arquivar' : 'Erro ao restaurar', tipo: 'erro' }); }
    finally { setAgindo(false); }
  }

  async function excluir() {
    if (agindo) return;
    setAgindo(true);
    try {
      await api.delete(`/painel-admin/empresas/${id}`);
      navigate('/painel-administrativo/empresas');
    } catch { setToast({ message: 'Erro ao excluir', tipo: 'erro' }); setAgindo(false); }
  }

  async function aplicarTrial(body: { dias?: number; trial_ends_at?: string }) {
    if (agindo) return;
    setAgindo(true);
    try {
      const resp = await api.patch(`/painel-admin/empresas/${id}/trial`, body);
      setToast({ message: 'Trial atualizado até ' + formatData(resp.data?.trial_ends_at) + '!', tipo: 'sucesso' });
      setModal(null); setCustomDate(''); setConfirmAtivo(false);
      await carregarEmpresa();
    } catch (err: any) {
      setToast({ message: err?.response?.data?.message || 'Erro ao atualizar trial', tipo: 'erro' });
    } finally { setAgindo(false); }
  }

  async function abrirPrazo() {
    setModal('prazo'); setPrazoInfo(null); setPrazoData(''); setPrazoMotivo(''); setPrazoLoading(true);
    try {
      const { data } = await api.get(`/painel-admin/empresas/${id}/prazo-suspensao`);
      setPrazoInfo(data);
    } catch (err: any) {
      setToast({ message: err?.response?.data?.message || 'Erro ao carregar prazo', tipo: 'erro' });
    } finally { setPrazoLoading(false); }
  }

  async function concederPrazo() {
    if (agindo) return;
    setAgindo(true);
    try {
      await api.patch(`/painel-admin/empresas/${id}/prazo-suspensao`, { prazo_ate: prazoData, motivo: prazoMotivo.trim() });
      setToast({ message: 'Prazo concedido até ' + formatDia(prazoData) + '!', tipo: 'sucesso' });
      setModal(null); await carregarEmpresa();
    } catch (err: any) {
      setToast({ message: err?.response?.data?.message || 'Erro ao conceder prazo', tipo: 'erro' });
    } finally { setAgindo(false); }
  }

  async function removerPrazo() {
    if (agindo) return;
    setAgindo(true);
    try {
      await api.delete(`/painel-admin/empresas/${id}/prazo-suspensao`);
      setToast({ message: 'Prazo removido.', tipo: 'sucesso' });
      setModal(null); await carregarEmpresa();
    } catch (err: any) {
      setToast({ message: err?.response?.data?.message || 'Erro ao remover prazo', tipo: 'erro' });
    } finally { setAgindo(false); }
  }

  async function resetarSenhaAdmin() {
    if (agindo) return;
    if (!novaSenha || !senhaValida(novaSenha)) { setToast({ message: 'A nova senha precisa de pelo menos 8 caracteres, com letras e números.', tipo: 'erro' }); return; }
    if (!admins || admins.length === 0) { setToast({ message: 'Nenhum admin encontrado para esta empresa.', tipo: 'erro' }); return; }
    setAgindo(true);
    try {
      await api.post(`/admin/usuarios/${admins[0].id}/reset-senha`, { nova_senha: novaSenha });
      setToast({ message: `Senha do admin de "${empresa.nome}" resetada!`, tipo: 'sucesso' });
      setModal(null); setNovaSenha('');
    } catch { setToast({ message: 'Erro ao resetar senha.', tipo: 'erro' }); }
    finally { setAgindo(false); }
  }

  async function previewQuantidade() {
    const q = Number(qcValue);
    setQcMsg('');
    if (!Number.isInteger(q) || q < 1) { setQcMsg('Informe um inteiro ≥ 1.'); return; }
    setQcLoading(true);
    try {
      const { data } = await api.get(`/painel-admin/empresas/${id}/valor-efetivo?quantidade=${q}`);
      setQcPreview(data);
    } catch (err: any) { setQcMsg(err?.response?.data?.message || 'Não foi possível calcular.'); }
    finally { setQcLoading(false); }
  }

  async function aplicarQuantidade() {
    const q = Number(qcValue);
    if (!Number.isInteger(q) || q < 1) { setQcMsg('Informe um inteiro ≥ 1.'); return; }
    setQcLoading(true); setQcMsg('');
    try {
      const { data } = await api.patch(`/painel-admin/empresas/${id}/quantidade-contratada`, {
        quantidade_contratada: q,
        motivo: qcMotivo.trim() || 'ajuste_painel',
        confirmar_abaixo_do_uso: qcConfirmarAbaixo,
      });
      setQcPreview(data);
      setQcMsg(data.abaixo_do_uso
        ? 'Quantidade aplicada abaixo do uso atual: nenhum motorista foi removido, mas novos só entram quando o uso couber no contratado.'
        : 'Quantidade aplicada. Sync Asaas marcado (vale para a próxima competência).');
      await carregarEmpresa();
    } catch (err: any) {
      const d = err?.response?.data;
      setQcMsg(d?.requer_negociacao ? (d.message || 'Acima do limite — negociação.') : (d?.message || 'Não foi possível aplicar.'));
    } finally { setQcLoading(false); }
  }

  const tipoDestinoConversao = isAutonomo ? 'transportadora' : 'autonomo';
  async function preChecarConversao() {
    setConvLoading(true); setConvMsg('');
    try {
      const params: Record<string, string> = { tipo_destino: tipoDestinoConversao };
      if (convPlanoId) params.plano_id = convPlanoId;
      if (convQuantidade) params.quantidade_contratada = convQuantidade;
      if (convVigencia) params.vigencia = convVigencia;
      const { data } = await api.get(`/painel-admin/empresas/${id}/conversao-tipo/pre-checagens`, { params });
      setConvPre(data);
    } catch (err: any) { setConvMsg(err?.response?.data?.message || 'Não foi possível pré-checar a conversão.'); }
    finally { setConvLoading(false); }
  }
  async function aplicarConversao() {
    if (convLoading) return;
    setConvLoading(true); setConvMsg('');
    try {
      const { data } = await api.post(`/painel-admin/empresas/${id}/conversao-tipo`, {
        tipo_destino: tipoDestinoConversao,
        plano_id: convPlanoId || null,
        quantidade_contratada: convQuantidade ? Number(convQuantidade) : null,
        motivo: convMotivo.trim(),
        confirmacao: convConfirmacao.trim(),
        vigencia: convVigencia || null,
      });
      setConvMsg(data.imediata
        ? 'Conta convertida. Nenhuma cobrança foi gerada nesta conversão.'
        : `Conversão agendada para ${String(data.vigencia).slice(0, 10)}. Nenhuma cobrança foi gerada.`);
      setConvPre(null);
      await carregarEmpresa();
    } catch (err: any) {
      const d = err?.response?.data;
      setConvMsg((d?.bloqueios && d.bloqueios.join(' ')) || d?.message || 'Não foi possível converter a conta.');
    } finally { setConvLoading(false); }
  }

  // Contratação (mesmo fluxo da antiga lista)
  const carregarContratacao = useCallback(async () => {
    setContratacaoLoading(true);
    try {
      const { data } = await api.get(`/painel-admin/empresas/${id}/contratacao`);
      setContratacaoDados(data);
    } catch (err: unknown) {
      setToast({ message: mensagemApi(err, 'Erro ao carregar contratação.'), tipo: 'erro' });
    } finally { setContratacaoLoading(false); }
  }, [id]);

  async function abrirContratacao() {
    setModal('contratacao');
    setContratacaoDados(null);
    setMatopibaSenha(''); setMatopibaCodigo('');
    setMatopibaConsentimento(false); setMatopibaPoderes(false); setMatopibaDesafio(null);
    await carregarContratacao();
  }

  async function uploadContratoAssinado(file: File) {
    const contrato = contratoPrincipal(contratacaoDados?.propostas?.[0]);
    if (!contrato) return;
    const formData = new FormData();
    formData.append('arquivo', file);
    setContratacaoEnviando(true);
    try {
      await api.post(`/painel-admin/empresas/${id}/contratos/${contrato.id}/upload-assinado`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120000,
      });
      setToast({ message: 'Contrato assinado recebido.', tipo: 'sucesso' });
      await carregarContratacao();
    } catch (err: unknown) { setToast({ message: mensagemApi(err, 'Erro ao enviar contrato.'), tipo: 'erro' }); }
    finally { setContratacaoEnviando(false); }
  }

  async function aceitarContratoManual() {
    const contrato = contratoPrincipal(contratacaoDados?.propostas?.[0]);
    if (!contrato) return;
    setContratacaoEnviando(true);
    try {
      await api.post(`/painel-admin/empresas/${id}/contratos/${contrato.id}/aceitar-manual`);
      setToast({ message: 'Aceite manual registrado.', tipo: 'sucesso' });
      await carregarContratacao();
    } catch (err: unknown) { setToast({ message: mensagemApi(err, 'Erro ao registrar aceite.'), tipo: 'erro' }); }
    finally { setContratacaoEnviando(false); }
  }

  async function reenviarAssinaturaCliente() {
    const contrato = contratoPrincipal(contratacaoDados?.propostas?.[0]);
    if (!contrato) return;
    setContratacaoEnviando(true); setReenvioResultado(null);
    try {
      const { data } = await api.post(`/painel-admin/empresas/${id}/contratos/${contrato.id}/reenviar-assinatura`);
      setReenvioResultado(data);
      if (data?.ja_concluido) setToast({ message: 'Contrato já concluído; não há assinatura pendente.', tipo: 'sucesso' });
      else if (data?.enviado) setToast({ message: `Lembrete enviado ao cliente (${data.email_mascarado || 'e-mail'}).`, tipo: 'sucesso' });
      else setToast({ message: 'E-mail indisponível agora. Copie o link e envie ao cliente.', tipo: 'erro' });
    } catch (err: unknown) { setToast({ message: mensagemApi(err, 'Erro ao reenviar assinatura.'), tipo: 'erro' }); }
    finally { setContratacaoEnviando(false); }
  }

  async function abrirContratoAssinadoAdmin() {
    const contrato = contratoPrincipal(contratacaoDados?.propostas?.[0]);
    if (!contrato) return;
    setContratacaoEnviando(true);
    try {
      const { data } = await api.get(`/painel-admin/empresas/${id}/contratos/${contrato.id}/assinado-url`);
      if (data?.url) window.open(data.url, '_blank', 'noopener,noreferrer');
    } catch (err: unknown) { setToast({ message: mensagemApi(err, 'Contrato assinado ainda não disponível.'), tipo: 'erro' }); }
    finally { setContratacaoEnviando(false); }
  }

  async function solicitarCodigoMatopiba() {
    const contrato = contratoPrincipal(contratacaoDados?.propostas?.[0]);
    if (!contrato || !matopibaSenha.trim()) return;
    setContratacaoEnviando(true);
    try {
      const { data } = await api.post(`/painel-admin/empresas/${id}/contratos/${contrato.id}/assinatura-matopiba/desafio`, { senha: matopibaSenha });
      setMatopibaDesafio({ email_mascarado: data?.email_mascarado });
      setToast({ message: 'Código enviado para assinatura Matopiba.', tipo: 'sucesso' });
      await carregarContratacao();
    } catch (err: unknown) { setToast({ message: mensagemApi(err, 'Erro ao enviar código.'), tipo: 'erro' }); }
    finally { setContratacaoEnviando(false); }
  }

  async function confirmarAssinaturaMatopiba() {
    const contrato = contratoPrincipal(contratacaoDados?.propostas?.[0]);
    if (!contrato) return;
    setContratacaoEnviando(true);
    try {
      await api.post(`/painel-admin/empresas/${id}/contratos/${contrato.id}/assinatura-matopiba/confirmar`, {
        codigo: matopibaCodigo, consentimento_aceito: matopibaConsentimento, declaracao_poderes: matopibaPoderes,
      });
      setMatopibaSenha(''); setMatopibaCodigo('');
      setMatopibaConsentimento(false); setMatopibaPoderes(false); setMatopibaDesafio(null);
      setToast({ message: 'Assinatura Matopiba registrada.', tipo: 'sucesso' });
      await carregarContratacao();
    } catch (err: unknown) { setToast({ message: mensagemApi(err, 'Erro ao confirmar assinatura.'), tipo: 'erro' }); }
    finally { setContratacaoEnviando(false); }
  }

  // Link real para outra aba; o clique registra + notifica (dedupe no
  // backend segura duplo clique). Se o registro falhar, avisamos aqui —
  // a aba nova continua com as mesmas permissões, nada é concedido.
  function registrarModoTrabalho() {
    if (assumindoRef.current) return;
    assumindoRef.current = true;
    api.post(`/painel-admin/empresas/${id}/modo-trabalho`)
      .then(() => setToast({ message: 'Modo de trabalho registrado e empresa notificada.', tipo: 'sucesso' }))
      .catch(() => setToast({ message: 'A aba abriu, mas o registro do modo de trabalho falhou. Tente de novo.', tipo: 'erro' }))
      .finally(() => { assumindoRef.current = false; });
  }

  if (carregando) return <p className="p-8 text-center text-sm text-gray-400">Carregando empresa…</p>;
  if (erro || !empresa) {
    return (
      <div className="space-y-3">
        <Link to="/painel-administrativo/empresas" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-green-800 underline underline-offset-2">
          <ArrowLeft size={16} aria-hidden="true" /> Voltar para Empresas e Autônomos
        </Link>
        <ErroCarregamento mensagem={erro || 'Empresa não encontrada.'} onTentar={carregarEmpresa} />
      </div>
    );
  }

  const categoriasPermitidas = isAutonomo ? ['autonomo', 'ambos'] : ['empresa', 'ambos'];
  const planosAtivos = planos.filter((p: any) => p.ativo !== false && categoriasPermitidas.includes(String(p.categoria || 'ambos')));
  const opcoesPlano = form.plano_id && !planosAtivos.some((p: any) => p.id === form.plano_id)
    ? [{ id: form.plano_id, nome: empresa.planos?.nome || 'Plano atual', preco_mensal: empresa.planos?.preco_mensal || 0, ativo: false }, ...planosAtivos]
    : planosAtivos;
  const documentLabel = isAutonomo ? 'CPF' : 'CNPJ';
  const documentMask = isAutonomo ? maskCPF : maskCNPJ;
  const hrefTrabalho = comContextoEmpresa(`/painel-administrativo/empresas/${id}`, id, true);
  const barras = torreResumo
    ? [
        { rotulo: 'Críticos', valor: torreResumo.criticos || 0, cor: 'bg-red-500', nivel: 'critico' },
        { rotulo: 'Atenção', valor: torreResumo.atencao || 0, cor: 'bg-amber-500', nivel: 'atencao' },
        { rotulo: 'Sem alertas', valor: torreResumo.ok || 0, cor: 'bg-green-600', nivel: 'ok' },
        { rotulo: 'Consulta', valor: torreResumo.informativos || 0, cor: 'bg-gray-400', nivel: 'informativo' },
      ]
    : [];
  const maxBarra = Math.max(1, ...barras.map((b) => b.valor));

  return (
    <div className="space-y-4 animate-fade-in">
      {toast && (
        <div className={`fixed top-6 right-6 z-[100] flex items-center gap-2 px-5 py-3 rounded-xl shadow-2xl text-sm font-bold ${toast.tipo === 'sucesso' ? 'bg-green-600 text-white' : 'bg-red-600 text-white'}`}>
          {toast.tipo === 'sucesso' ? <Check size={18} /> : <AlertTriangle size={18} />}
          <span>{toast.message}</span>
          <button onClick={() => setToast(null)} title="Fechar" aria-label="Fechar notificação" className="ml-1 p-0.5 rounded-full hover:bg-white/20"><X size={16} /></button>
        </div>
      )}

      <header className={classeCartao}>
        <Link to="/painel-administrativo/empresas" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-green-800 underline underline-offset-2">
          <ArrowLeft size={16} aria-hidden="true" /> Empresas e Autônomos
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-800">{empresa.nome}</h1>
            <p className="text-sm text-gray-500">
              {isAutonomo ? 'Autônomo' : 'Empresa'} · {documentLabel} {empresa.cnpj || '—'} · Plano {empresa.planos?.nome || 'sem plano'}
            </p>
            <p className="mt-1 flex flex-wrap gap-1">
              <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest ${empresa.status === 'ativo' ? 'bg-green-50 text-green-700' : empresa.status === 'trial' ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'}`}>{empresa.status}</span>
              {empresa.arquivada_em && <span className="px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest bg-slate-100 text-slate-600">Arquivada</span>}
              {assinatura && <span className="px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest bg-gray-50 text-gray-600">{assinatura.label}</span>}
              {empresa.trial_ends_at && (
                <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest ${trialVencido(empresa.trial_ends_at) ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'}`}>
                  {trialVencido(empresa.trial_ends_at) ? 'Trial vencido' : `Trial até ${formatData(empresa.trial_ends_at)}`}
                </span>
              )}
            </p>
          </div>
          {!emModoTrabalho && (
            <a
              href={hrefTrabalho}
              target="_blank"
              rel="noopener noreferrer"
              onClick={registrarModoTrabalho}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-4 py-2 text-sm font-semibold text-white outline-none transition hover:bg-green-800 focus-visible:ring-2 focus-visible:ring-green-600"
            >
              <ExternalLink size={16} aria-hidden="true" /> Assumir trabalho em outra aba
            </a>
          )}
        </div>
        <p className="mt-2 text-xs text-gray-500">
          Assumir o trabalho abre esta empresa sem sidebar, com a mesma sessão e permissões do super-admin.
          O ato fica registrado na auditoria e quem administra a conta é notificado.
        </p>
      </header>

      {/* Métricas clicáveis — contador sempre leva à resolução */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <ResumoCard ancora label="Viagens no mês" valor={torreResumo ? String(torreResumo.fretes_total ?? 0) : '—'}
          sub={torreResumo ? `${torreResumo.em_andamento ?? 0} em andamento · ${torreResumo.finalizados ?? 0} finalizadas` : 'Torre indisponível agora'}
          acao="Ver na Torre desta empresa" onClick={() => irParaAba('operacao')} Icon={TowerControl} />
        <ResumoCard label="Alertas críticos" valor={torreResumo ? String(torreResumo.criticos ?? 0) : '—'}
          cor={torreResumo?.criticos > 0 ? 'text-red-700' : undefined} alerta={torreResumo?.criticos > 0}
          acao="Intervir na Torre" onClick={() => irParaAba('operacao')} Icon={AlertTriangle} />
        <ResumoCard label="Motoristas" valor={motoristasQtd === null ? '—' : String(motoristasQtd)}
          acao="Ver pessoas da conta" onClick={() => irParaAba('pessoas')} Icon={Users} />
        <ResumoCard label="Pendências da conta" valor={String(pendencias.length)}
          cor={pendencias.length > 0 ? 'text-amber-700' : 'text-green-700'}
          acao={pendencias.length > 0 ? 'Resolver pendências abaixo' : 'Nenhuma pendência'}
          onClick={() => document.getElementById('pendencias-empresa')?.scrollIntoView({ behavior: 'smooth' })} Icon={ShieldAlert} />
      </div>

      {/* Gráfico clicável: prioridades da Torre no mês */}
      {barras.length > 0 && (
        <section className={classeCartao} aria-label="Viagens do mês por prioridade">
          <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-gray-700">Viagens do mês por prioridade</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {barras.map((b) => (
              <Link
                key={b.nivel}
                to={`${comContextoEmpresa('/relatorios/torre-controle', id, emModoTrabalho)}&nivel=${b.nivel}`}
                className="rounded-xl border border-gray-100 p-3 outline-none transition hover:bg-green-50 focus-visible:ring-2 focus-visible:ring-green-600"
                aria-label={`${b.rotulo}: ${b.valor}. Abrir Torre filtrada`}
              >
                <span className="block text-xs font-semibold uppercase tracking-wide text-gray-500">{b.rotulo}</span>
                <span className="block text-2xl font-bold tabular-nums text-gray-800">{b.valor}</span>
                <span className="mt-2 block h-2 overflow-hidden rounded-full bg-gray-100" aria-hidden="true">
                  <span className={`block h-full rounded-full ${b.cor}`} style={{ width: `${Math.max(b.valor ? 6 : 0, (b.valor / maxBarra) * 100)}%` }} />
                </span>
                <span className="mt-2 block text-xs font-bold text-green-700">Abrir Torre filtrada →</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Pendências clicáveis */}
      <section id="pendencias-empresa" className={classeCartao} aria-label="Pendências da conta">
        <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-gray-700">Pendências</h2>
        {pendencias.length === 0 ? (
          <p className="inline-flex items-center gap-2 text-sm text-green-800"><Check size={16} aria-hidden="true" /> Nenhuma pendência nesta conta.</p>
        ) : (
          <ul className="divide-y divide-gray-50">
            {pendencias.map((p) => (
              <li key={p.rotulo}>
                <button type="button" onClick={() => irParaAba(p.aba)}
                  className="flex min-h-11 w-full items-center justify-between gap-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-green-600">
                  <span>
                    <span className="block text-sm font-semibold text-gray-800">{p.rotulo}</span>
                    <span className="block text-xs text-gray-500">{p.detalhe}</span>
                  </span>
                  <span className="shrink-0 text-xs font-bold text-green-700">Resolver →</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Abas (deep-link ?aba=, voltar do navegador preserva) */}
      <nav className="flex flex-wrap gap-1" aria-label="Seções da empresa" role="tablist">
        {ABAS.map((a) => (
          <button
            key={a.id} type="button" role="tab" aria-selected={aba === a.id}
            onClick={() => irParaAba(a.id)}
            className={`min-h-11 rounded-xl px-4 py-2 text-sm font-semibold outline-none transition focus-visible:ring-2 focus-visible:ring-green-600 ${aba === a.id ? 'bg-green-700 text-white' : 'bg-white text-gray-700 border border-gray-200 hover:bg-green-50'}`}
          >
            {a.rotulo}
          </button>
        ))}
      </nav>

      {aba === 'operacao' && (
        <div className="space-y-4">
          <section className={classeCartao} aria-label="Atalhos de operação">
            <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-gray-700">Operação desta empresa</h2>
            <div className="flex flex-wrap gap-2">
              <Link className={classeBotaoRotina} to={comContextoEmpresa('/relatorios/resumo', id, emModoTrabalho)}><History size={16} aria-hidden="true" /> Histórico de Fretes (travado nesta empresa)</Link>
              <Link className={classeBotaoRotina} to={comContextoEmpresa('/relatorios/acerto-motoristas', id, emModoTrabalho)}><Receipt size={16} aria-hidden="true" /> Acerto de Motoristas (travado nesta empresa)</Link>
              <Link className={classeBotaoRotina} to={comContextoEmpresa('/relatorios/torre-controle', id, emModoTrabalho)}><TowerControl size={16} aria-hidden="true" /> Torre em tela cheia</Link>
              <Link className={classeBotaoRotina} to={comContextoEmpresa('/relatorios/viagens', id, emModoTrabalho)}>Gerenciamento de Fretes</Link>
              <Link className={classeBotaoRotina} to={comContextoEmpresa('/frota', id, emModoTrabalho)}><Truck size={16} aria-hidden="true" /> Frota (travado nesta empresa)</Link>
              <Link className={classeBotaoRotina} to={comContextoEmpresa('/mesa-frete', id, emModoTrabalho)}><Receipt size={16} aria-hidden="true" /> Mesa de Frete (travado nesta empresa)</Link>
              <Link className={classeBotaoRotina} to={comContextoEmpresa('/configuracoes', id, emModoTrabalho)}><Settings size={16} aria-hidden="true" /> Configurações desta empresa</Link>
            </div>
          </section>
          <section className={classeCartao} aria-label="Torre de Controle desta empresa">
            <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-700">Torre de Controle — {empresa.nome}</h2>
            <p className="mb-3 text-xs text-gray-500">Já filtrada por esta empresa, sem seletor de conta.</p>
            <TorreControle empresaIdFixa={id} embutida />
          </section>
        </div>
      )}

      {aba === 'pessoas' && (
        <div className="space-y-4">
          <section className={classeCartao} aria-label="Administradores">
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-gray-700">Administradores ({admins === null ? '—' : admins.length})</h2>
            {admins === null ? (
              <p className="text-sm text-gray-500">Não foi possível carregar os administradores agora.</p>
            ) : admins.length === 0 ? (
              <p className="text-sm font-semibold text-red-600">Sem administrador — crie o primeiro para a conta operar.</p>
            ) : (
              <ul className="divide-y divide-gray-50">
                {admins.map((u: any) => (
                  <li key={u.id} className="flex min-h-11 items-center justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-gray-800">{u.nome || u.email || 'Administrador'}</span>
                      <span className="block truncate text-xs text-gray-500">{u.perfil_acesso_nome || 'Perfil não definido'} · {u.status === 'ativo' ? 'Ativo' : (u.status || 'Status não informado')}</span>
                    </span>
                    <span className="shrink-0 text-xs text-gray-500">{u.email || ''}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-sm text-gray-600">Motoristas vinculados: <strong>{motoristasQtd === null ? '—' : motoristasQtd}</strong></p>
          </section>
          <GrupoAcoes titulo="Ações de rotina" descricao="Cadastro e acesso das pessoas desta conta.">
            <Link className={classeBotaoRotina} to={`/painel-administrativo/usuarios?empresa_id=${id}&openCreate=true&source=empresa-subpagina`}>
              <UserPlus size={16} aria-hidden="true" /> Criar administrador
            </Link>
            <Link className={classeBotaoRotina} to={`/painel-administrativo/usuarios?empresa_id=${id}`}><Users size={16} aria-hidden="true" /> Usuários desta empresa</Link>
            <Link className={classeBotaoRotina} to="/painel-administrativo/motoristas"><Users size={16} aria-hidden="true" /> Motoristas / Autônomos</Link>
          </GrupoAcoes>
          <GrupoAcoes titulo="Ações sensíveis" descricao="Afetam o acesso de outra pessoa; ficam registradas.">
            <button type="button" className={classeBotaoSensivel} onClick={() => { setNovaSenha(''); setModal('reset-senha'); }} disabled={!admins || admins.length === 0}>
              <KeyRound size={16} aria-hidden="true" /> Resetar senha do administrador
            </button>
          </GrupoAcoes>
        </div>
      )}

      {aba === 'financeiro' && (
        <div className="space-y-4">
          <section className={classeCartao} aria-label="Plano e assinatura">
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-gray-700">Plano e assinatura</h2>
            <div className="grid gap-2 text-sm text-gray-700 sm:grid-cols-2">
              <p><strong>Plano:</strong> {empresa.planos?.nome || 'Sem plano'}{empresa.planos?.preco_mensal != null ? ` — R$ ${Number(empresa.planos.preco_mensal).toFixed(2).replace('.', ',')}/mês` : ''}</p>
              <p><strong>Assinatura:</strong> {assinatura?.label}</p>
              <p><strong>Trial:</strong> {empresa.trial_ends_at ? (trialVencido(empresa.trial_ends_at) ? `vencido em ${formatData(empresa.trial_ends_at)}` : `até ${formatData(empresa.trial_ends_at)}`) : 'sem trial definido'}</p>
              <p><strong>Capacidade contratada:</strong> {empresa.quantidade_contratada ?? '—'}</p>
            </div>
          </section>

          {!isAutonomo && form.plano_id && (
            <section className={classeCartao} aria-label="Capacidade contratada">
              <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-700">Capacidade contratada (motoristas)</h2>
              <p className="mb-3 text-xs text-gray-500">Conta motoristas utilizáveis (pendente ou aprovado); caminhões não entram nesta quantidade. Cobrança pela capacidade contratada, não pelo uso. Extras acima da capacidade inclusa do plano.</p>
              <div className="flex flex-wrap items-end gap-2">
                <CampoParametro label="Quantidade">
                  <input type="number" min="1" value={qcValue} onChange={(e) => { setQcValue(e.target.value); setQcPreview(null); }} className={`${classeCampoParametro} w-32`} />
                </CampoParametro>
                <button type="button" onClick={previewQuantidade} disabled={qcLoading} className={classeBotaoRotina}>Prévia do valor</button>
                <button type="button" onClick={aplicarQuantidade} disabled={qcLoading} className={classeBotaoSensivel}>Aplicar quantidade</button>
              </div>
              {qcPreview && (
                <div className="mt-3 text-sm text-gray-700 space-y-0.5">
                  <div>Base: <b>R$ {Number(qcPreview.valor_base ?? 0).toFixed(2)}</b> (inclui {qcPreview.capacidade_inclusa})</div>
                  {qcPreview.quantidade_extra > 0 && <div>Extras: {qcPreview.quantidade_extra} × → <b>R$ {Number(qcPreview.valor_extra ?? 0).toFixed(2)}</b></div>}
                  <div>Total mensal: <b className="text-green-800">R$ {qcPreview.valor_depois != null ? Number(qcPreview.valor_depois).toFixed(2) : '—'}</b></div>
                  {qcPreview.uso_real != null && (
                    <div>Uso real: <b>{qcPreview.uso_real}</b> de <b>{qcPreview.quantidade_contratada}</b> contratado(s)
                      {qcPreview.acima_do_contratado
                        ? <span className="font-semibold text-amber-700"> — acima do contratado em {qcPreview.excedente}; novos motoristas ficam bloqueados até caber.</span>
                        : <span> — {qcPreview.vagas_disponiveis} vaga(s) livre(s).</span>}
                    </div>
                  )}
                  {qcPreview.requer_negociacao && <div className="text-amber-700 font-medium">Acima de {qcPreview.teto_negociacao ?? 40} → sob negociação.</div>}
                  {qcPreview.recomendacao_upgrade && <div className="mt-1 rounded-lg bg-amber-50 border border-amber-200 p-2 text-amber-800 text-xs">{qcPreview.mensagem_upgrade || `Com essa quantidade, o plano ${qcPreview.plano_recomendado_nome} fica mais vantajoso.`}</div>}
                </div>
              )}
              {qcPreview?.acima_do_contratado && (
                <div className="mt-3 space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-amber-900">
                    <input type="checkbox" checked={qcConfirmarAbaixo} onChange={(e) => setQcConfirmarAbaixo(e.target.checked)} className="h-5 w-5" />
                    Confirmo contratar abaixo do uso atual (ninguém é removido; novos motoristas só entram quando o uso couber)
                  </label>
                  <CampoParametro label="Motivo (obrigatório abaixo do uso)">
                    <input type="text" value={qcMotivo} onChange={(e) => setQcMotivo(e.target.value)} className={classeCampoParametro} placeholder="Ex.: redução combinada com o cliente" />
                  </CampoParametro>
                </div>
              )}
              {qcMsg && <p className="mt-2 text-xs text-gray-600">{qcMsg}</p>}
            </section>
          )}

          <GrupoAcoes titulo="Ações de rotina" descricao="Contrato e prazos comerciais desta conta.">
            <button type="button" className={classeBotaoRotina} onClick={abrirContratacao}><FileText size={16} aria-hidden="true" /> Contratação comercial</button>
            <button type="button" className={classeBotaoRotina} onClick={() => { setCustomDate(''); setConfirmAtivo(false); setModal('trial'); }}>
              <CalendarClock size={16} aria-hidden="true" /> Gerenciar trial
            </button>
            <Link className={classeBotaoRotina} to="/painel-administrativo/billing">Billing da plataforma</Link>
            <Link className={classeBotaoRotina} to="/painel-administrativo/financeiro">Financeiro da plataforma</Link>
          </GrupoAcoes>
          <GrupoAcoes titulo="Ações sensíveis" descricao="Mexem com cobrança e suspensão; confirmação e registro sempre.">
            <button type="button" className={classeBotaoSensivel} onClick={abrirPrazo}>
              <ShieldAlert size={16} aria-hidden="true" /> Prazo de suspensão por inadimplência
            </button>
            {assinatura?.showAction && (
              <button type="button" className={classeBotaoSensivel} onClick={() => setModal('assinatura')} disabled={assinaturaEnviando}>
                <CreditCard size={16} aria-hidden="true" /> Configurar assinatura sandbox (piloto)
              </button>
            )}
          </GrupoAcoes>
        </div>
      )}

      {aba === 'relatorios' && (
        <section className={classeCartao} aria-label="Relatórios desta empresa">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-700">Relatórios</h2>
          <p className="mb-3 text-xs text-gray-500">Histórico, Acerto, Torre, Auditoria e Relatórios abrem travados nesta empresa. Rentabilidade é tela geral do super-admin.</p>
          <div className="flex flex-wrap gap-2">
            <Link className={classeBotaoRotina} to={comContextoEmpresa('/relatorios/resumo', id, emModoTrabalho)}><History size={16} aria-hidden="true" /> Histórico de Fretes</Link>
            <Link className={classeBotaoRotina} to={comContextoEmpresa('/relatorios/acerto-motoristas', id, emModoTrabalho)}><Receipt size={16} aria-hidden="true" /> Acerto de Motoristas</Link>
            <Link className={classeBotaoRotina} to={comContextoEmpresa('/relatorios/torre-controle', id, emModoTrabalho)}><TowerControl size={16} aria-hidden="true" /> Torre de Controle</Link>
            <Link className={classeBotaoRotina} to={comContextoEmpresa('/relatorios/auditoria-operadores', id, emModoTrabalho)}>Auditoria de Operadores</Link>
            <Link className={classeBotaoRotina} to={comContextoEmpresa('/relatorios', id, emModoTrabalho)}>Relatórios</Link>
            <Link className={classeBotaoRotina} to="/relatorios/rentabilidade">Rentabilidade (geral)</Link>
          </div>
        </section>
      )}

      {aba === 'auditoria' && (
        <section className={classeCartao} aria-label="Auditoria desta empresa">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-gray-700">Últimos eventos (30 dias)</h2>
          {eventosAuditoria === null ? (
            <p className="text-sm text-gray-500">Não foi possível carregar os eventos agora.</p>
          ) : eventosAuditoria.length === 0 ? (
            <p className="text-sm text-gray-500">Nenhum evento registrado no período.</p>
          ) : (
            <ul className="divide-y divide-gray-50">
              {eventosAuditoria.slice(0, 5).map((ev: any, i: number) => (
                <li key={ev.id || i} className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span className="font-medium text-gray-800">{ev.action || ev.acao || 'Evento'} · {ev.module || ev.modulo || ''}</span>
                  <span className="text-xs text-gray-500">{ev.actor_name || ev.ator_nome || ''} {ev.created_at ? formatData(ev.created_at) : ''}</span>
                </li>
              ))}
            </ul>
          )}
          <Link className={`${classeBotaoRotina} mt-3`} to={comContextoEmpresa('/relatorios/auditoria-operadores', id, emModoTrabalho)}>
            Abrir Auditoria de Operadores desta empresa
          </Link>
        </section>
      )}

      {aba === 'conta' && (
        <div className="space-y-4">
          <section className={classeCartao} aria-label="Dados da conta">
            <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-gray-700">Dados da conta</h2>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <CampoParametro label="Nome da conta">
                <input type="text" className={classeCampoParametro} value={form.nome} onChange={(e) => setForm({ ...form, nome: e.target.value })} />
              </CampoParametro>
              <CampoParametro label={documentLabel}>
                <input type="text" className={classeCampoParametro} value={form.cnpj} onChange={(e) => setForm({ ...form, cnpj: documentMask(e.target.value) })} />
              </CampoParametro>
              <CampoParametro label="E-mail de contato da conta">
                <input type="email" className={classeCampoParametro} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </CampoParametro>
              <CampoParametro label="Telefone de contato da conta">
                <input type="tel" inputMode="tel" autoComplete="tel" placeholder={PLACEHOLDER_TELEFONE} className={classeCampoParametro} value={form.telefone} onChange={(e) => setForm({ ...form, telefone: maskPhone(e.target.value) })} />
              </CampoParametro>
              <CampoParametro label="Plano">
                <select className={classeCampoParametro} value={form.plano_id} onChange={(e) => setForm({ ...form, plano_id: e.target.value })}>
                  <option value="">Sem plano</option>
                  {opcoesPlano.map((p: any) => (
                    <option key={p.id} value={p.id}>{p.nome} — R$ {Number(p.preco_mensal || 0).toFixed(2)}{p.ativo === false ? ' (inativo)' : ''}</option>
                  ))}
                </select>
              </CampoParametro>
              <CampoParametro label="Tipo de conta">
                <input type="text" className={classeCampoParametro} value={isAutonomo ? 'Autônomo' : 'Empresa / Transportadora'} disabled aria-describedby="tipo-conta-ajuda" />
              </CampoParametro>
            </div>
            <p id="tipo-conta-ajuda" className="mt-2 text-xs text-gray-400">O tipo só muda pela conversão guiada abaixo (super-admin, com pré-checagens e registro). Escolher “Sem plano” remove o plano de propósito ao salvar.</p>
            <button type="button" onClick={salvarDados} disabled={salvando} className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-5 py-2 text-sm font-semibold text-white outline-none transition hover:bg-green-800 focus-visible:ring-2 focus-visible:ring-green-600 disabled:opacity-60">
              <Check size={16} aria-hidden="true" /> {salvando ? 'Salvando…' : 'Salvar dados da conta'}
            </button>
          </section>

          <section className={classeCartao} aria-label="Conversão de tipo de conta">
            <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-700">Conversão de tipo de conta</h2>
            <p className="mb-3 text-xs text-gray-500">
              Converter para {isAutonomo ? 'empresa / transportadora' : 'autônomo'} exige pré-checagens, motivo e confirmação digitada.
              Nenhuma cobrança real é gerada na conversão.
              {empresa.tipo_pendente ? ` Já há conversão agendada para ${empresa.tipo_pendente} com vigência em ${String(empresa.tipo_pendente_vigencia || '').slice(0, 10)}.` : ''}
            </p>
            {!convAberta ? (
              <button type="button" className={classeBotaoSensivel} onClick={() => { setConvAberta(true); setConvPre(null); setConvMsg(''); }}>
                Converter tipo de conta…
              </button>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <CampoParametro label="Plano de destino (compatível com o novo tipo)">
                    <select className={classeCampoParametro} value={convPlanoId} onChange={(e) => { setConvPlanoId(e.target.value); setConvPre(null); }}>
                      <option value="">Sem plano na conversão</option>
                      {planos.filter((p: any) => (p.categoria || 'ambos') === 'ambos' || (isAutonomo ? p.categoria === 'empresa' : p.categoria === 'autonomo')).map((p: any) => (
                        <option key={p.id} value={p.id}>{p.nome} — R$ {Number(p.preco_mensal || 0).toFixed(2)}</option>
                      ))}
                    </select>
                  </CampoParametro>
                  <CampoParametro label={isAutonomo ? 'Motoristas contratados' : 'Motoristas contratados (autônomo = 1)'}>
                    <input type="number" min="1" className={classeCampoParametro} value={convQuantidade} disabled={!isAutonomo} placeholder={isAutonomo ? 'Ex.: 5' : '1'} onChange={(e) => { setConvQuantidade(e.target.value); setConvPre(null); }} />
                  </CampoParametro>
                  <CampoParametro label="Vigência (vazio = imediata)">
                    <input type="date" className={classeCampoParametro} value={convVigencia} onChange={(e) => { setConvVigencia(e.target.value); setConvPre(null); }} />
                  </CampoParametro>
                  <CampoParametro label="Motivo da conversão">
                    <input type="text" className={classeCampoParametro} value={convMotivo} onChange={(e) => setConvMotivo(e.target.value)} placeholder="Por que esta conta muda de tipo?" />
                  </CampoParametro>
                  <CampoParametro label={`Digite o nome da empresa para confirmar: ${empresa.nome}`}>
                    <input type="text" className={classeCampoParametro} value={convConfirmacao} onChange={(e) => setConvConfirmacao(e.target.value)} autoComplete="off" />
                  </CampoParametro>
                </div>
                {convPre && (
                  <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700" role="status">
                    <p>Uso real: <b>{convPre.uso_real ?? '—'}</b> motorista(s) · destino: <b>{convPre.tipo_destino}</b> · quantidade: <b>{convPre.quantidade_destino ?? '—'}</b></p>
                    {(convPre.bloqueios || []).map((b: string) => <p key={b} className="font-medium text-red-700">{b}</p>)}
                    {(convPre.avisos || []).map((a: string) => <p key={a} className="text-amber-700">{a}</p>)}
                    {convPre.ok && <p className="font-medium text-green-800">Pré-checagens aprovadas. Confira motivo e confirmação digitada antes de converter.</p>}
                  </div>
                )}
                {convMsg && <p className="text-sm font-medium text-gray-700" role="status">{convMsg}</p>}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={classeBotaoRotina} onClick={preChecarConversao} disabled={convLoading}>Pré-checar conversão</button>
                  <button type="button" className={classeBotaoSensivel} onClick={aplicarConversao} disabled={convLoading || !convMotivo.trim() || !convConfirmacao.trim()}>
                    {convLoading ? 'Convertendo…' : 'Converter conta'}
                  </button>
                  <button type="button" className={classeBotaoRotina} onClick={() => setConvAberta(false)} disabled={convLoading}>Cancelar</button>
                </div>
              </div>
            )}
          </section>

          <GrupoAcoes titulo="Ações sensíveis" descricao="Interrompem ou devolvem o acesso da conta inteira.">
            <button type="button" className={classeBotaoSensivel} onClick={suspenderOuReativar} disabled={agindo}>
              {empresa.status === 'suspenso' ? <><Unlock size={16} aria-hidden="true" /> Reativar empresa</> : <><Ban size={16} aria-hidden="true" /> Suspender empresa</>}
            </button>
          </GrupoAcoes>
          <GrupoAcoes titulo="Zona de risco" descricao="Arquivar tira da operação sem apagar nada e é reversível. Excluir é definitivo.">
            <button type="button" className={classeBotaoRisco} onClick={() => { setArchiveMotivo(''); setModal('arquivar'); }}>
              {empresa.arquivada_em ? <><ArchiveRestore size={16} aria-hidden="true" /> Restaurar conta arquivada</> : <><Archive size={16} aria-hidden="true" /> Arquivar conta</>}
            </button>
            <button type="button" className={classeBotaoRisco} onClick={() => setModal('excluir')}>
              <Trash2 size={16} aria-hidden="true" /> Excluir empresa
            </button>
          </GrupoAcoes>
        </div>
      )}

      {/* ---------- modais ---------- */}
      {modal === 'excluir' && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-6 flex flex-col items-center text-center space-y-4">
              <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center"><AlertTriangle size={32} className="text-red-600" /></div>
              <h3 className="text-xl font-bold text-gray-800">Excluir Empresa</h3>
              <p className="text-gray-500">Remover <strong className="text-gray-800">{empresa.nome}</strong>? Esta ação é definitiva.</p>
            </div>
            <div className="p-4 bg-gray-50 border-t flex justify-end gap-3">
              <button onClick={() => setModal(null)} className="min-h-11 px-5 py-2.5 font-bold text-gray-500 hover:bg-gray-200 rounded-xl">Cancelar</button>
              <button onClick={excluir} disabled={agindo} className="flex min-h-11 items-center px-6 py-2.5 bg-red-600 text-white font-bold rounded-xl shadow hover:bg-red-700 disabled:opacity-50"><Trash2 size={18} className="mr-2" /> Excluir</button>
            </div>
          </div>
        </div>
      )}

      {modal === 'arquivar' && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-6 space-y-4">
              <h3 className="text-xl font-bold text-gray-800 text-center">{empresa.arquivada_em ? 'Restaurar conta' : 'Arquivar conta'}</h3>
              <p className="text-center text-gray-500 text-sm"><strong className="text-gray-800">{empresa.nome}</strong></p>
              {empresa.arquivada_em ? (
                <p className="text-sm text-gray-600 bg-slate-50 rounded-xl p-3">Traz a conta de volta para a operação e para a listagem padrão. Nenhum dado foi perdido.</p>
              ) : (
                <>
                  <div className="text-sm text-gray-600 bg-amber-50/60 border border-amber-100 rounded-xl p-3 space-y-1">
                    <p><strong>Não apaga nada.</strong> Faturas e histórico permanecem.</p>
                    <p>Tira a conta da operação: some da listagem padrão, dos jobs de cobrança/trial e do escrutínio do billing-health.</p>
                    <p>É reversível a qualquer momento (Restaurar).</p>
                  </div>
                  <CampoParametro label="Motivo (opcional)">
                    <input type="text" value={archiveMotivo} onChange={(e) => setArchiveMotivo(e.target.value)} placeholder="ex.: conta de teste" className={classeCampoParametro} />
                  </CampoParametro>
                </>
              )}
            </div>
            <div className="p-4 bg-gray-50 border-t flex justify-end gap-3">
              <button onClick={() => setModal(null)} className="min-h-11 px-5 py-2.5 font-bold text-gray-500 hover:bg-gray-200 rounded-xl">Cancelar</button>
              <button onClick={confirmarArquivar} disabled={agindo} className="flex min-h-11 items-center px-6 py-2.5 bg-slate-700 text-white font-bold rounded-xl shadow hover:bg-slate-800 disabled:opacity-50">
                {empresa.arquivada_em ? <><ArchiveRestore size={18} className="mr-2" /> Restaurar</> : <><Archive size={18} className="mr-2" /> Arquivar</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {modal === 'reset-senha' && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-6 space-y-4">
              <h3 className="text-xl font-bold text-gray-800">Resetar senha do administrador</h3>
              <p className="text-sm text-gray-500">Nova senha para o administrador de <strong>{empresa.nome}</strong> (mínimo 8 caracteres, com letras e números). Avise a pessoa por um canal seguro.</p>
              <CampoParametro label="Nova senha">
                <InputSenha autoComplete="new-password" value={novaSenha} onChange={(e) => setNovaSenha(e.target.value)} className={classeCampoParametro} />
              </CampoParametro>
            </div>
            <div className="p-4 bg-gray-50 border-t flex justify-end gap-3">
              <button onClick={() => setModal(null)} className="min-h-11 px-4 py-2 text-gray-600 hover:bg-gray-200 rounded-lg text-sm font-medium">Cancelar</button>
              <button onClick={resetarSenhaAdmin} disabled={agindo || !senhaValida(novaSenha)} className="flex min-h-11 items-center px-5 py-2 bg-amber-600 text-white rounded-lg font-medium text-sm hover:bg-amber-700 disabled:opacity-50">
                <KeyRound size={16} className="mr-1.5" /> Resetar senha
              </button>
            </div>
          </div>
        </div>
      )}

      {modal === 'assinatura' && assinatura && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-6 flex flex-col items-center text-center space-y-3">
              <div className="w-16 h-16 bg-amber-100 rounded-full flex items-center justify-center"><CreditCard size={32} className="text-amber-600" /></div>
              <h3 className="text-xl font-bold text-gray-800">Configurar assinatura sandbox</h3>
              <p className="text-gray-500 text-sm">Esta ação vai criar (ou conciliar) o cliente e a assinatura recorrente no Asaas para <strong>{empresa.nome}</strong>.</p>
              <p className="text-xs text-gray-400">Estado atual: <span className="font-semibold">{assinatura.label}</span></p>
              <p className="text-[11px] text-amber-700 bg-amber-50 px-3 py-1.5 rounded-lg">Configuração de piloto no ambiente Asaas sandbox. O onboarding automático será fechado posteriormente — este não é o fluxo comercial final.</p>
            </div>
            <div className="p-4 bg-gray-50 border-t flex justify-end gap-3">
              <button onClick={() => setModal(null)} disabled={assinaturaEnviando} className="min-h-11 px-4 py-2 text-gray-600 hover:bg-gray-200 rounded-lg text-sm font-medium disabled:opacity-40">Cancelar</button>
              <button
                onClick={async () => {
                  if (assinaturaEnviando) return;
                  setAssinaturaEnviando(true);
                  try {
                    const resp = await api.post(`/pagamentos/assinaturas/${id}/garantir`);
                    setToast({ message: resp.data?.mensagem || 'Assinatura sandbox configurada.', tipo: 'sucesso' });
                    await carregarEmpresa();
                  } catch (err: any) {
                    setToast({ message: err?.response?.data?.message || 'Erro ao configurar assinatura.', tipo: 'erro' });
                  } finally { setAssinaturaEnviando(false); setModal(null); }
                }}
                disabled={assinaturaEnviando}
                className="flex min-h-11 items-center px-5 py-2 bg-amber-600 text-white rounded-lg font-medium text-sm hover:bg-amber-700 disabled:opacity-40"
              >
                {assinaturaEnviando ? 'Carregando…' : 'Configurar assinatura'}
              </button>
            </div>
          </div>
        </div>
      )}

      {modal === 'trial' && (() => {
        const hojeStr = new Date().toISOString().slice(0, 10);
        const max90Str = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const bloqueado = empresa.status === 'ativo' && !confirmAtivo;
        return (
          <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
              <div className="p-6 border-b flex justify-between items-center bg-gray-50">
                <h3 className="text-lg font-bold text-gray-800 flex items-center gap-2"><CalendarClock size={20} className="text-amber-600" /> Trial · {empresa.nome}</h3>
                <button onClick={() => setModal(null)} title="Fechar" aria-label="Fechar" className="p-2 hover:bg-gray-200 rounded-full"><X size={22} /></button>
              </div>
              <div className="p-6 space-y-4">
                <div className="text-sm text-gray-600">
                  Status atual: <span className="font-bold">{empresa.status}</span><br />
                  {empresa.trial_ends_at
                    ? (trialVencido(empresa.trial_ends_at)
                        ? <>Trial <span className="font-bold text-red-600">vencido</span> em {formatData(empresa.trial_ends_at)}</>
                        : <>Trial até <span className="font-bold text-amber-600">{formatData(empresa.trial_ends_at)}</span></>)
                    : <span className="text-gray-400">Sem trial definido</span>}
                </div>
                {empresa.status === 'ativo' && (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800">
                    <div className="flex items-start gap-2">
                      <AlertTriangle size={16} className="flex-shrink-0 mt-0.5" />
                      <span>Esta empresa está <strong>ATIVA</strong>. Liberar trial vai alterar o status para <strong>trial</strong>.</span>
                    </div>
                    <label className="flex items-center gap-2 mt-2 cursor-pointer font-semibold">
                      <input type="checkbox" checked={confirmAtivo} onChange={(e) => setConfirmAtivo(e.target.checked)} />
                      <span>Confirmo liberar trial para esta empresa ativa</span>
                    </label>
                  </div>
                )}
                <div className="flex gap-2">
                  <button disabled={bloqueado || agindo} onClick={() => aplicarTrial({ dias: 7 })} className="flex-1 min-h-11 px-3 py-2.5 bg-green-700 text-white rounded-xl font-medium text-sm hover:bg-green-800 disabled:opacity-40">Prorrogar +7 dias</button>
                  <button disabled={bloqueado || agindo} onClick={() => aplicarTrial({ dias: 15 })} className="flex-1 min-h-11 px-3 py-2.5 bg-green-700 text-white rounded-xl font-medium text-sm hover:bg-green-800 disabled:opacity-40">Prorrogar +15 dias</button>
                </div>
                <CampoParametro label="Data personalizada (máx. 90 dias)">
                  <div className="flex gap-2">
                    <input type="date" min={hojeStr} max={max90Str} value={customDate} onChange={(e) => setCustomDate(e.target.value)} className={`${classeCampoParametro} flex-1`} />
                    <button disabled={!customDate || bloqueado || agindo} onClick={() => aplicarTrial({ trial_ends_at: customDate })} className="min-h-11 px-4 py-2.5 bg-green-700 text-white rounded-xl font-medium text-sm hover:bg-green-800 disabled:opacity-40">Aplicar data</button>
                  </div>
                </CampoParametro>
              </div>
              <div className="p-4 bg-gray-50 border-t flex justify-end">
                <button onClick={() => setModal(null)} className="min-h-11 px-4 py-2 text-gray-600 hover:bg-gray-200 rounded-lg text-sm font-medium">Fechar</button>
              </div>
            </div>
          </div>
        );
      })()}

      {modal === 'prazo' && (() => {
        const amanha = new Date(); amanha.setDate(amanha.getDate() + 1);
        const min = amanha.toISOString().slice(0, 10);
        const max = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
        const ativa = prazoInfo?.extensao_ativa === true;
        const faturas = prazoInfo?.faturas_abertas || [];
        return (
          <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setModal(null)}>
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between p-4 border-b">
                <h3 className="text-lg font-bold text-gray-800 flex items-center gap-2"><ShieldAlert size={20} className="text-indigo-600" /> Prazo de suspensão · {empresa.nome}</h3>
                <button onClick={() => setModal(null)} title="Fechar" aria-label="Fechar" className="p-2 hover:bg-gray-200 rounded-full"><X size={22} /></button>
              </div>
              <div className="p-5 space-y-4">
                {prazoLoading ? <p className="text-sm text-gray-500">Carregando...</p> : (
                  <>
                    {ativa ? (
                      <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-sm text-blue-800">
                        <div className="font-bold flex items-center gap-1.5"><Check size={15} /> Extensão ativa até {formatDia(prazoInfo.suspensao_prazo_ate)}</div>
                        {prazoInfo.suspensao_prazo_motivo && <div className="mt-1">Motivo: {prazoInfo.suspensao_prazo_motivo}</div>}
                        <p className="mt-1 text-xs text-blue-600">A empresa não será suspensa por inadimplência até esse prazo.</p>
                      </div>
                    ) : (
                      <p className="text-sm text-gray-500">Sem extensão ativa. A suspensão automática segue a carência padrão (D+3 após o vencimento).</p>
                    )}
                    <div>
                      <div className="text-xs font-bold text-gray-400 uppercase mb-1.5">Faturas abertas/vencidas</div>
                      {faturas.length === 0 ? <p className="text-sm text-gray-500">Nenhuma fatura em aberto.</p> : (
                        <ul className="text-sm divide-y divide-gray-100 border border-gray-100 rounded-xl">
                          {faturas.map((f: any) => (
                            <li key={f.id} className="flex items-center justify-between px-3 py-2">
                              <span className={f.status === 'vencido' ? 'text-red-600 font-medium' : 'text-gray-700'}>{f.status} · venc. {formatDia(f.due_date)}</span>
                              <span className="font-semibold text-gray-800">R$ {Number(f.valor || 0).toFixed(2).replace('.', ',')}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div className="border-t pt-4 space-y-3">
                      <CampoParametro label={ativa ? 'Atualizar prazo até' : 'Conceder prazo até'}>
                        <input type="date" min={min} max={max} value={prazoData} onChange={(e) => setPrazoData(e.target.value)} className={classeCampoParametro} />
                      </CampoParametro>
                      <CampoParametro label="Motivo (obrigatório)">
                        <textarea value={prazoMotivo} onChange={(e) => setPrazoMotivo(e.target.value)} rows={2} placeholder="Ex.: acordo comercial / falha bancária confirmada" className={classeCampoParametro} />
                      </CampoParametro>
                    </div>
                  </>
                )}
              </div>
              <div className="p-4 bg-gray-50 border-t flex items-center justify-between gap-2">
                {ativa ? <button onClick={removerPrazo} disabled={agindo} className="min-h-11 px-4 py-2 text-red-600 hover:bg-red-50 rounded-lg text-sm font-medium disabled:opacity-50">Remover prazo</button> : <span />}
                <div className="flex gap-2">
                  <button onClick={() => setModal(null)} className="min-h-11 px-4 py-2 text-gray-600 hover:bg-gray-200 rounded-lg text-sm font-medium">Fechar</button>
                  <button disabled={!prazoData || !prazoMotivo.trim() || agindo} onClick={concederPrazo} className="min-h-11 px-4 py-2 bg-green-700 text-white rounded-lg font-medium text-sm hover:bg-green-800 disabled:opacity-40">{ativa ? 'Atualizar prazo' : 'Conceder prazo'}</button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {modal === 'contratacao' && (() => {
        const proposta = contratacaoDados?.propostas?.[0] || null;
        const contrato = contratoPrincipal(proposta);
        const resumo = proposta?.resumo || {};
        const signatarios = contratacaoDados?.signatarios || [];
        const eventos = contratacaoDados?.eventos || [];
        const clienteAssinado = signatarios.some((s: SignatarioContratacao) => s.papel === 'cliente' && s.status === 'assinado');
        const matopibaAssinado = signatarios.some((s: SignatarioContratacao) => s.papel === 'matopiba' && s.status === 'assinado');
        const podeAssinarMatopiba = !!contrato && clienteAssinado && !matopibaAssinado && !['plenamente_assinado', 'assinado', 'aceito_manualmente', 'cancelado'].includes(contrato.status);
        return (
          <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl overflow-hidden max-h-[90vh] flex flex-col">
              <div className="px-6 py-4 border-b flex justify-between items-center bg-gray-50">
                <div>
                  <h3 className="text-xl font-bold text-gray-800">Contratação comercial</h3>
                  <p className="text-sm text-gray-500">{empresa.nome}</p>
                </div>
                <button onClick={() => { setModal(null); setContratacaoDados(null); }} className="p-2 hover:bg-gray-200 rounded-full" title="Fechar" aria-label="Fechar"><X size={22} /></button>
              </div>
              <div className="p-6 overflow-y-auto space-y-4">
                {contratacaoLoading ? <p className="text-sm text-gray-500">Carregando contratação...</p>
                : !proposta ? <p className="text-sm text-gray-600 bg-amber-50 border border-amber-100 rounded-xl p-3">Nenhuma proposta comercial encontrada para esta conta.</p>
                : (
                  <>
                    <div className="grid sm:grid-cols-3 gap-3">
                      <div className="rounded-xl border border-gray-100 bg-gray-50 p-3"><p className="text-xs uppercase font-bold text-gray-400">Proposta</p><p className="font-semibold text-gray-800">{proposta.status}</p></div>
                      <div className="rounded-xl border border-gray-100 bg-gray-50 p-3"><p className="text-xs uppercase font-bold text-gray-400">Contrato</p><p className="font-semibold text-gray-800">{contrato?.status || 'em preparação'}</p></div>
                      <div className="rounded-xl border border-gray-100 bg-gray-50 p-3"><p className="text-xs uppercase font-bold text-gray-400">Implantação</p><p className="font-semibold text-gray-800">{resumo.implantacao_gratis ? 'Grátis' : `R$ ${Number(resumo.valor_implantacao || 0).toFixed(2).replace('.', ',')}`}</p></div>
                    </div>
                    <div className="rounded-xl border border-gray-100 p-4">
                      <h4 className="font-bold text-gray-800 mb-2">Resumo comercial</h4>
                      <div className="grid sm:grid-cols-2 gap-2 text-sm text-gray-600">
                        <p><strong>Plano:</strong> {resumo.plano_nome || '-'}</p>
                        <p><strong>Quantidade:</strong> {resumo.quantidade_contratada || '-'} motorista(s)</p>
                        <p><strong>Capacidade incluída:</strong> {resumo.capacidade_inclusa || '-'} motorista(s)</p>
                        <p><strong>Mensalidade:</strong> R$ {Number(resumo.valor_mensal || 0).toFixed(2).replace('.', ',')}</p>
                        <p><strong>Total inicial:</strong> R$ {Number(resumo.total_inicial || 0).toFixed(2).replace('.', ',')}</p>
                        <p><strong>Teste grátis:</strong> {resumo.trial_dias || 0} dias</p>
                      </div>
                    </div>
                    <div className="rounded-xl border border-gray-100 p-4">
                      <h4 className="font-bold text-gray-800 mb-2">Signatários e eventos</h4>
                      <div className="grid sm:grid-cols-2 gap-4 text-sm">
                        <div>
                          <p className="text-xs uppercase font-bold text-gray-400 mb-1">Signatários</p>
                          {signatarios.length === 0 ? <p className="text-gray-400">Nenhum registro.</p> : signatarios.map((s: SignatarioContratacao) => <p key={s.id} className="text-gray-700">{s.papel}: <strong>{s.status}</strong></p>)}
                        </div>
                        <div>
                          <p className="text-xs uppercase font-bold text-gray-400 mb-1">Eventos</p>
                          {eventos.length === 0 ? <p className="text-gray-400">Nenhum evento.</p> : eventos.slice(0, 5).map((ev: EventoContratacao) => <p key={ev.id} className="text-gray-700">{ev.tipo}</p>)}
                        </div>
                      </div>
                    </div>
                    <div className="rounded-xl border border-gray-100 p-4">
                      <div className="flex items-center justify-between gap-3 mb-3">
                        <div>
                          <h4 className="font-bold text-gray-800">Assinatura Matopiba</h4>
                          <p className="text-xs text-gray-500">{matopibaAssinado ? 'Assinatura registrada.' : clienteAssinado ? 'Cliente assinou. Matopiba pode concluir.' : 'Aguardando assinatura do cliente.'}</p>
                        </div>
                        <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest ${matopibaAssinado ? 'bg-green-50 text-green-700' : podeAssinarMatopiba ? 'bg-blue-50 text-blue-700' : 'bg-gray-50 text-gray-500'}`}>
                          {matopibaAssinado ? 'Assinado' : podeAssinarMatopiba ? 'Disponível' : 'Pendente'}
                        </span>
                      </div>
                      {podeAssinarMatopiba && (
                        <div className="space-y-3">
                          <div className="grid sm:grid-cols-[1fr_auto] gap-2">
                            <InputSenha value={matopibaSenha} onChange={(e) => setMatopibaSenha(e.target.value)} placeholder="Senha atual" className={classeCampoParametro} />
                            <button type="button" onClick={solicitarCodigoMatopiba} disabled={contratacaoEnviando || !matopibaSenha.trim()} className={classeBotaoRotina}>Enviar código</button>
                          </div>
                          {matopibaDesafio && (
                            <div className="space-y-2">
                              <p className="text-xs text-gray-500">Código enviado para {matopibaDesafio.email_mascarado || 'seu e-mail'}.</p>
                              <input type="text" inputMode="numeric" maxLength={6} value={matopibaCodigo} onChange={(e) => setMatopibaCodigo(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="Código de 6 dígitos" className={classeCampoParametro} />
                              <label className="flex items-start gap-2 text-sm text-gray-700">
                                <input type="checkbox" checked={matopibaConsentimento} onChange={(e) => setMatopibaConsentimento(e.target.checked)} className="mt-1" />
                                <span>Li o contrato e aceito assinar eletronicamente pela Matopiba.</span>
                              </label>
                              <label className="flex items-start gap-2 text-sm text-gray-700">
                                <input type="checkbox" checked={matopibaPoderes} onChange={(e) => setMatopibaPoderes(e.target.checked)} className="mt-1" />
                                <span>Declaro poderes para representar a Matopiba nesta contratação.</span>
                              </label>
                              <button type="button" onClick={confirmarAssinaturaMatopiba} disabled={contratacaoEnviando || matopibaCodigo.length !== 6 || !matopibaConsentimento || !matopibaPoderes} className={classeBotaoRotina}>Confirmar assinatura</button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
              {reenvioResultado && !reenvioResultado.enviado && !reenvioResultado.ja_concluido && reenvioResultado.link && (
                <div className="px-4 pt-3 text-sm text-amber-800 bg-amber-50 border-t border-amber-200">
                  E-mail indisponível agora. Envie este link ao cliente para ele assinar:
                  <div className="mt-1 flex items-center gap-2">
                    <input readOnly value={reenvioResultado.link} className="flex-1 border border-amber-300 rounded-lg px-2 py-1 text-xs bg-white" onFocus={(e) => e.currentTarget.select()} />
                    <button type="button" onClick={() => navigator.clipboard?.writeText(reenvioResultado.link || '')} className="px-3 py-1 rounded-lg text-xs font-medium bg-amber-600 text-white hover:bg-amber-700">Copiar</button>
                  </div>
                </div>
              )}
              <div className="p-4 bg-gray-50 border-t flex flex-wrap justify-end gap-2">
                <button type="button" disabled={!contrato || contratacaoEnviando || ['plenamente_assinado', 'assinado', 'aceito_manualmente'].includes(contrato?.status || '')} onClick={reenviarAssinaturaCliente} className="min-h-11 px-4 py-2 rounded-lg text-sm font-semibold bg-green-700 text-white hover:bg-green-800 disabled:opacity-50 mr-auto">
                  Reenviar assinatura ao cliente
                </button>
                <label className={`inline-flex min-h-11 items-center px-4 py-2 rounded-lg text-sm font-medium bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 ${(!contrato || contratacaoEnviando) ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}>
                  Contingência: enviar PDF assinado
                  <input type="file" accept="application/pdf" className="hidden" disabled={!contrato || contratacaoEnviando}
                    onChange={(e) => { const file = e.target.files?.[0]; e.currentTarget.value = ''; if (file) uploadContratoAssinado(file); }} />
                </label>
                <button disabled={!contrato?.signed_storage_path || contratacaoEnviando} onClick={abrirContratoAssinadoAdmin} className="min-h-11 px-4 py-2 rounded-lg text-sm font-medium bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 disabled:opacity-50">Baixar PDF assinado</button>
                <button disabled={!contrato || contratacaoEnviando || ['aceito_manualmente', 'plenamente_assinado'].includes(contrato?.status || '')} onClick={aceitarContratoManual} className="min-h-11 px-4 py-2 rounded-lg text-sm font-medium bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 disabled:opacity-50">
                  Contingência: aceite manual
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
