import React, { useState, useEffect } from 'react';
import { format, startOfMonth, endOfMonth } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { formatCurrency } from '../utils';
import { Calendar, Users, User, Download, Truck, DollarSign, ChevronLeft, ChevronRight, Fuel, FileText, TrendingUp, Printer, Building2, Camera } from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';
import { desenharBrandingRelatorio } from '../utils/relatorioBranding';
import { ComboboxParametro } from '../components/CardParametros';
import { Link, useLocation } from 'react-router-dom';
import { empresaDoDeepLink } from '../utils/empresaDeepLink';
import { FreteEpodOcorrencias } from '../components/FreteEpodOcorrencias';

const safeFmt = (d: any, fmt: string) => {
  if (!d) return '-';
  try { const dt = new Date(d); if (isNaN(dt.getTime())) return '-'; return format(dt, fmt); } catch { return '-'; }
};

class CatchError extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (this.state.error) {
      return (
        <div className="p-8">
          <h2 className="text-red-600 font-bold text-xl mb-4">Erro ao carregar o resumo</h2>
          <p className="text-sm text-gray-600 mb-3">Não foi possível exibir esta tela. Tente recarregar a página.</p>
          {import.meta.env.DEV && (
            <pre className="bg-red-50 p-4 rounded-lg text-red-800 text-sm overflow-auto max-h-96 whitespace-pre-wrap break-all">
              {this.state.error.message}{'\n'}{this.state.error.stack}
            </pre>
          )}
        </div>
      );
    }
    return <>{this.props.children}</>;
  }
}

export const ResumoMotorista: React.FC = () => {
  const { user } = useAuth();
  const isSuperAdmin = user?.is_super_admin === true;
  const location = useLocation();
  // Lote 3: vindo da subpágina da empresa (?empresa=), o filtro nasce
  // travado naquela conta. Cliente ignora o parâmetro (empresa do token).
  const empresaTravadaId = empresaDoDeepLink(location.search, isSuperAdmin);
  const [motoristas, setMotoristas] = useState<any[]>([]);
  const [empresas, setEmpresas] = useState<any[]>([]);
  const [selectedEmpresaId, setSelectedEmpresaId] = useState<string>(() => empresaTravadaId || 'todas');
  const [empresaBusca, setEmpresaBusca] = useState<string>('');
  const [empresaAberta, setEmpresaAberta] = useState<boolean>(false);
  const [tipoConta, setTipoConta] = useState<string>('todos');
  const [selectedMot, setSelectedMot] = useState<string>('todos');
  const [selectedDate, setSelectedDate] = useState<string>(format(new Date(), 'yyyy-MM'));
  // Período por data início/fim (2026-12-14): nasce no mês corrente (o
  // comportamento validado) e mês/ano seguem como atalho que preenche o
  // intervalo; editar as datas recorta qualquer período, inclusive
  // atravessando meses. Início > fim é erro visível e não carrega nem
  // gera PDF com dado velho.
  const [dataInicio, setDataInicio] = useState<string>(format(startOfMonth(new Date()), 'yyyy-MM-dd'));
  const [dataFim, setDataFim] = useState<string>(format(endOfMonth(new Date()), 'yyyy-MM-dd'));
  const erroPeriodoHistorico = !dataInicio || !dataFim
    ? 'Informe a data inicial e a data final do período.'
    : dataInicio > dataFim
      ? 'Período inválido: a data inicial é posterior à data final.'
      : '';
  const aplicarMesHistorico = (yyyyMm: string) => {
    setSelectedDate(yyyyMm);
    const ref = new Date(yyyyMm + '-01T12:00:00');
    if (!Number.isNaN(ref.getTime())) {
      setDataInicio(format(startOfMonth(ref), 'yyyy-MM-dd'));
      setDataFim(format(endOfMonth(ref), 'yyyy-MM-dd'));
    }
  };
  const rotuloPeriodoHistorico = () => {
    const ini = new Date(dataInicio + 'T12:00:00');
    const fim = new Date(dataFim + 'T12:00:00');
    if (Number.isNaN(ini.getTime()) || Number.isNaN(fim.getTime())) return 'período selecionado';
    const mesmoMesInteiro = format(ini, 'yyyy-MM-dd') === format(startOfMonth(ini), 'yyyy-MM-dd')
      && format(fim, 'yyyy-MM-dd') === format(endOfMonth(ini), 'yyyy-MM-dd');
    return mesmoMesInteiro
      ? format(ini, "MMMM 'de' yyyy", { locale: ptBR })
      : `${format(ini, 'dd/MM/yyyy')} a ${format(fim, 'dd/MM/yyyy')}`;
  };
  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState<any[]>([]);
  const [totals, setTotals] = useState<any>(null);
  const [fretesDetalhados, setFretesDetalhados] = useState<any[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);
  const [despesasDet, setDespesasDet] = useState<any[]>([]);
  const [abastecimentosDet, setAbastecimentosDet] = useState<any[]>([]);
  const [valesDet, setValesDet] = useState<any[]>([]);
  // Lançamentos da viagem aberta — buscados por frete_id direto na API (modelo do app).
  // Independe do mês do lançamento; os arrays mensais continuam alimentando stats/totais.
  const [tripDesp, setTripDesp] = useState<any[]>([]);
  const [tripAbs, setTripAbs] = useState<any[]>([]);
  const [tripVales, setTripVales] = useState<any[]>([]);
  // Rejeitados da viagem — exibidos só para auditoria (Etapas C/D).
  // NUNCA entram nos cálculos; no PDF aparecem apenas na seção
  // "LANÇAMENTOS REJEITADOS — FORA DOS CÁLCULOS", sem totais.
  const [tripDespRej, setTripDespRej] = useState<any[]>([]);
  const [tripAbsRej, setTripAbsRej] = useState<any[]>([]);
  const [tripValesRej, setTripValesRej] = useState<any[]>([]);
  // true enquanto os 3 GETs por frete_id estão em voo — bloqueia o PDF de sair vazio
  const [tripLoading, setTripLoading] = useState(false);

  const abrirFotoOdometro = async (freteId: string, tipo: 'inicial' | 'final') => {
    const novaAba = window.open('about:blank', '_blank');
    if (novaAba) novaAba.opener = null;
    try {
      const response = await api.get(`/fretes/${freteId}/odometro/${tipo}/url`);
      const url = response.data?.signed_url;
      if (!url) throw new Error('URL temporária não retornada.');
      if (novaAba) novaAba.location.href = url;
      else window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      novaAba?.close();
      alert(err?.response?.data?.message || 'Não foi possível abrir a foto do odômetro.');
    }
  };

  useEffect(() => {
    if (!isSuperAdmin) {
      setEmpresas([]);
      setSelectedEmpresaId('todas');
      setTipoConta('todos');
      return;
    }

    api.get('/painel-admin/empresas' + (empresaTravadaId ? '?includeArchived=true' : ''))
      .then(response => {
        setEmpresas((response.data || []).map((empresa: any) => ({
          id: empresa.id,
          nome: empresa.nome,
          tipo: empresa.tipo
        })).sort((a: any, b: any) => (a.nome || '').localeCompare(b.nome || '')));
      })
      .catch(err => console.error('Erro ao buscar contas:', err));
  }, [isSuperAdmin, empresaTravadaId]);

  useEffect(() => {
    const carregarMotoristas = async () => {
      try {
        const params = isSuperAdmin && selectedEmpresaId !== 'todas'
          ? { empresa_id: selectedEmpresaId }
          : undefined;
        const response = await api.get('/admin/motoristas', { params });
        setMotoristas((response.data || []).map((m: any) => {
          const empresa = Array.isArray(m.empresas) ? m.empresas[0] : m.empresas;
          return {
            uid: m.id,
            nomeCompleto: m.usuarios?.nome || 'Motorista',
            percentualComissao: m.paga_comissao === false ? 0 : m.percentual_comissao,
            pagaComissao: m.paga_comissao,
            placa: m.placa_veiculo,
            empresaId: m.usuarios?.empresa_id || m.empresa_id,
            empresaNome: empresa?.nome || m.empresa_nome || 'Conta não identificada',
            empresaTipo: empresa?.tipo || m.empresa_tipo
          };
        }).sort((a: any, b: any) => (a.nomeCompleto || '').localeCompare(b.nomeCompleto || '')));
      } catch (err) {
        console.error('Erro ao buscar motoristas:', err);
        setMotoristas([]);
      }
    };
    carregarMotoristas();
  }, [isSuperAdmin, selectedEmpresaId]);

  useEffect(() => {
    setSelectedTripId(null);
    if (erroPeriodoHistorico) {
      setStats([]);
      setTotals(null);
      setFretesDetalhados([]);
      return;
    }
    if (motoristas.length > 0 || selectedMot !== 'todos') {
      loadData();
    } else {
      setStats([]);
      setTotals(null);
      setFretesDetalhados([]);
    }
  }, [selectedDate, dataInicio, dataFim, erroPeriodoHistorico, selectedMot, motoristas, tipoConta, selectedEmpresaId]);

  // Histórico: aprovado e finalizado entram; pendente fica fora; rejeitado entra na etapa de auditoria (C)
  useEffect(() => {
    // Limpa imediatamente: ao trocar de viagem, nada da anterior pode aparecer
    // na tela nem entrar num PDF gerado durante o carregamento.
    setTripDesp([]); setTripAbs([]); setTripVales([]);
    setTripDespRej([]); setTripAbsRej([]); setTripValesRej([]);
    // Desliga o loading aqui também: se o efeito anterior foi cancelado (vivo=false),
    // o finally dele não roda — sem isso, "Voltar para Motoristas" durante o fetch
    // deixaria tripLoading preso em true.
    setTripLoading(false);
    if (!selectedTripId) return;
    setTripLoading(true);
    let vivo = true;
    (async () => {
      try {
        const empresaParam = isSuperAdmin && selectedEmpresaId !== 'todas'
          ? '&empresa_id=' + encodeURIComponent(selectedEmpresaId)
          : '';
        const [rd, ra, rv] = await Promise.all([
          api.get('/despesas?frete_id=' + selectedTripId + empresaParam),
          api.get('/abastecimentos?frete_id=' + selectedTripId + empresaParam),
          api.get('/vales?frete_id=' + selectedTripId + empresaParam),
        ]);
        if (!vivo) return;
        const resolvido = (s: string) => s === 'aprovado' || s === 'finalizado';
        const rejeitado = (s: string) => s === 'rejeitado';
        const mapDesp = (d: any) => ({
          valor: parseFloat(d.valor), descricao: d.descricao, tipo: d.tipo,
          quemPagou: d.quem_pagou, data: d.data, frete_id: d.frete_id,
          fotoUrl: d.foto_url, obsResolucao: d.obs_resolucao
        });
        const mapAbs = (a: any) => ({
          valorTotal: parseFloat(a.valor_total), litros: parseFloat(a.litros),
          arlaLitros: a.arla_litros ? parseFloat(a.arla_litros) : null,
          arlaValor: a.arla_valor ? parseFloat(a.arla_valor) : null,
          posto: a.posto, quemPagou: a.quem_pagou, data: a.data, frete_id: a.frete_id,
          fotoUrl: a.foto_url, obsResolucao: a.obs_resolucao
        });
        const mapVale = (v: any) => ({
          valor: parseFloat(v.valor), descricao: v.descricao || v.posto || '',
          posto: v.posto, quemPagou: v.quem_pagou, data: v.data, frete_id: v.frete_id,
          obsResolucao: v.obs_resolucao
        });
        setTripDesp((rd.data || []).filter((d: any) => resolvido(d.status)).map(mapDesp));
        setTripAbs((ra.data || []).filter((a: any) => resolvido(a.status)).map(mapAbs));
        setTripVales((rv.data || []).filter((v: any) => resolvido(v.status)).map(mapVale));
        // Rejeitados: auditoria apenas — fora de todo cálculo e do PDF. Pendentes continuam fora.
        setTripDespRej((rd.data || []).filter((d: any) => rejeitado(d.status)).map(mapDesp));
        setTripAbsRej((ra.data || []).filter((a: any) => rejeitado(a.status)).map(mapAbs));
        setTripValesRej((rv.data || []).filter((v: any) => rejeitado(v.status)).map(mapVale));
      } catch (err) {
        console.error('Erro ao carregar lançamentos da viagem:', err);
      } finally {
        if (vivo) setTripLoading(false);
      }
    })();
    return () => { vivo = false; };
  }, [selectedTripId, isSuperAdmin, selectedEmpresaId]);

  const loadData = async () => {
    if (erroPeriodoHistorico) return;
    // Início 00:00 e fim 23:59:59.999 locais — mesmo recorte que o mês
    // inteiro fazia (startOfMonth/endOfMonth), agora para qualquer intervalo.
    const start = new Date(dataInicio + 'T00:00:00');
    const end = new Date(dataFim + 'T23:59:59.999');
    const sIso = start.toISOString();
    const eIso = end.toISOString();

    setLoading(true);
    try {
      let fretesUrl = '/fretes?data_inicio=' + sIso + '&data_fim=' + eIso;
      let despesasUrl = '/despesas?data_inicio=' + sIso + '&data_fim=' + eIso;
      let abastecimentosUrl = '/abastecimentos?data_inicio=' + sIso + '&data_fim=' + eIso;
      let valesUrl = '/vales?data_inicio=' + sIso + '&data_fim=' + eIso;

      if (selectedMot !== 'todos') {
        fretesUrl += '&motorista_id=' + selectedMot;
        despesasUrl += '&motorista_id=' + selectedMot;
        abastecimentosUrl += '&motorista_id=' + selectedMot;
        valesUrl += '&motorista_id=' + selectedMot;
      }

      if (isSuperAdmin && selectedEmpresaId !== 'todas') {
        const empresaParam = '&empresa_id=' + encodeURIComponent(selectedEmpresaId);
        fretesUrl += empresaParam;
        despesasUrl += empresaParam;
        abastecimentosUrl += empresaParam;
        valesUrl += empresaParam;
      }

      const [fretesResult, despesasResult, abastecimentosResult, valesResult] = await Promise.all([
        api.get(fretesUrl),
        api.get(despesasUrl),
        api.get(abastecimentosUrl),
        api.get(valesUrl)
      ]);

      const fretesData = fretesResult.data || [];
      const despesasData = despesasResult.data || [];
      const abastecimentosData = abastecimentosResult.data || [];
      const valesData = valesResult.data || [];

      const motoristasNoEscopo = motoristas.filter((m: any) =>
        (tipoConta === 'todos' || m.empresaTipo === tipoConta) &&
        (selectedMot === 'todos' || m.uid === selectedMot)
      );
      const motoristasIdsNoEscopo = new Set(motoristasNoEscopo.map((m: any) => m.uid));
      const motoristaPorId = new Map(motoristas.map((m: any) => [m.uid, m]));

      const fretes = (fretesData || []).filter((f: any) =>
        f.status === 'finalizado' && motoristasIdsNoEscopo.has(f.motorista_id)
      ).map((f: any) => ({
        id: f.id,
        motoristaUid: f.motorista_id,
        motoristaNome: f.motoristas?.usuarios?.nome || 'N/A',
        empresaId: motoristaPorId.get(f.motorista_id)?.empresaId,
        empresaNome: motoristaPorId.get(f.motorista_id)?.empresaNome,
        empresaTipo: motoristaPorId.get(f.motorista_id)?.empresaTipo,
        placa: f.placa,
        origem: f.origem,
        destino: f.destino,
        valorFrete: parseFloat(f.valor_frete),
        quemRecebeu: f.quem_recebeu,
        km_inicial: parseFloat(f.km_inicial),
        km_final: parseFloat(f.km_final),
        modalidadeCalculo: f.modalidade_calculo || 'valor_fixo',
        toneladas: f.toneladas != null ? Number(f.toneladas) : null,
        valorToneladaKm: f.valor_tonelada_km != null ? Number(f.valor_tonelada_km) : null,
        fotoOdometroInicialPath: f.foto_odometro_inicial_path || null,
        fotoOdometroFinalPath: f.foto_odometro_final_path || null,
        status: f.status,
        data: f.data || f.criadoEm || f.criado_em
      }));

      setFretesDetalhados(fretes);

      // PR7-base: o Histórico só considera fretes FINALIZADOS do período. Os lançamentos só entram
      // nos TOTAIS do resumo se vinculados a um desses fretes (frete_id no Set abaixo). Lançamentos de
      // fretes ativos/em andamento e órfãos (sem frete_id) ficam FORA dos totais. A seção
      // "Lançamentos Gerais (sem frete vinculado)" segue exibindo os órfãos apenas como sinalização.
      const fretesFinalizadosIds = new Set(fretes.map((f: any) => f.id));

      // Histórico: inclui aprovados E finalizados (ao finalizar a viagem, itens aprovados viram 'finalizado').
      // Pendentes/rejeitados ficam fora (rejeitados em auditoria = bloco próprio).
      const despesas = (despesasData || []).filter((d: any) =>
        (d.status === 'aprovado' || d.status === 'finalizado') && motoristasIdsNoEscopo.has(d.motorista_id)
      ).map((d: any) => ({
        motoristaUid: d.motorista_id,
        valor: parseFloat(d.valor),
        descricao: d.descricao,
        tipo: d.tipo,
        quemPagou: d.quem_pagou,
        data: d.data,
        frete_id: d.frete_id,
        fotoUrl: d.foto_url
      }));

      const abastecimentos = (abastecimentosData || []).filter((a: any) =>
        (a.status === 'aprovado' || a.status === 'finalizado') && motoristasIdsNoEscopo.has(a.motorista_id)
      ).map((a: any) => ({
        motoristaUid: a.motorista_id,
        valorTotal: parseFloat(a.valor_total),
        litros: parseFloat(a.litros),
        arlaLitros: a.arla_litros ? parseFloat(a.arla_litros) : null,
        arlaValor: a.arla_valor ? parseFloat(a.arla_valor) : null,
        posto: a.posto,
        quemPagou: a.quem_pagou,
        data: a.data,
        frete_id: a.frete_id,
        fotoUrl: a.foto_url
      }));

      const vales = (valesData || []).filter((v: any) =>
        (v.status === 'aprovado' || v.status === 'finalizado') && motoristasIdsNoEscopo.has(v.motorista_id)
      ).map((v: any) => ({
        motoristaUid: v.motorista_id,
        valor: parseFloat(v.valor),
        // Vale: descricao correto; posto é fallback p/ registros antigos
        descricao: v.descricao || v.posto || '',
        posto: v.posto,
        litros: v.litros ? parseFloat(v.litros) : null,
        quemPagou: v.quem_pagou,
        data: v.data,
        frete_id: v.frete_id
      }));

      if (selectedMot !== 'todos') {
        setDespesasDet(despesas.filter((d: any) => d.motoristaUid === selectedMot));
        setAbastecimentosDet(abastecimentos.filter((a: any) => a.motoristaUid === selectedMot));
        setValesDet(vales.filter((v: any) => v.motoristaUid === selectedMot));
      } else {
        setDespesasDet([]);
        setAbastecimentosDet([]);
        setValesDet([]);
      }

      const targetMots = motoristasNoEscopo;

      const rawStats = targetMots.map(m => {
        const mFretes = fretes.filter((f: any) => f.motoristaUid === m.uid);
        // PR7-base: além do motorista, só entram lançamentos vinculados a frete finalizado do período.
        const mDesp = despesas.filter((d: any) => d.motoristaUid === m.uid && d.frete_id && fretesFinalizadosIds.has(d.frete_id));
        const mAbs = abastecimentos.filter((a: any) => a.motoristaUid === m.uid && a.frete_id && fretesFinalizadosIds.has(a.frete_id));
        const mVal = vales.filter((v: any) => v.motoristaUid === m.uid && v.frete_id && fretesFinalizadosIds.has(v.frete_id));

        const totalFrete = mFretes.reduce((s: number, f: any) => s + f.valorFrete, 0);
        const comissao = totalFrete * ((m.percentualComissao || 0) / 100);
        const totalGastos = mDesp.reduce((s: number, d: any) => s + d.valor, 0) +
          mAbs.reduce((s: number, a: any) => s + a.valorTotal, 0) +
          mVal.reduce((s: number, v: any) => s + v.valor, 0);
        const saldoLiq = comissao - totalGastos;
        const totalKm = mFretes.reduce((s: number, f: any) => s + (f.km_final && f.km_inicial ? f.km_final - f.km_inicial : 0), 0);
        const totalLitros = mAbs.reduce((s: number, a: any) => s + a.litros, 0);
        const media = totalLitros > 0 ? (totalKm / totalLitros).toFixed(2) : '0.00';

        return {
          nome: m.nomeCompleto,
          uid: m.uid,
          // PR7B.1: tipo de empresa propagado p/ separar vinculado x autônomo na TELA (cards + tabela).
          empresaTipo: m.empresaTipo,
          empresaId: m.empresaId,
          empresaNome: m.empresaNome,
          viagens: mFretes.length,
          totalFrete,
          comissao,
          totalGastos,
          saldoLiq,
          totalKm,
          totalLitros,
          media
        };
      }).filter(s => s.viagens > 0 || s.totalGastos > 0);

      setStats(rawStats);

      setTotals(rawStats.reduce((acc, s) => ({
        viagens: acc.viagens + s.viagens,
        totalFrete: acc.totalFrete + s.totalFrete,
        comissao: acc.comissao + s.comissao,
        totalGastos: acc.totalGastos + s.totalGastos,
        saldoLiq: acc.saldoLiq + s.saldoLiq,
        totalKm: acc.totalKm + s.totalKm,
        totalLitros: acc.totalLitros + s.totalLitros
      }), { viagens: 0, totalFrete: 0, comissao: 0, totalGastos: 0, saldoLiq: 0, totalKm: 0, totalLitros: 0 }));
    } catch (err) {
      console.error('Erro ao carregar dados:', err);
    } finally {
      setLoading(false);
    }
  };

  const generatePDF = async () => {
    try {
      setIsGenerating(true);
      const doc = new jsPDF();
      // Cabeçalho padrão (logo per-tenant + empresa/fallback + carimbo de geração).
      await desenharBrandingRelatorio(doc, { geradoPor: user?.nome || user?.email || null, isSuperAdmin: isSuperAdmin, empresaNome: user?.empresa_nome || null });

      const monthLabel = rotuloPeriodoHistorico();
      const motLabel = selectedMot === 'todos' ? 'TODOS OS MOTORISTAS' : (motoristas.find(m => m.uid === selectedMot)?.nomeCompleto || 'SELECIONADO');
      doc.setFontSize(14).setFont("helvetica", "bold");
      doc.text('RESUMO POR MOTORISTA', 105, 45, { align: 'center' });
      doc.setFontSize(10).setFont("helvetica", "normal");
      doc.text(`Período: ${monthLabel.toUpperCase()} | Motorista: ${motLabel}`, 14, 55);

      if (stats.length > 0) {
        // PR7B.2: PDF Resumo separa vinculados de autônomos (espelha a tela do PR #59). A partição é
        // recalculada localmente — os consts da tela vivem fora do escopo desta função. Sem total
        // geral único: cada grupo tem seu SUBTOTAL próprio.
        const statsVinculados = stats.filter((s: any) => s.empresaTipo !== 'autonomo');
        const statsAutonomos = stats.filter((s: any) => s.empresaTipo === 'autonomo');
        const somaGrupo = (arr: any[]) => arr.reduce((acc, s) => ({
          viagens: acc.viagens + s.viagens,
          totalFrete: acc.totalFrete + s.totalFrete,
          comissao: acc.comissao + s.comissao,
          totalGastos: acc.totalGastos + s.totalGastos,
          saldoLiq: acc.saldoLiq + s.saldoLiq,
          totalKm: acc.totalKm + s.totalKm,
          totalLitros: acc.totalLitros + s.totalLitros,
        }), { viagens: 0, totalFrete: 0, comissao: 0, totalGastos: 0, saldoLiq: 0, totalKm: 0, totalLitros: 0 });
        const mediaGrupo = (t: any) => `${t.totalLitros > 0 ? (t.totalKm / t.totalLitros).toFixed(2) : '0.00'} KM/L`;

        let cursorY = 60;

        if (statsVinculados.length > 0) {
          const tot = somaGrupo(statsVinculados);
          doc.setFontSize(11).setFont('helvetica', 'bold');
          doc.text('MOTORISTAS VINCULADOS', 14, cursorY);
          autoTable(doc, {
            startY: cursorY + 3,
            head: [['Motorista', 'Fretes', 'Total Frete', 'Comissão', 'Despesas', 'Saldo Líq.', 'Média']],
            body: statsVinculados.map((s: any) => [
              s.nome,
              s.viagens.toString(),
              formatCurrency(s.totalFrete),
              formatCurrency(s.comissao),
              formatCurrency(s.totalGastos),
              formatCurrency(s.saldoLiq),
              `${s.media} KM/L`
            ]),
            theme: 'striped',
            headStyles: { fillColor: [59, 130, 246] },
            foot: [[
              'SUBTOTAL',
              tot.viagens.toString(),
              formatCurrency(tot.totalFrete),
              formatCurrency(tot.comissao),
              formatCurrency(tot.totalGastos),
              formatCurrency(tot.saldoLiq),
              mediaGrupo(tot)
            ]],
            footStyles: { fillColor: [241, 245, 249], textColor: [31, 41, 55], fontStyle: 'bold' }
          });
          cursorY = (doc as any).lastAutoTable.finalY + 10;
        }

        if (statsAutonomos.length > 0) {
          const tot = somaGrupo(statsAutonomos);
          doc.setFontSize(11).setFont('helvetica', 'bold');
          doc.text('MOTORISTAS AUTÔNOMOS', 14, cursorY);
          autoTable(doc, {
            startY: cursorY + 3,
            head: [['Motorista', 'Fretes', 'Faturamento', 'Gastos', 'Resultado', 'Média']],
            body: statsAutonomos.map((s: any) => [
              s.nome,
              s.viagens.toString(),
              formatCurrency(s.totalFrete),
              formatCurrency(s.totalGastos),
              formatCurrency(s.totalFrete - s.totalGastos),
              `${s.media} KM/L`
            ]),
            theme: 'striped',
            headStyles: { fillColor: [22, 101, 52] },
            foot: [[
              'SUBTOTAL',
              tot.viagens.toString(),
              formatCurrency(tot.totalFrete),
              formatCurrency(tot.totalGastos),
              formatCurrency(tot.totalFrete - tot.totalGastos),
              mediaGrupo(tot)
            ]],
            footStyles: { fillColor: [241, 245, 249], textColor: [31, 41, 55], fontStyle: 'bold' }
          });
          cursorY = (doc as any).lastAutoTable.finalY + 10;
        }

        if (selectedMot !== 'todos' && fretesDetalhados.length > 0) {
          doc.addPage();
          doc.setFontSize(14).setFont("helvetica", "bold");
          doc.text(`FRETES DETALHADOS - ${motLabel}`, 14, 15);

          autoTable(doc, {
            startY: 20,
            head: [['Data', 'Rota', 'Placa', 'Valor Frete', 'KM Inicial', 'KM Final', 'Distância', 'Média', 'Status']],
            body: fretesDetalhados.map(f => {
              const dist = (f.km_final && f.km_inicial) ? f.km_final - f.km_inicial : 0;
              const fAbs = abastecimentosDet.filter(a => a.frete_id === f.id);
              const litrosTotal = fAbs.reduce((s, a) => s + a.litros, 0);
              const media = litrosTotal > 0 && dist > 0 ? (dist / litrosTotal).toFixed(2) : '-';
              return [
                safeFmt(f.data, 'dd/MM/yyyy'),
                `${f.origem} > ${f.destino}`,
                f.placa || '-',
                formatCurrency(f.valorFrete),
                f.km_inicial ? f.km_inicial.toLocaleString() : '-',
                f.km_final ? f.km_final.toLocaleString() : '-',
                dist > 0 ? `${dist} KM` : '-',
                media,
                f.status ? f.status.toUpperCase() : ''
              ];
            }),
            headStyles: { fillColor: [71, 85, 105] }
          });
        } else if (selectedMot === 'todos') {
          motoristas.forEach(m => {
            const mFretes = fretesDetalhados.filter(f => f.motoristaUid === m.uid);
            if (mFretes.length === 0) return;

            doc.addPage();
            doc.setFontSize(13).setFont("helvetica", "bold");
            doc.text(`FRETES: ${m.nomeCompleto.toUpperCase()}`, 14, 15);

            autoTable(doc, {
              startY: 20,
              head: [['Data', 'Rota', 'Placa', 'Valor Frete', 'KM Inicial', 'KM Final', 'Distância', 'Status']],
              body: mFretes.map(f => {
                const dist = (f.km_final && f.km_inicial) ? f.km_final - f.km_inicial : 0;
                return [
                  safeFmt(f.data, 'dd/MM/yyyy'),
                  `${f.origem} > ${f.destino}`,
                  f.placa || '-',
                  formatCurrency(f.valorFrete),
                  f.km_inicial ? f.km_inicial.toLocaleString() : '-',
                  f.km_final ? f.km_final.toLocaleString() : '-',
                  dist > 0 ? `${dist} KM` : '-',
                  f.status ? f.status.toUpperCase() : ''
                ];
              }),
              headStyles: { fillColor: [71, 85, 105] }
            });
          });
        }
      }

      doc.save(`Resumo_Motorista_${selectedMot}_${monthLabel.replace(/[\\/:]/g, '-')}.pdf`);
    } catch (error) {
      console.error('Erro ao gerar PDF:', error);
      alert('Ocorreu um erro ao gerar o relatório.');
    } finally {
      setIsGenerating(false);
    }
  };

  const gerarPDFViagem = async (trip: any) => {
    try {
      setIsGenerating(true);
      const doc = new jsPDF();
      // Cabeçalho padrão (logo per-tenant + empresa/fallback + carimbo de geração).
      await desenharBrandingRelatorio(doc, { geradoPor: user?.nome || user?.email || null, isSuperAdmin: isSuperAdmin, empresaNome: user?.empresa_nome || null });

      doc.setFontSize(18).setFont("helvetica", "bold");
      doc.text('RELATÓRIO DE FRETE', 105, 42, { align: 'center' });
      doc.setFontSize(8).setFont("helvetica", "normal");
      doc.text(`Emitido em: ${new Date().toLocaleString('pt-BR')}`, 105, 47, { align: 'center' });

      // Mesmos arrays do detalhe aberto (por frete_id) — tela e PDF sempre iguais
      const fDesp = tripDesp;
      const fAbs = tripAbs;
      const fVales = tripVales;

      // Linha extra de auditoria (justificativa/comprovante) abaixo do item,
      // em colSpan na largura total — não espreme colunas e não afeta totais:
      // os foots somam o ARRAY de dados, nunca as linhas da tabela.
      const montarBody = (
        itens: any[],
        linhaPrincipal: (item: any) => any[],
        colunas: number,
        comComprovante: boolean,
        justificativaObrigatoria = false
      ) => {
        const body: any[] = [];
        const links: Record<number, string> = {};
        itens.forEach(item => {
          body.push(linhaPrincipal(item));
          const partes: string[] = [];
          const obs = item.obsResolucao || (justificativaObrigatoria ? 'Sem justificativa informada' : '');
          if (obs) partes.push(`Justificativa: ${obs}`);
          if (comComprovante && item.fotoUrl) partes.push('Ver comprovante');
          if (partes.length > 0) {
            if (comComprovante && item.fotoUrl) links[body.length] = item.fotoUrl;
            body.push([{
              content: partes.join('   •   '),
              colSpan: colunas,
              styles: { fontSize: 8, textColor: [100, 116, 139], fontStyle: 'italic' }
            }]);
          }
        });
        return { body, links };
      };
      // Torna a linha com "Ver comprovante" clicável sem imprimir a URL crua.
      const linkComprovante = (links: Record<number, string>) => (data: any) => {
        const url = links[data.row.index];
        if (data.section === 'body' && url) {
          doc.link(data.cell.x, data.cell.y, data.cell.width, data.cell.height, { url });
        }
      };

      const motInfo = motoristas.find(m => m.uid === selectedMot);
      const motNome = motInfo?.nomeCompleto || trip.motoristaNome || 'N/A';

      autoTable(doc, {
        startY: 50,
        body: [
          ['Rota:', `${trip.origem} > ${trip.destino}`],
          ['Data:', safeFmt(trip.data, 'dd/MM/yyyy')],
          ['Motorista:', motNome],
          ['Placa:', trip.placa || '-'],
          ['Valor Frete:', formatCurrency(trip.valorFrete)],
          ['Quem Recebeu:', trip.quemRecebeu === 'proprietario' ? 'Proprietário' : trip.quemRecebeu === 'motorista' ? 'Motorista' : '-'],
          ['Status:', trip.status?.toUpperCase() || '-'],
        ],
        theme: 'plain',
        styles: { fontSize: 10 },
        columnStyles: { 0: { fontStyle: 'bold', cellWidth: 40 }, 1: { cellWidth: 95 } },
      });

      const yAfter = (doc as any).lastAutoTable.finalY + 10;

      if (Number.isFinite(trip.km_inicial) || Number.isFinite(trip.km_final)) {
        // PR7A: km_inicial/km_final vêm de parseFloat e podem ser NaN quando ausentes.
        // NaN não é nullish, então `?.toString() || '-'` exibia "NaN" — usar Number.isFinite.
        const dist = Number.isFinite(trip.km_final) && Number.isFinite(trip.km_inicial) ? trip.km_final - trip.km_inicial : 0;
        autoTable(doc, {
          startY: yAfter,
          body: [
            ['KM Inicial:', Number.isFinite(trip.km_inicial) ? trip.km_inicial.toLocaleString() : '-'],
            ['KM Final:', Number.isFinite(trip.km_final) ? trip.km_final.toLocaleString() : '-'],
            ['Distância:', dist > 0 ? `${dist.toLocaleString()} km` : '-'],
          ],
          theme: 'plain',
          styles: { fontSize: 10 },
          columnStyles: { 0: { fontStyle: 'bold', cellWidth: 35 }, 1: { cellWidth: 100 } },
        });
      }

      const finalY = (doc as any).lastAutoTable?.finalY || yAfter;

      if (fAbs.length > 0) {
        const abs = montarBody(fAbs, (a: any) => [
          a.posto || '-',
          `${Number(a.litros || 0).toFixed(1)}L`,
          a.arlaLitros ? `${a.arlaLitros.toFixed(1)}L (${formatCurrency(a.arlaValor)})` : '-',
          formatCurrency(a.valorTotal)
        ], 4, true);
        autoTable(doc, {
          startY: finalY + 10,
          head: [['Abastecimentos', 'Litros', 'ARLA', 'Valor']],
          body: abs.body,
          foot: [[
            'TOTAL',
            `${fAbs.reduce((s, a) => s + a.litros, 0).toFixed(1)}L`,
            fAbs.some(a => a.arlaValor) ? formatCurrency(fAbs.reduce((s, a) => s + (a.arlaValor || 0), 0)) : '-',
            formatCurrency(fAbs.reduce((s, a) => s + a.valorTotal, 0))
          ]],
          headStyles: { fillColor: [59, 130, 246] },
          footStyles: { fillColor: [241, 245, 249], textColor: [31, 41, 55], fontStyle: 'bold' },
          didDrawCell: linkComprovante(abs.links)
        });
      }

      const yAbs = (doc as any).lastAutoTable?.finalY || finalY;

      if (fDesp.length > 0) {
        const desp = montarBody(fDesp, (d: any) => [
          d.descricao,
          d.tipo || '-',
          d.quemPagou === 'proprietario' ? 'Proprietário' : d.quemPagou === 'motorista' ? 'Motorista' : '-',
          formatCurrency(d.valor)
        ], 4, true);
        autoTable(doc, {
          startY: yAbs + 10,
          head: [['Despesas', 'Tipo', 'Quem Pagou', 'Valor']],
          body: desp.body,
          foot: [['TOTAL', '', '', formatCurrency(fDesp.reduce((s, d) => s + d.valor, 0))]],
          headStyles: { fillColor: [239, 68, 68] },
          footStyles: { fillColor: [241, 245, 249], textColor: [31, 41, 55], fontStyle: 'bold' },
          didDrawCell: linkComprovante(desp.links)
        });
      }

      const yDesp = (doc as any).lastAutoTable?.finalY || yAbs;

      if (fVales.length > 0) {
        // Vales não têm comprovante (mapVale não traz foto_url)
        const vls = montarBody(fVales, (v: any) => [
          'Vale',
          v.descricao || v.posto || 'Vale/Adiantamento',
          v.quemPagou === 'proprietario' ? 'Proprietário' : v.quemPagou === 'motorista' ? 'Motorista' : '-',
          formatCurrency(v.valor)
        ], 4, false);
        autoTable(doc, {
          startY: yDesp + 10,
          head: [['Vales', 'Descrição', 'Quem Pagou', 'Valor']],
          body: vls.body,
          foot: [['TOTAL', '', '', formatCurrency(fVales.reduce((s, v) => s + v.valor, 0))]],
          headStyles: { fillColor: [249, 115, 22] },
          footStyles: { fillColor: [241, 245, 249], textColor: [31, 41, 55], fontStyle: 'bold' }
        });
      }

      const ySummary = (doc as any).lastAutoTable?.finalY || yDesp;
      // Mesmas fórmulas da tela (por viagem, sem Math.abs)
      // PR7A: autônomo não usa comissão — resultado = Faturamento − Gastos (todos os
      // lançamentos do frete, ignorando quem_pagou). Vinculado mantém o modelo atual.
      const isAutonomo = motInfo?.empresaTipo === 'autonomo';
      const percentComissao = motInfo?.percentualComissao || 0;
      const valorComissao = trip.valorFrete * (percentComissao / 100);
      const gastosMotorista = fDesp.filter(d => d.quemPagou === 'motorista').reduce((s, d) => s + d.valor, 0)
        + fAbs.filter(a => a.quemPagou === 'motorista').reduce((s, a) => s + a.valorTotal, 0);
      const gastosProprietario = fDesp.filter(d => d.quemPagou === 'proprietario').reduce((s, d) => s + d.valor, 0)
        + fAbs.filter(a => a.quemPagou === 'proprietario').reduce((s, a) => s + a.valorTotal, 0);
      const valesViagem = fVales.filter(v => v.quemPagou === 'proprietario').reduce((s, v) => s + v.valor, 0);
      const saldoMotorista = valorComissao + gastosMotorista - valesViagem;
      const resultadoEmpresa = trip.valorFrete - valorComissao - gastosProprietario;
      const gastosTotais = fDesp.reduce((s, d) => s + (d.valor || 0), 0) + fAbs.reduce((s, a) => s + (a.valorTotal || 0), 0) + fVales.reduce((s, v) => s + (v.valor || 0), 0);
      const resultadoAut = trip.valorFrete - gastosTotais;

      autoTable(doc, {
        startY: ySummary + 15,
        body: isAutonomo ? [
          ['RESUMO FINANCEIRO', '', ''],
          ['Faturamento', formatCurrency(trip.valorFrete), ''],
          ['Gastos (desp. + abast. + vales)', formatCurrency(gastosTotais), ''],
          ['RESULTADO', formatCurrency(resultadoAut), ''],
        ] : [
          ['RESUMO FINANCEIRO', '', ''],
          ['Valor do Frete', formatCurrency(trip.valorFrete), ''],
          [`Comissão (${percentComissao}%)`, formatCurrency(valorComissao), ''],
          ['Desp./Abast. pagos pelo Motorista', formatCurrency(gastosMotorista), ''],
          ['Vales / Adiantamentos', formatCurrency(valesViagem), ''],
          ['SALDO DO MOTORISTA', formatCurrency(saldoMotorista), ''],
          ['RESULTADO DA EMPRESA', formatCurrency(resultadoEmpresa), ''],
        ],
        theme: 'plain',
        styles: { fontSize: 11 },
        columnStyles: { 0: { fontStyle: 'bold', cellWidth: 80 }, 1: { cellWidth: 40 } },
      });
      const boldRows = isAutonomo ? [0, 3] : [0, 5, 6];
      (doc as any).lastAutoTable?.rows?.forEach((row: any, i: number) => {
        if (boldRows.includes(i)) {
          row.cells.forEach((cell: any) => { cell.styles.fontStyle = 'bold'; cell.styles.fontSize = 12; });
        }
      });

      // ===== Auditoria: lançamentos rejeitados (Etapa D) =====
      // Lê APENAS tripDespRej/tripAbsRej/tripValesRej. Sem foot/total de
      // propósito: nada desta seção entra em soma alguma.
      if (tripDespRej.length > 0 || tripAbsRej.length > 0 || tripValesRej.length > 0) {
        let yRej = ((doc as any).lastAutoTable?.finalY || ySummary) + 15;
        // Título é doc.text manual (não pagina sozinho): perto do rodapé, vira página
        if (yRej > doc.internal.pageSize.getHeight() - 40) {
          doc.addPage();
          yRej = 20;
        }
        doc.setFontSize(12).setFont("helvetica", "bold");
        doc.text('LANÇAMENTOS REJEITADOS — FORA DOS CÁLCULOS', 14, yRej);
        doc.setFontSize(8).setFont("helvetica", "normal");
        doc.text('Exibidos somente para auditoria; não entram em nenhum total.', 14, yRej + 5);
        const estiloRej = {
          headStyles: { fillColor: [148, 163, 184] as any },
          bodyStyles: { textColor: [100, 116, 139] as any }
        };
        let yTab = yRej + 10;
        if (tripDespRej.length > 0) {
          const rej = montarBody(tripDespRej, (d: any) => [
            d.descricao,
            d.tipo || '-',
            'REJEITADO',
            formatCurrency(d.valor)
          ], 4, true, true);
          autoTable(doc, {
            startY: yTab,
            head: [['Despesas rejeitadas', 'Tipo', 'Status', 'Valor']],
            body: rej.body,
            ...estiloRej,
            didDrawCell: linkComprovante(rej.links)
          });
          yTab = (doc as any).lastAutoTable.finalY + 8;
        }
        if (tripAbsRej.length > 0) {
          const rej = montarBody(tripAbsRej, (a: any) => [
            a.posto || '-',
            `${Number(a.litros || 0).toFixed(1)}L`,
            'REJEITADO',
            formatCurrency(a.valorTotal)
          ], 4, true, true);
          autoTable(doc, {
            startY: yTab,
            head: [['Abastecimentos rejeitados', 'Litros', 'Status', 'Valor']],
            body: rej.body,
            ...estiloRej,
            didDrawCell: linkComprovante(rej.links)
          });
          yTab = (doc as any).lastAutoTable.finalY + 8;
        }
        if (tripValesRej.length > 0) {
          // Vales não têm comprovante (mapVale não traz foto_url)
          const rej = montarBody(tripValesRej, (v: any) => [
            v.descricao || v.posto || 'Vale/Adiantamento',
            'Vale',
            'REJEITADO',
            formatCurrency(v.valor)
          ], 4, false, true);
          autoTable(doc, {
            startY: yTab,
            head: [['Vales rejeitados', 'Tipo', 'Status', 'Valor']],
            body: rej.body,
            ...estiloRej
          });
        }
      }

      doc.save(`Frete_${trip.origem}_${trip.destino}_${safeFmt(trip.data, 'ddMMyyyy')}.pdf`);
    } catch (error) {
      console.error('Erro ao gerar PDF:', error);
      alert('Ocorreu um erro ao gerar o relatório.');
    } finally {
      setIsGenerating(false);
    }
  };

  // PDF Auditoria mensal de UM motorista. Reusa o padrão do PDF da viagem,
  // mas com helpers DUPLICADOS (montarBody/linkComprovante) para NÃO tocar
  // gerarPDFViagem (já validado). Sem endpoint novo: itera fretesDetalhados e
  // busca despesas/abastecimentos/vales por frete_id. Fórmulas idênticas ao detalhe.
  const gerarPDFAuditoriaMensalMotorista = async () => {
    if (selectedMot === 'todos') return;
    const motInfo = motoristas.find(m => m.uid === selectedMot);
    const trips = fretesDetalhados;
    if (!trips || trips.length === 0) {
      alert('Nenhum frete finalizado para este motorista no período selecionado.');
      return;
    }
    try {
      setIsGenerating(true);
      const doc = new jsPDF();

      // Linha de "Evidência": Ref (UUID) do lançamento + justificativa + status do comprovante.
      const montarBody = (
        itens: any[], linhaPrincipal: (item: any) => any[], colunas: number,
        comComprovante: boolean, justificativaObrigatoria = false
      ) => {
        const body: any[] = []; const links: Record<number, string> = {};
        itens.forEach(item => {
          body.push(linhaPrincipal(item));
          const partes: string[] = [];
          if (item.id) partes.push(`Ref. interna: ${String(item.id).substring(0, 8)}`);
          if (item.status) partes.push(`Status: ${String(item.status).toUpperCase()}`);
          const obs = item.obsResolucao || (justificativaObrigatoria ? 'Sem justificativa informada' : '');
          if (obs) partes.push(`Justificativa: ${obs}`);
          if (comComprovante) {
            if (item.fotoUrl) { links[body.length] = item.fotoUrl; partes.push('Ver comprovante'); }
            else partes.push('Sem comprovante');
          }
          if (partes.length > 0) {
            body.push([{ content: 'Comprovante — ' + partes.join('   •   '), colSpan: colunas,
              styles: { fontSize: 8, textColor: [100, 116, 139], fontStyle: 'italic' } }]);
          }
        });
        return { body, links };
      };
      const linkComprovante = (links: Record<number, string>) => (data: any) => {
        const url = links[data.row.index];
        if (data.section === 'body' && url) {
          doc.link(data.cell.x, data.cell.y, data.cell.width, data.cell.height, { url });
        }
      };
      const chunkArray = <T,>(arr: T[], size: number): T[][] => {
        const chunks: T[][] = [];
        for (let i = 0; i < arr.length; i += size) chunks.push(arr.slice(i, i + size));
        return chunks;
      };
      const resolvido = (s: string) => s === 'aprovado' || s === 'finalizado';
      const rejeitado = (s: string) => s === 'rejeitado';
      const mapDesp = (d: any) => ({ id: d.id, status: d.status, valor: parseFloat(d.valor), descricao: d.descricao, tipo: d.tipo,
        quemPagou: d.quem_pagou, data: d.data, frete_id: d.frete_id, fotoUrl: d.foto_url, obsResolucao: d.obs_resolucao });
      const mapAbs = (a: any) => ({ id: a.id, status: a.status, valorTotal: parseFloat(a.valor_total), litros: parseFloat(a.litros),
        arlaLitros: a.arla_litros ? parseFloat(a.arla_litros) : null, arlaValor: a.arla_valor ? parseFloat(a.arla_valor) : null,
        posto: a.posto, quemPagou: a.quem_pagou, data: a.data, frete_id: a.frete_id, fotoUrl: a.foto_url, obsResolucao: a.obs_resolucao });
      const mapVale = (v: any) => ({ id: v.id, status: v.status, valor: parseFloat(v.valor), descricao: v.descricao || v.posto || '',
        posto: v.posto, quemPagou: v.quem_pagou, data: v.data, frete_id: v.frete_id, obsResolucao: v.obs_resolucao });

      // Cabeçalho padrão (logo per-tenant + empresa/fallback + carimbo de geração).
      await desenharBrandingRelatorio(doc, { geradoPor: user?.nome || user?.email || null, isSuperAdmin: isSuperAdmin, empresaNome: user?.empresa_nome || null });
      const monthLabel = rotuloPeriodoHistorico();
      doc.setFontSize(16).setFont("helvetica", "bold");
      doc.text('AUDITORIA MENSAL DE FRETES POR MOTORISTA', 105, 42, { align: 'center' });
      doc.setFontSize(8).setFont("helvetica", "italic");
      doc.text('Documento de apoio à auditoria. Não substitui conferência fiscal/contábil nem garante ausência de fraude.', 105, 47, { align: 'center' });
      doc.setFontSize(10).setFont("helvetica", "normal");
      doc.text(`Período: ${monthLabel.toUpperCase()} | Motorista: ${(motInfo?.nomeCompleto || 'N/A').toUpperCase()}`, 14, 54);
      doc.text(`Emitido em: ${new Date().toLocaleString('pt-BR')}`, 14, 59);

      // PR7A: autônomo não usa comissão — resultado = Faturamento − Gastos (todos os lançamentos).
      const isAutonomo = motInfo?.empresaTipo === 'autonomo';
      const pct = motInfo?.percentualComissao || 0;
      let pFrete = 0, pComissao = 0, pSaldoMot = 0, pResultEmp = 0, pGastosMot = 0, pGastosProp = 0, pVales = 0, pGastosTotais = 0;
      let nRejDesp = 0, nRejAbs = 0, nRejVale = 0, vRej = 0, nSemComp = 0, nViagensAlerta = 0;
      let primeiro = true;

      // Fase 1: pré-carregar dados em batches (max 5 fretes por batch)
      const tripsData = new Map<string, { despesas: any[], abastecimentos: any[], vales: any[], despRej: any[], absRej: any[], valesRej: any[] }>();
      const batches = chunkArray(trips, 5);

      for (const batch of batches) {
        const results = await Promise.all(batch.map(trip =>
          Promise.all([
            api.get('/despesas?frete_id=' + trip.id),
            api.get('/abastecimentos?frete_id=' + trip.id),
            api.get('/vales?frete_id=' + trip.id),
          ]).then(([rd, ra, rv]) => ({
            id: trip.id,
            despesas: (rd.data || []).filter((d: any) => resolvido(d.status)).map(mapDesp),
            abastecimentos: (ra.data || []).filter((a: any) => resolvido(a.status)).map(mapAbs),
            vales: (rv.data || []).filter((v: any) => resolvido(v.status)).map(mapVale),
            despRej: (rd.data || []).filter((d: any) => rejeitado(d.status)).map(mapDesp),
            absRej: (ra.data || []).filter((a: any) => rejeitado(a.status)).map(mapAbs),
            valesRej: (rv.data || []).filter((v: any) => rejeitado(v.status)).map(mapVale),
          }))
        ));
        for (const r of results) {
          tripsData.set(r.id, { despesas: r.despesas, abastecimentos: r.abastecimentos, vales: r.vales, despRej: r.despRej, absRej: r.absRej, valesRej: r.valesRej });
        }
      }

      // Fase 2: processar em ordem original (síncrono, sem chamadas de rede)
      for (const trip of trips) {
        const data = tripsData.get(trip.id);
        if (!data) continue;
        const fDesp: any[] = data.despesas;
        const fAbs: any[] = data.abastecimentos;
        const fVales: any[] = data.vales;
        const fDespRej: any[] = data.despRej;
        const fAbsRej: any[] = data.absRej;
        const fValesRej: any[] = data.valesRej;

        let y = 66;
        if (!primeiro) { doc.addPage(); y = 18; }
        primeiro = false;

        const dist = trip.km_final && trip.km_inicial ? trip.km_final - trip.km_inicial : 0;
        doc.setFontSize(12).setFont("helvetica", "bold");
        doc.text(`FRETE: ${trip.origem} > ${trip.destino}`, 14, y);
        autoTable(doc, {
          startY: y + 4,
          body: [
            ['Ref (frete_id):', String(trip.id), 'Data:', safeFmt(trip.data, 'dd/MM/yyyy')],
            ['Motorista:', motInfo?.nomeCompleto || '-', 'Placa:', trip.placa || '-'],
            ['Status:', (trip.status || '-').toUpperCase(), 'Quem Recebeu:',
              trip.quemRecebeu === 'proprietario' ? 'Proprietário' : trip.quemRecebeu === 'motorista' ? 'Motorista' : '-'],
            ['Valor Frete:', formatCurrency(trip.valorFrete), 'Distância:', dist > 0 ? `${dist.toLocaleString()} km` : '-'],
          ],
          theme: 'plain', styles: { fontSize: 9 },
          columnStyles: { 0: { fontStyle: 'bold' }, 2: { fontStyle: 'bold' } },
        });
        let cy = (doc as any).lastAutoTable.finalY + 6;

        if (fAbs.length > 0) {
          const abs = montarBody(fAbs, (a: any) => [a.posto || '-', `${Number(a.litros || 0).toFixed(1)}L`,
            a.arlaLitros ? `${a.arlaLitros.toFixed(1)}L (${formatCurrency(a.arlaValor)})` : '-', formatCurrency(a.valorTotal)], 4, true);
          autoTable(doc, { startY: cy, head: [['Abastecimentos', 'Litros', 'ARLA', 'Valor']], body: abs.body,
            foot: [['TOTAL', `${fAbs.reduce((s, a) => s + a.litros, 0).toFixed(1)}L`,
              fAbs.some(a => a.arlaValor) ? formatCurrency(fAbs.reduce((s, a) => s + (a.arlaValor || 0), 0)) : '-',
              formatCurrency(fAbs.reduce((s, a) => s + a.valorTotal, 0))]],
            headStyles: { fillColor: [59, 130, 246] }, footStyles: { fillColor: [241, 245, 249], textColor: [31, 41, 55], fontStyle: 'bold' },
            didDrawCell: linkComprovante(abs.links) });
          cy = (doc as any).lastAutoTable.finalY + 6;
        }
        if (fDesp.length > 0) {
          const desp = montarBody(fDesp, (d: any) => [d.descricao, d.tipo || '-',
            d.quemPagou === 'proprietario' ? 'Proprietário' : d.quemPagou === 'motorista' ? 'Motorista' : '-', formatCurrency(d.valor)], 4, true);
          autoTable(doc, { startY: cy, head: [['Despesas', 'Tipo', 'Quem Pagou', 'Valor']], body: desp.body,
            foot: [['TOTAL', '', '', formatCurrency(fDesp.reduce((s, d) => s + d.valor, 0))]],
            headStyles: { fillColor: [239, 68, 68] }, footStyles: { fillColor: [241, 245, 249], textColor: [31, 41, 55], fontStyle: 'bold' },
            didDrawCell: linkComprovante(desp.links) });
          cy = (doc as any).lastAutoTable.finalY + 6;
        }
        if (fVales.length > 0) {
          const vls = montarBody(fVales, (v: any) => ['Vale', v.descricao || v.posto || 'Vale/Adiantamento',
            v.quemPagou === 'proprietario' ? 'Proprietário' : v.quemPagou === 'motorista' ? 'Motorista' : '-', formatCurrency(v.valor)], 4, false);
          autoTable(doc, { startY: cy, head: [['Vales', 'Descrição', 'Quem Pagou', 'Valor']], body: vls.body,
            foot: [['TOTAL', '', '', formatCurrency(fVales.reduce((s, v) => s + v.valor, 0))]],
            headStyles: { fillColor: [249, 115, 22] }, footStyles: { fillColor: [241, 245, 249], textColor: [31, 41, 55], fontStyle: 'bold' } });
          cy = (doc as any).lastAutoTable.finalY + 6;
        }

        // Fórmulas IDÊNTICAS ao detalhe da viagem (gerarPDFViagem) — não alteradas
        const valorComissao = trip.valorFrete * (pct / 100);
        const gastosMotorista = fDesp.filter(d => d.quemPagou === 'motorista').reduce((s, d) => s + d.valor, 0)
          + fAbs.filter(a => a.quemPagou === 'motorista').reduce((s, a) => s + a.valorTotal, 0);
        const gastosProprietario = fDesp.filter(d => d.quemPagou === 'proprietario').reduce((s, d) => s + d.valor, 0)
          + fAbs.filter(a => a.quemPagou === 'proprietario').reduce((s, a) => s + a.valorTotal, 0);
        const valesViagem = fVales.filter(v => v.quemPagou === 'proprietario').reduce((s, v) => s + v.valor, 0);
        const saldoMotorista = valorComissao + gastosMotorista - valesViagem;
        const resultadoEmpresa = trip.valorFrete - valorComissao - gastosProprietario;
        const gastosTotaisTrip = fDesp.reduce((s, d) => s + (d.valor || 0), 0) + fAbs.reduce((s, a) => s + (a.valorTotal || 0), 0) + fVales.reduce((s, v) => s + (v.valor || 0), 0);
        pFrete += trip.valorFrete; pComissao += valorComissao; pSaldoMot += saldoMotorista; pResultEmp += resultadoEmpresa;
        pGastosMot += gastosMotorista; pGastosProp += gastosProprietario; pVales += valesViagem; pGastosTotais += gastosTotaisTrip;

        autoTable(doc, { startY: cy,
          body: isAutonomo ? [
            ['Faturamento', formatCurrency(trip.valorFrete)],
            ['Gastos (desp. + abast. + vales)', formatCurrency(gastosTotaisTrip)],
            ['RESULTADO', formatCurrency(trip.valorFrete - gastosTotaisTrip)],
          ] : [
            ['Comissão', formatCurrency(valorComissao)],
            ['Desp./Abast. pagos pelo Motorista', formatCurrency(gastosMotorista)],
            ['Desp./Abast. pagos pelo Proprietário', formatCurrency(gastosProprietario)],
            ['Vales / Adiantamentos', formatCurrency(valesViagem)],
            ['SALDO DO MOTORISTA', formatCurrency(saldoMotorista)],
            ['RESULTADO DA EMPRESA', formatCurrency(resultadoEmpresa)],
          ],
          theme: 'plain', styles: { fontSize: 10 }, columnStyles: { 0: { fontStyle: 'bold', cellWidth: 95 } } });
        cy = (doc as any).lastAutoTable.finalY + 8;

        // ===== ALERTAS DE AUDITORIA (por viagem) =====
        const despSemComp = fDesp.filter(d => !d.fotoUrl).length;
        const absSemComp = fAbs.filter(a => !a.fotoUrl).length;
        const totalRej = fDespRej.length + fAbsRej.length + fValesRej.length;
        const alertas: string[] = [];
        if (fDesp.length === 0 && fAbs.length === 0 && fVales.length === 0) alertas.push('Frete sem lançamentos aprovados/finalizados.');
        if (!trip.km_inicial || !trip.km_final) alertas.push('KM inicial e/ou final ausente.');
        if (dist <= 0) alertas.push('Distância zerada ou incompleta.');
        if (despSemComp > 0) alertas.push(`${despSemComp} despesa(s) aprovada(s)/finalizada(s) sem comprovante.`);
        if (absSemComp > 0) alertas.push(`${absSemComp} abastecimento(s) aprovado(s)/finalizado(s) sem comprovante.`);
        if (fDespRej.some(d => !d.obsResolucao)) alertas.push('Despesa rejeitada sem justificativa.');
        if (fAbsRej.some(a => !a.obsResolucao)) alertas.push('Abastecimento rejeitado sem justificativa.');
        if (fValesRej.some(v => !v.obsResolucao)) alertas.push('Vale rejeitado sem justificativa.');
        if (totalRej > 0) alertas.push(`${totalRej} lançamento(s) rejeitado(s) (fora dos cálculos).`);
        if (valesViagem > 0) alertas.push('Vales/adiantamentos impactando o saldo do motorista.');

        nSemComp += despSemComp + absSemComp;
        nRejDesp += fDespRej.length; nRejAbs += fAbsRej.length; nRejVale += fValesRej.length;
        vRej += fDespRej.reduce((s, d) => s + d.valor, 0) + fAbsRej.reduce((s, a) => s + a.valorTotal, 0) + fValesRej.reduce((s, v) => s + v.valor, 0);
        if (alertas.length > 0) nViagensAlerta++;

        if (alertas.length > 0) {
          if (cy > doc.internal.pageSize.getHeight() - 40) { doc.addPage(); cy = 18; }
          autoTable(doc, { startY: cy,
            head: [['ALERTAS DE AUDITORIA']],
            body: alertas.map(a => [a]),
            headStyles: { fillColor: [202, 138, 4] }, bodyStyles: { textColor: [120, 53, 15], fontSize: 9 } });
          cy = (doc as any).lastAutoTable.finalY + 8;
        }

        // ===== Rejeitados — evidência, fora dos cálculos =====
        if (totalRej > 0) {
          if (cy > doc.internal.pageSize.getHeight() - 40) { doc.addPage(); cy = 18; }
          doc.setFontSize(11).setFont("helvetica", "bold");
          doc.text('LANÇAMENTOS REJEITADOS — FORA DOS CÁLCULOS', 14, cy);
          const estiloRej = { headStyles: { fillColor: [148, 163, 184] as any }, bodyStyles: { textColor: [100, 116, 139] as any } };
          let yt = cy + 4;
          if (fDespRej.length > 0) {
            const r = montarBody(fDespRej, (d: any) => [d.descricao, d.tipo || '-', 'REJEITADO', formatCurrency(d.valor)], 4, true, true);
            autoTable(doc, { startY: yt, head: [['Despesas rejeitadas', 'Tipo', 'Status', 'Valor']], body: r.body, ...estiloRej, didDrawCell: linkComprovante(r.links) });
            yt = (doc as any).lastAutoTable.finalY + 6;
          }
          if (fAbsRej.length > 0) {
            const r = montarBody(fAbsRej, (a: any) => [a.posto || '-', `${Number(a.litros || 0).toFixed(1)}L`, 'REJEITADO', formatCurrency(a.valorTotal)], 4, true, true);
            autoTable(doc, { startY: yt, head: [['Abastecimentos rejeitados', 'Litros', 'Status', 'Valor']], body: r.body, ...estiloRej, didDrawCell: linkComprovante(r.links) });
            yt = (doc as any).lastAutoTable.finalY + 6;
          }
          if (fValesRej.length > 0) {
            const r = montarBody(fValesRej, (v: any) => [v.descricao || v.posto || 'Vale/Adiantamento', 'Vale', 'REJEITADO', formatCurrency(v.valor)], 4, false, true);
            autoTable(doc, { startY: yt, head: [['Vales rejeitados', 'Tipo', 'Status', 'Valor']], body: r.body, ...estiloRej });
          }
        }
      }

      // ===== RESUMO DE MATERIALIDADE (período) =====
      doc.addPage();
      doc.setFontSize(14).setFont("helvetica", "bold");
      doc.text('RESUMO DE MATERIALIDADE — PERÍODO', 14, 18);
      autoTable(doc, { startY: 24,
        body: [
          ['Fretes auditados', String(trips.length)],
          ...(isAutonomo ? [
            ['Total de Fretes (Faturamento)', formatCurrency(pFrete)],
            ['Total de Gastos (desp. + abast. + vales)', formatCurrency(pGastosTotais)],
            ['RESULTADO TOTAL', formatCurrency(pFrete - pGastosTotais)],
          ] : [
            ['Total de Fretes', formatCurrency(pFrete)],
            [`Total de Comissão (${pct}%)`, formatCurrency(pComissao)],
            ['Total Desp./Abast. pagos pelo Motorista', formatCurrency(pGastosMot)],
            ['Total Desp./Abast. pagos pelo Proprietário', formatCurrency(pGastosProp)],
            ['Total de Vales/Adiantamentos', formatCurrency(pVales)],
            ['SALDO TOTAL DO MOTORISTA', formatCurrency(pSaldoMot)],
            ['RESULTADO TOTAL DA EMPRESA', formatCurrency(pResultEmp)],
          ]),
          ['Rejeitados (fora dos cálculos)', `${nRejDesp} desp. • ${nRejAbs} abast. • ${nRejVale} vales — ${formatCurrency(vRej)}`],
          ['Lançamentos sem comprovante', String(nSemComp)],
          ['Fretes com alerta', `${nViagensAlerta} de ${trips.length}`],
        ],
        theme: 'plain', styles: { fontSize: 11 }, columnStyles: { 0: { fontStyle: 'bold', cellWidth: 110 } } });

      doc.save(`Auditoria_${(motInfo?.nomeCompleto || 'motorista').replace(/\s+/g, '_')}_${monthLabel.replace(/[\\/:]/g, '-')}.pdf`);
    } catch (error) {
      console.error('Erro ao gerar PDF de auditoria:', error);
      alert('Ocorreu um erro ao gerar a auditoria.');
    } finally {
      setIsGenerating(false);
    }
  };

  const renderDetalheViagem = () => {
    const trip = fretesDetalhados.find(f => f.id === selectedTripId);
    if (!trip) {
      return (
        <div className="py-20 text-center text-gray-500">
          <Truck size={48} className="mx-auto mb-3 text-gray-300" />
          <p>Carregando dados do frete...</p>
        </div>
      );
    }

    const fDesp = tripDesp;
    const fAbs = tripAbs;
    const fVales = tripVales;
    const fDespRej = tripDespRej;
    const fAbsRej = tripAbsRej;
    const fValesRej = tripValesRej;
    const temRejeitados = fDespRej.length > 0 || fAbsRej.length > 0 || fValesRej.length > 0;
    const dist = trip.km_final && trip.km_inicial ? trip.km_final - trip.km_inicial : 0;
    const litrosTotal = fAbs.reduce((s, a) => s + a.litros, 0);
    const media = litrosTotal > 0 && dist > 0 ? (dist / litrosTotal).toFixed(2) : null;
    const totalDesp = fDesp.reduce((s, d) => s + d.valor, 0);
    const totalAbs = fAbs.reduce((s, a) => s + a.valorTotal, 0);
    const totalVales = fVales.reduce((s, v) => s + v.valor, 0);
    // Cálculo por viagem (somente lançamentos desta viagem; sem Math.abs — sinal real)
    const percentComissao = motoristas.find(m => m.uid === selectedMot)?.percentualComissao || 0;
    const comissaoViagem = trip.valorFrete * (percentComissao / 100);
    const gastosMotorista = fDesp.filter(d => d.quemPagou === 'motorista').reduce((s, d) => s + d.valor, 0)
      + fAbs.filter(a => a.quemPagou === 'motorista').reduce((s, a) => s + a.valorTotal, 0);
    const gastosProprietario = fDesp.filter(d => d.quemPagou === 'proprietario').reduce((s, d) => s + d.valor, 0)
      + fAbs.filter(a => a.quemPagou === 'proprietario').reduce((s, a) => s + a.valorTotal, 0);
    const valesViagem = fVales.filter(v => v.quemPagou === 'proprietario').reduce((s, v) => s + v.valor, 0);
    const saldoMotoristaViagem = comissaoViagem + gastosMotorista - valesViagem;
    const resultadoEmpresaViagem = trip.valorFrete - comissaoViagem - gastosProprietario;
    // PR7A: autônomo = Faturamento − Gastos (todos os lançamentos do frete, ignorando quem_pagou).
    const isAutonomo = motoristas.find(m => m.uid === selectedMot)?.empresaTipo === 'autonomo';
    const gastosTotaisViagem = totalDesp + totalAbs + totalVales;
    const resultadoViagemAut = trip.valorFrete - gastosTotaisViagem;

    return (
      <>
        <button onClick={() => setSelectedTripId(null)} className="flex items-center text-blue-600 hover:text-blue-800 font-bold transition-colors">
          <ChevronLeft size={20} className="mr-1" /> Voltar para Fretes
        </button>

        <div className="bg-blue-600 p-6 rounded-xl shadow-lg text-white">
          <div className="flex flex-wrap justify-between items-start gap-4">
            <div>
              <h2 className="text-2xl font-bold">{trip.origem} → {trip.destino}</h2>
              <p className="text-blue-200 text-sm mt-1">
                {safeFmt(trip.data, 'dd/MM/yyyy')} • {trip.placa || '-'}
              </p>
            </div>
            <div className="text-right">
              <p className="text-3xl font-black">{Number.isFinite(trip.valorFrete) ? formatCurrency(trip.valorFrete) : '—'}</p>
              {trip.modalidadeCalculo === 'tonelada_km' && (
                <p className="text-blue-100 text-xs mt-1">
                  Tonelada/km{trip.toneladas ? ` · ${trip.toneladas} t` : ''}{trip.valorToneladaKm ? ` × ${formatCurrency(trip.valorToneladaKm)}/t·km` : ''}
                </p>
              )}
              <span className={`inline-block mt-1 px-3 py-1 rounded-lg text-xs font-bold uppercase ${
                trip.status === 'finalizado' ? 'bg-green-500' :
                trip.status === 'ativo' ? 'bg-blue-400' :
                trip.status === 'cancelado' ? 'bg-red-500' :
                'bg-yellow-500'
              }`}>{trip.status}</span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100">
            <p className="text-[10px] font-bold text-gray-400 uppercase mb-1">KM Inicial</p>
            <p className="text-xl font-bold text-gray-800">{trip.km_inicial ? trip.km_inicial.toLocaleString() : '-'}</p>
          </div>
          <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100">
            <p className="text-[10px] font-bold text-gray-400 uppercase mb-1">KM Final</p>
            <p className="text-xl font-bold text-gray-800">{trip.km_final ? trip.km_final.toLocaleString() : '-'}</p>
          </div>
          <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100">
            <p className="text-[10px] font-bold text-gray-400 uppercase mb-1">Distância</p>
            <p className="text-xl font-bold text-blue-600">{dist > 0 ? `${dist.toLocaleString()} km` : '-'}</p>
          </div>
          <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100">
            <p className="text-[10px] font-bold text-gray-400 uppercase mb-1">Média Consumo</p>
            <p className="text-xl font-bold text-green-600">{media ? `${media} km/l` : '-'}</p>
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
          <h3 className="font-bold text-gray-700 flex items-center mb-3">
            <Camera size={18} className="mr-2 text-blue-600" />Fotos do odômetro
          </h3>
          {!trip.fotoOdometroInicialPath ? (
            // Frete legado (criado antes do fluxo de odômetro): nunca teve foto. Mostra
            // aviso discreto em vez de dois "Não enviada" que pareceriam pendência.
            <p className="text-xs text-gray-400">Frete legado — anterior ao fluxo de fotos de odômetro; não há fotos a exibir.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {([
                ['inicial', 'Odômetro inicial', trip.fotoOdometroInicialPath],
                ['final', 'Odômetro final', trip.fotoOdometroFinalPath],
              ] as const).map(([tipo, label, path]) => (
                <div key={tipo} className="rounded-lg border border-gray-100 bg-gray-50 p-3 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold text-gray-700 uppercase">{label}</p>
                    {/* Fluxo novo: foto ausente é PENDÊNCIA (âmbar), não estado neutro. */}
                    <p className={`text-xs mt-1 ${path ? 'text-green-700' : 'text-amber-600'}`}>{path ? 'Enviada' : 'Pendente'}</p>
                  </div>
                  {path && (
                    <button onClick={() => abrirFotoOdometro(trip.id, tipo)} className="px-3 py-2 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 transition-colors">
                      Ver foto
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Comprovação de entrega (POD) e ocorrências também no detalhe do
            Histórico — antes só existiam em Fretes/Torre (2026-12-17). */}
        <FreteEpodOcorrencias freteId={trip.id} />

        <div className="bg-white rounded-xl shadow-sm border border-gray-100">
          <div className="p-4 border-b border-gray-100">
            <h3 className="font-bold text-gray-700 flex items-center">
              <FileText size={18} className="mr-2 text-blue-600" /> Lançamentos do Frete
            </h3>
          </div>
          {fAbs.length === 0 && fDesp.length === 0 && fVales.length === 0 ? (
            <div className="p-6 text-center text-gray-400">
              {temRejeitados
                ? 'Nenhum lançamento aprovado para este frete — há apenas lançamentos rejeitados (abaixo).'
                : 'Nenhum lançamento registrado para este frete.'}
            </div>
          ) : (
            <div className="p-4 space-y-4">
              {fAbs.length > 0 && (
                <div>
                  <p className="text-[10px] font-bold text-blue-600 uppercase mb-2 flex items-center"><Fuel size={14} className="mr-1" /> Abastecimentos</p>
                  {fAbs.map((a, i) => (
                    <div key={`a-${i}`} className="flex justify-between items-center text-sm bg-blue-50/50 rounded-lg px-3 py-2 border border-blue-100 mb-1">
                      <span className="text-gray-700">{a.posto} <span className="text-gray-400">({a.litros.toFixed(1)}L)</span>{a.fotoUrl && <> • <a href={a.fotoUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">Ver comprovante</a></>}{a.obsResolucao && <span className="block text-xs text-gray-500 italic">Justificativa: {a.obsResolucao}</span>}</span>
                      <span className="font-bold text-gray-800">{formatCurrency(a.valorTotal)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between items-center text-sm font-bold text-gray-800 bg-blue-100/50 rounded-lg px-3 py-2 mt-1">
                    <span>Total Abastecimentos ({litrosTotal.toFixed(1)}L)</span>
                    <span>{formatCurrency(totalAbs)}</span>
                  </div>
                </div>
              )}
              {fDesp.length > 0 && (
                <div>
                  <p className="text-[10px] font-bold text-red-500 uppercase mb-2 flex items-center"><FileText size={14} className="mr-1" /> Despesas</p>
                  {fDesp.map((d, i) => (
                    <div key={`d-${i}`} className="flex justify-between items-center text-sm bg-red-50/50 rounded-lg px-3 py-2 border border-red-100 mb-1">
                      <span className="text-gray-700">{d.descricao}{d.fotoUrl && <> • <a href={d.fotoUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">Ver comprovante</a></>}{d.obsResolucao && <span className="block text-xs text-gray-500 italic">Justificativa: {d.obsResolucao}</span>}</span>
                      <span className="font-bold text-gray-800">{formatCurrency(d.valor)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between items-center text-sm font-bold text-gray-800 bg-red-100/50 rounded-lg px-3 py-2 mt-1">
                    <span>Total Despesas</span>
                    <span>{formatCurrency(totalDesp)}</span>
                  </div>
                </div>
              )}
              {fVales.length > 0 && (
                <div>
                  <p className="text-[10px] font-bold text-orange-500 uppercase mb-2 flex items-center"><DollarSign size={14} className="mr-1" /> Vales / Adiantamentos</p>
                  {fVales.map((v, i) => (
                    <div key={`v-${i}`} className="flex justify-between items-center text-sm bg-orange-50/50 rounded-lg px-3 py-2 border border-orange-100 mb-1">
                      <span className="text-gray-700">{v.descricao || v.posto || 'Vale/Adiantamento'}{v.obsResolucao && <span className="block text-xs text-gray-500 italic">Justificativa: {v.obsResolucao}</span>}</span>
                      <span className="font-bold text-orange-700">{formatCurrency(v.valor)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between items-center text-sm font-bold text-gray-800 bg-orange-100/50 rounded-lg px-3 py-2 mt-1">
                    <span>Total Vales</span>
                    <span>{formatCurrency(totalVales)}</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {temRejeitados && (
          <div className="bg-white rounded-xl shadow-sm border border-red-200">
            <div className="p-4 border-b border-red-100">
              <h3 className="font-bold text-red-700 flex items-center">
                <FileText size={18} className="mr-2 text-red-600" /> Lançamentos rejeitados (fora dos cálculos)
              </h3>
              <p className="text-xs text-gray-400 mt-1">Exibidos somente para auditoria — não entram em nenhum total nem no saldo.</p>
            </div>
            <div className="p-4 space-y-4">
              {fDespRej.length > 0 && (
                <div>
                  <p className="text-[10px] font-bold text-red-500 uppercase mb-2 flex items-center"><FileText size={14} className="mr-1" /> Despesas rejeitadas</p>
                  {fDespRej.map((d, i) => (
                    <div key={`dr-${i}`} className="flex justify-between items-center text-sm bg-gray-50 rounded-lg px-3 py-2 border border-gray-200 mb-1">
                      <span className="text-gray-600">
                        <span className="inline-block mr-2 px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-red-100 text-red-700">Rejeitado</span>
                        {d.descricao}{d.fotoUrl && <> • <a href={d.fotoUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">Ver comprovante</a></>}
                        <span className="block text-xs text-gray-500 italic">Justificativa: {d.obsResolucao || 'Sem justificativa informada'}</span>
                      </span>
                      <span className="font-bold text-gray-400 line-through">{formatCurrency(d.valor)}</span>
                    </div>
                  ))}
                </div>
              )}
              {fAbsRej.length > 0 && (
                <div>
                  <p className="text-[10px] font-bold text-red-500 uppercase mb-2 flex items-center"><Fuel size={14} className="mr-1" /> Abastecimentos rejeitados</p>
                  {fAbsRej.map((a, i) => (
                    <div key={`ar-${i}`} className="flex justify-between items-center text-sm bg-gray-50 rounded-lg px-3 py-2 border border-gray-200 mb-1">
                      <span className="text-gray-600">
                        <span className="inline-block mr-2 px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-red-100 text-red-700">Rejeitado</span>
                        {a.posto} <span className="text-gray-400">({a.litros.toFixed(1)}L)</span>{a.fotoUrl && <> • <a href={a.fotoUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">Ver comprovante</a></>}
                        <span className="block text-xs text-gray-500 italic">Justificativa: {a.obsResolucao || 'Sem justificativa informada'}</span>
                      </span>
                      <span className="font-bold text-gray-400 line-through">{formatCurrency(a.valorTotal)}</span>
                    </div>
                  ))}
                </div>
              )}
              {fValesRej.length > 0 && (
                <div>
                  <p className="text-[10px] font-bold text-red-500 uppercase mb-2 flex items-center"><DollarSign size={14} className="mr-1" /> Vales rejeitados</p>
                  {fValesRej.map((v, i) => (
                    <div key={`vr-${i}`} className="flex justify-between items-center text-sm bg-gray-50 rounded-lg px-3 py-2 border border-gray-200 mb-1">
                      <span className="text-gray-600">
                        <span className="inline-block mr-2 px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-red-100 text-red-700">Rejeitado</span>
                        {v.descricao || v.posto || 'Vale/Adiantamento'}
                        <span className="block text-xs text-gray-500 italic">Justificativa: {v.obsResolucao || 'Sem justificativa informada'}</span>
                      </span>
                      <span className="font-bold text-gray-400 line-through">{formatCurrency(v.valor)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
          <h4 className="flex items-center text-gray-800 mb-4 font-bold text-lg">
            <TrendingUp className="mr-2 text-green-600" size={20} /> Resumo Financeiro
          </h4>
          <div className="space-y-3">
            <div className="flex justify-between items-center text-sm border-b border-gray-50 pb-2">
              <span className="text-gray-500">{isAutonomo ? 'Faturamento' : 'Valor do Frete'}</span>
              <span className="font-bold text-gray-800">{formatCurrency(trip.valorFrete)}</span>
            </div>
            {isAutonomo ? (
              <>
                <div className="flex justify-between items-center text-sm border-b border-gray-50 pb-2">
                  <span className="text-gray-500">Gastos (desp. + abast. + vales)</span>
                  <span className="font-bold text-red-600">-{formatCurrency(gastosTotaisViagem)}</span>
                </div>
                <div className="flex justify-between items-center text-base font-extrabold bg-gray-50 p-3 rounded-lg">
                  <span className="text-gray-700">RESULTADO</span>
                  <span className={resultadoViagemAut >= 0 ? 'text-green-600' : 'text-red-600'}>{formatCurrency(resultadoViagemAut)}</span>
                </div>
                <p className="text-[10px] text-gray-400 px-1">* Faturamento (−) Gastos do frete (desp., abast. e vales), somente deste frete.</p>
              </>
            ) : (
              <>
                <div className="flex justify-between items-center text-sm border-b border-gray-50 pb-2">
                  <span className="text-gray-500">Comissão do Motorista ({percentComissao}%)</span>
                  <span className="font-bold text-blue-600">{formatCurrency(comissaoViagem)}</span>
                </div>
                <div className="flex justify-between items-center text-sm border-b border-gray-50 pb-2">
                  <span className="text-gray-500">Desp./Abast. pagos pelo Motorista</span>
                  <span className="font-bold text-green-600">+{formatCurrency(gastosMotorista)}</span>
                </div>
                <div className="flex justify-between items-center text-sm border-b border-gray-50 pb-2">
                  <span className="text-gray-500">Vales / Adiantamentos</span>
                  <span className="font-bold text-red-600">-{formatCurrency(valesViagem)}</span>
                </div>
                <div className="flex justify-between items-center text-base font-extrabold bg-gray-50 p-3 rounded-lg">
                  <span className="text-gray-700">SALDO DO MOTORISTA</span>
                  <span className={saldoMotoristaViagem >= 0 ? 'text-green-600' : 'text-red-600'}>{formatCurrency(saldoMotoristaViagem)}</span>
                </div>
                <div className="flex justify-between items-center text-sm font-bold pt-3 border-t border-gray-100">
                  <span className="text-gray-600 flex items-center"><TrendingUp size={16} className="mr-2 text-green-500" /> RESULTADO DA EMPRESA (deste frete)</span>
                  <span className={resultadoEmpresaViagem >= 0 ? 'text-gray-900' : 'text-red-600'}>{formatCurrency(resultadoEmpresaViagem)}</span>
                </div>
                <p className="text-[10px] text-gray-400 px-1">* Frete (−) Comissão (−) Desp./Abast. pagos pela empresa, somente deste frete.</p>
              </>
            )}
          </div>
        </div>

        <div className="flex justify-center">
          <button
            onClick={() => gerarPDFViagem(trip)}
            disabled={isGenerating || tripLoading}
            className="flex items-center px-6 py-3 bg-green-700 text-white rounded-xl font-bold shadow-lg hover:bg-green-800 transition-all active:scale-95 disabled:opacity-50"
          >
            <Printer size={20} className="mr-2" />
            {tripLoading ? 'Carregando lançamentos...' : isGenerating ? 'Gerando...' : 'Imprimir Relatório deste Frete'}
          </button>
        </div>
      </>
    );
  };

  // Filtros do Histórico: mês/ano derivam de selectedDate (yyyy-MM) e são
  // atalho para o período início/fim, que é a fonte única da consulta.
  const anoAtual = new Date().getFullYear();
  const anoSel = selectedDate.split('-')[0];
  const mesSel = selectedDate.split('-')[1];
  // Intervalo dinâmico: 3 anos atrás até 2 à frente, sempre incluindo o ano selecionado.
  const anosDisponiveis = Array.from(new Set([
    ...Array.from({ length: 6 }, (_, i) => String(anoAtual - 3 + i)),
    anoSel,
  ])).sort();
  const meses = Array.from({ length: 12 }, (_, i) => ({
    valor: String(i + 1).padStart(2, '0'),
    nome: format(new Date(2000, i, 1), 'MMMM', { locale: ptBR }),
  }));
  // Filtro só visual da lista do combobox; nunca altera dados carregados nem permissões.
  const contaLabel = (conta: any) =>
    `${conta?.nome || 'Conta não identificada'}${conta?.tipo === 'autonomo' ? ' (Autônomo)' : ''}`;
  const empresasFiltradas = empresas.filter(empresa =>
    (tipoConta === 'todos' || empresa.tipo === tipoConta) &&
    (!empresaBusca.trim() || (empresa.nome || '').toLowerCase().includes(empresaBusca.trim().toLowerCase()))
  );
  const empresaSelecionada = empresas.find(empresa => empresa.id === selectedEmpresaId);
  const nomeEmpresaSelecionada = selectedEmpresaId === 'todas'
    ? 'Todas as contas'
    : contaLabel(empresaSelecionada);
  // Opções do combobox compartilhado, respeitando o filtro de tipo de conta.
  const opcoesMotorista = motoristas
    .filter(m => tipoConta === 'todos' || m.empresaTipo === tipoConta)
    .map(m => ({
      valor: m.uid,
      label: isSuperAdmin && m.empresaNome
        ? `${m.nomeCompleto} — ${contaLabel({ nome: m.empresaNome, tipo: m.empresaTipo })}`
        : m.nomeCompleto,
    }));
  const motoristaSelecionado = motoristas.find(m => m.uid === selectedMot);

  // PR7B.1: separa motoristas vinculados de autônomos na TELA (cards + tabela do modo "Todos").
  // Vinculado mantém Comissão/Saldo Líq.; autônomo usa Faturamento/Gastos/Resultado.
  // NÃO mexe em `stats`/`totals` consumidos pelo generatePDF — o PDF Resumo fica para o PR7B.2.
  const statsVinculados = stats.filter((s: any) => s.empresaTipo !== 'autonomo');
  const statsAutonomos = stats.filter((s: any) => s.empresaTipo === 'autonomo');
  const somaGrupo = (arr: any[]) => arr.reduce((acc, s) => ({
    viagens: acc.viagens + s.viagens,
    totalFrete: acc.totalFrete + s.totalFrete,
    comissao: acc.comissao + s.comissao,
    totalGastos: acc.totalGastos + s.totalGastos,
    saldoLiq: acc.saldoLiq + s.saldoLiq,
    totalKm: acc.totalKm + s.totalKm,
    totalLitros: acc.totalLitros + s.totalLitros,
  }), { viagens: 0, totalFrete: 0, comissao: 0, totalGastos: 0, saldoLiq: 0, totalKm: 0, totalLitros: 0 });
  const totaisVinculados = somaGrupo(statsVinculados);
  const totaisAutonomos = somaGrupo(statsAutonomos);
  // Tipo do motorista selecionado (quando não é "Todos") — define o layout dos cards do topo.
  const selIsAutonomo = selectedMot !== 'todos'
    && motoristas.find(m => m.uid === selectedMot)?.empresaTipo === 'autonomo';

  // PR7B.1: cards do resumo. Vinculado = Fretes/Total Frete/Comissões/Despesas/Saldo Líq.;
  // Autônomo = Fretes/Faturamento/Gastos/Resultado (sem Comissão/Saldo). `t` é um objeto de totais.
  const renderCardsResumo = (t: any, isAut: boolean, titulo?: string) => (
    <div key={titulo || 'cards'}>
      {titulo && <p className="text-sm font-bold text-gray-600 mb-2 uppercase tracking-wide">{titulo}</p>}
      <div className={`grid grid-cols-2 ${isAut ? 'md:grid-cols-4' : 'md:grid-cols-5'} gap-4`}>
        <div className="p-4 bg-gray-50 rounded-2xl border border-gray-100">
          <p className="text-[10px] font-bold text-gray-400 uppercase mb-1">Fretes</p>
          <p className="text-2xl font-black text-gray-800">{t?.viagens ?? 0}</p>
        </div>
        {isAut ? (
          <>
            <div className="p-4 bg-blue-50 rounded-2xl border border-blue-100">
              <p className="text-[10px] font-bold text-blue-600 uppercase mb-1">Faturamento</p>
              <p className="text-2xl font-black text-blue-700">{formatCurrency(t?.totalFrete ?? 0)}</p>
            </div>
            <div className="p-4 bg-red-50 rounded-2xl border border-red-100">
              <p className="text-[10px] font-bold text-red-600 uppercase mb-1">Gastos</p>
              <p className="text-2xl font-black text-red-700">{formatCurrency(t?.totalGastos ?? 0)}</p>
            </div>
            <div className="p-4 bg-indigo-50 rounded-2xl border border-indigo-100">
              <p className="text-[10px] font-bold text-indigo-600 uppercase mb-1">Resultado</p>
              <p className={`text-2xl font-black ${((t?.totalFrete ?? 0) - (t?.totalGastos ?? 0)) >= 0 ? 'text-green-700' : 'text-red-700'}`}>
                {formatCurrency((t?.totalFrete ?? 0) - (t?.totalGastos ?? 0))}
              </p>
            </div>
          </>
        ) : (
          <>
            <div className="p-4 bg-blue-50 rounded-2xl border border-blue-100">
              <p className="text-[10px] font-bold text-blue-600 uppercase mb-1">Total Frete</p>
              <p className="text-2xl font-black text-blue-700">{formatCurrency(t?.totalFrete ?? 0)}</p>
            </div>
            <div className="p-4 bg-green-50 rounded-2xl border border-green-100">
              <p className="text-[10px] font-bold text-green-600 uppercase mb-1">Comissões</p>
              <p className="text-2xl font-black text-green-700">{formatCurrency(t?.comissao ?? 0)}</p>
            </div>
            <div className="p-4 bg-red-50 rounded-2xl border border-red-100">
              <p className="text-[10px] font-bold text-red-600 uppercase mb-1">Despesas</p>
              <p className="text-2xl font-black text-red-700">{formatCurrency(t?.totalGastos ?? 0)}</p>
            </div>
            <div className="p-4 bg-indigo-50 rounded-2xl border border-indigo-100">
              <p className="text-[10px] font-bold text-indigo-600 uppercase mb-1">Saldo Líq.</p>
              <p className={`text-2xl font-black ${(t?.saldoLiq ?? 0) >= 0 ? 'text-green-700' : 'text-red-700'}`}>
                {formatCurrency(t?.saldoLiq ?? 0)}
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  );

  // PR7B.1: tabela geral por grupo (modo "Todos"). Cada grupo tem seu próprio subtotal; sem total
  // geral único misturando os dois modelos. Clique na linha mantém setSelectedMot(s.uid).
  const renderTabelaGrupo = (titulo: string, arr: any[], tot: any, isAut: boolean) => {
    const mediaSub = tot.totalLitros > 0 ? (tot.totalKm / tot.totalLitros).toFixed(2) : '0.00';
    return (
      <div key={titulo}>
        <div className="bg-gray-50 px-4 py-3 border-b border-gray-100">
          <h3 className="font-bold text-gray-700 flex items-center uppercase tracking-wide">
            <User size={16} className="mr-2 text-blue-600" /> {titulo}
          </h3>
        </div>
        <table className="w-full text-left">
          <thead className="bg-gray-50 text-[10px] font-bold uppercase text-gray-400 border-b">
            <tr>
              <th className="p-4">Motorista</th>
              {isSuperAdmin && <th className="p-4">Conta</th>}
              <th className="p-4 text-right">Fretes</th>
              {isAut ? (
                <>
                  <th className="p-4 text-right">Faturamento</th>
                  <th className="p-4 text-right">Gastos</th>
                  <th className="p-4 text-right">Resultado</th>
                </>
              ) : (
                <>
                  <th className="p-4 text-right">Total Frete</th>
                  <th className="p-4 text-right">Comissão</th>
                  <th className="p-4 text-right">Despesas</th>
                  <th className="p-4 text-right">Saldo Líq.</th>
                </>
              )}
              <th className="p-4 text-right">KM Total</th>
              <th className="p-4 text-right">Média</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {arr.map((s: any) => (
              <tr key={s.uid} onClick={() => setSelectedMot(s.uid)} className="hover:bg-blue-50/40 transition-colors cursor-pointer" title="Ver fretes deste motorista">
                <td className="p-4">
                  <div className="flex items-center">
                    <User size={16} className="mr-2 text-blue-500" />
                    <span className="font-semibold text-gray-800">{s.nome}</span>
                  </div>
                </td>
                {isSuperAdmin && (
                  <td className="p-4 text-sm text-gray-600">
                    {contaLabel({ nome: s.empresaNome, tipo: s.empresaTipo })}
                  </td>
                )}
                <td className="p-4 text-right font-bold text-gray-700">{s.viagens}</td>
                {isAut ? (
                  <>
                    <td className="p-4 text-right font-bold text-gray-700">{formatCurrency(s.totalFrete)}</td>
                    <td className="p-4 text-right font-bold text-red-600">{formatCurrency(s.totalGastos)}</td>
                    <td className={`p-4 text-right font-bold ${(s.totalFrete - s.totalGastos) >= 0 ? 'text-green-700' : 'text-red-700'}`}>
                      {formatCurrency(s.totalFrete - s.totalGastos)}
                    </td>
                  </>
                ) : (
                  <>
                    <td className="p-4 text-right font-bold text-gray-700">{formatCurrency(s.totalFrete)}</td>
                    <td className="p-4 text-right font-bold text-green-600">{formatCurrency(s.comissao)}</td>
                    <td className="p-4 text-right font-bold text-red-600">{formatCurrency(s.totalGastos)}</td>
                    <td className={`p-4 text-right font-bold ${s.saldoLiq >= 0 ? 'text-green-700' : 'text-red-700'}`}>
                      {formatCurrency(s.saldoLiq)}
                    </td>
                  </>
                )}
                <td className="p-4 text-right text-gray-600">{s.totalKm ? s.totalKm.toLocaleString() : 0} km</td>
                <td className="p-4 text-right text-gray-600">{s.media ?? '-'} km/l</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-gray-50 border-t-2 border-gray-200">
            <tr>
              <td className="p-4 font-black text-gray-800">SUBTOTAL</td>
              {isSuperAdmin && <td className="p-4" aria-hidden="true" />}
              <td className="p-4 text-right font-black text-gray-800">{tot.viagens}</td>
              {isAut ? (
                <>
                  <td className="p-4 text-right font-black text-gray-800">{formatCurrency(tot.totalFrete)}</td>
                  <td className="p-4 text-right font-black text-red-700">{formatCurrency(tot.totalGastos)}</td>
                  <td className={`p-4 text-right font-black ${(tot.totalFrete - tot.totalGastos) >= 0 ? 'text-green-700' : 'text-red-700'}`}>
                    {formatCurrency(tot.totalFrete - tot.totalGastos)}
                  </td>
                </>
              ) : (
                <>
                  <td className="p-4 text-right font-black text-gray-800">{formatCurrency(tot.totalFrete)}</td>
                  <td className="p-4 text-right font-black text-green-700">{formatCurrency(tot.comissao)}</td>
                  <td className="p-4 text-right font-black text-red-700">{formatCurrency(tot.totalGastos)}</td>
                  <td className={`p-4 text-right font-black ${tot.saldoLiq >= 0 ? 'text-green-700' : 'text-red-700'}`}>
                    {formatCurrency(tot.saldoLiq)}
                  </td>
                </>
              )}
              <td className="p-4 text-right font-black text-gray-800">{(tot.totalKm ?? 0).toLocaleString()} km</td>
              <td className="p-4 text-right font-black text-gray-800">{mediaSub} km/l</td>
            </tr>
          </tfoot>
        </table>
      </div>
    );
  };

  return (
    <CatchError>
    <div className="space-y-6 pb-20 px-6">
      {selectedTripId ? renderDetalheViagem() : (<>
      <div className="flex flex-wrap justify-between items-center gap-4">
        <div>
          {selectedMot !== 'todos' && (
            <button
              onClick={() => { setSelectedMot('todos'); setSelectedTripId(null); }}
              className="flex items-center text-blue-600 hover:text-blue-800 font-bold transition-colors text-sm mb-1"
            >
              <ChevronLeft size={18} className="mr-1" /> Voltar para Motoristas
            </button>
          )}
          <h2 className="text-2xl font-bold text-gray-800">Histórico de Fretes</h2>
          <p className="text-gray-500 text-sm">Auditoria de fretes, lançamentos, comprovantes e resultado financeiro por frete.</p>
        </div>
        {stats.length > 0 && (
          <div className="flex items-center gap-2">
            <button
              onClick={generatePDF}
              disabled={isGenerating || !!erroPeriodoHistorico}
              className="flex items-center px-4 py-2 bg-green-700 text-white rounded-lg hover:bg-green-800 transition-all shadow-md active:scale-95 font-bold text-sm disabled:opacity-50"
            >
              <Download size={18} className="mr-2" />
              {isGenerating ? 'Gerando...' : 'PDF Resumo'}
            </button>
            <button
              type="button"
              onClick={gerarPDFAuditoriaMensalMotorista}
              disabled={isGenerating || selectedMot === 'todos' || !!erroPeriodoHistorico}
              title={selectedMot === 'todos' ? 'Selecione um motorista para gerar auditoria' : undefined}
              className="flex items-center px-4 py-2 bg-white border border-blue-200 text-blue-600 rounded-lg font-bold text-sm hover:bg-blue-50 transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <FileText size={18} className="mr-2" />
              {isGenerating ? 'Gerando auditoria...' : 'PDF Auditoria'}
            </button>
          </div>
        )}
      </div>

      <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 flex flex-wrap items-center gap-4">
        <div className="flex items-center space-x-2">
          <Calendar size={18} className="text-gray-400" />
          <select
            value={mesSel}
            aria-label="Mês de referência"
            onChange={e => aplicarMesHistorico(`${anoSel}-${e.target.value}`)}
            className="border rounded-lg p-2 outline-none focus:border-blue-500 bg-white capitalize"
          >
            {meses.map(m => (
              <option key={m.valor} value={m.valor} className="capitalize">{m.nome}</option>
            ))}
          </select>
          <select
            value={anoSel}
            aria-label="Ano de referência"
            onChange={e => aplicarMesHistorico(`${e.target.value}-${mesSel}`)}
            className="border rounded-lg p-2 outline-none focus:border-blue-500 bg-white"
          >
            {anosDisponiveis.map(a => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs font-semibold text-gray-600">
            Início
            <input
              type="date"
              value={dataInicio}
              max={dataFim || undefined}
              onChange={e => setDataInicio(e.target.value)}
              aria-label="Data inicial do período"
              className="border rounded-lg p-2 outline-none focus:border-blue-500 bg-white text-sm font-normal"
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs font-semibold text-gray-600">
            Fim
            <input
              type="date"
              value={dataFim}
              min={dataInicio || undefined}
              onChange={e => setDataFim(e.target.value)}
              aria-label="Data final do período"
              className="border rounded-lg p-2 outline-none focus:border-blue-500 bg-white text-sm font-normal"
            />
          </label>
        </div>
        {isSuperAdmin && (
          <>
            <div className="flex items-center space-x-2">
              <Building2 size={18} className="text-gray-400" />
              <div className="relative w-64">
                <input
                  type="text"
                  value={empresaTravadaId ? nomeEmpresaSelecionada : (empresaAberta ? empresaBusca : nomeEmpresaSelecionada)}
                  onChange={e => setEmpresaBusca(e.target.value)}
                  onFocus={() => { if (!empresaTravadaId) { setEmpresaAberta(true); setEmpresaBusca(''); } }}
                  onBlur={() => setEmpresaAberta(false)}
                  placeholder="Todas as contas"
                  aria-label={empresaTravadaId ? 'Conta fixada pela subpágina da empresa' : 'Filtrar por conta'}
                  readOnly={!!empresaTravadaId}
                  disabled={!!empresaTravadaId}
                  className="border rounded-lg p-2 outline-none focus:border-blue-500 w-full bg-white disabled:bg-gray-50 disabled:text-gray-700"
                />
                {empresaAberta && (
                  <ul className="absolute z-30 mt-1 w-full max-h-60 overflow-auto bg-white border border-gray-200 rounded-lg shadow-lg">
                    <li
                      onMouseDown={() => {
                        setSelectedEmpresaId('todas');
                        setSelectedMot('todos');
                        setEmpresaAberta(false);
                        setEmpresaBusca('');
                      }}
                      className="px-3 py-2 cursor-pointer hover:bg-blue-50 text-sm font-medium"
                    >
                      Todas as contas
                    </li>
                    {empresasFiltradas.map(empresa => (
                      <li
                        key={empresa.id}
                        onMouseDown={() => {
                          setSelectedEmpresaId(empresa.id);
                          setSelectedMot('todos');
                          setEmpresaAberta(false);
                          setEmpresaBusca('');
                        }}
                        className="px-3 py-2 cursor-pointer hover:bg-blue-50 text-sm"
                      >
                        {contaLabel(empresa)}
                      </li>
                    ))}
                    {empresasFiltradas.length === 0 && (
                      <li className="px-3 py-2 text-sm text-gray-400">Nenhuma conta encontrada</li>
                    )}
                  </ul>
                )}
              </div>
            </div>
            <select
              disabled={!!empresaTravadaId}
              value={tipoConta}
              onChange={e => {
                const novoTipo = e.target.value;
                setTipoConta(novoTipo);
                setSelectedMot('todos');
                if (empresaSelecionada && novoTipo !== 'todos' && empresaSelecionada.tipo !== novoTipo) {
                  setSelectedEmpresaId('todas');
                }
              }}
              aria-label="Filtrar por tipo de conta"
              className="border rounded-lg p-2 outline-none focus:border-blue-500 bg-white"
            >
              <option value="todos">Todos</option>
              <option value="empresa">Empresas</option>
              <option value="autonomo">Autônomos</option>
            </select>
          </>
        )}
        {empresaTravadaId && (
          <span className="inline-flex items-center gap-2 rounded-full bg-green-50 border border-green-200 px-3 py-1.5 text-xs font-semibold text-green-800">
            Conta fixada pela subpágina
            <Link to={`/painel-administrativo/empresas/${empresaTravadaId}`} className="underline underline-offset-2">Voltar à empresa</Link>
          </span>
        )}
        <div className="flex items-center space-x-2">
          <Users size={18} className="text-gray-400" />
          <div className="w-72 max-w-full">
            <ComboboxParametro
              valor={selectedMot}
              valorTodos="todos"
              opcoes={opcoesMotorista}
              chaveRecentes="matopibalog_relatorios_recent_mot"
              onChange={setSelectedMot}
              rotuloTodos="Todos os Motoristas"
              placeholder="Buscar motorista..."
              ariaLabel="Motorista"
            />
          </div>
        </div>
      </div>

      {erroPeriodoHistorico && (
        <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs font-semibold text-amber-800">
          {erroPeriodoHistorico}
        </p>
      )}

      {loading ? (
        <div className="py-20 text-center text-gray-500">Carregando dados...</div>
      ) : stats.length === 0 && fretesDetalhados.length === 0 ? (
        <div className="bg-white p-12 rounded-2xl shadow-sm border border-gray-100 text-center text-gray-400">
          <Truck size={48} className="mx-auto mb-3 text-gray-300" />
          <p className="text-lg font-medium">Nenhum dado encontrado para {rotuloPeriodoHistorico()}.</p>
          <p className="text-sm mt-2">Para consultar outro período, ajuste mês/ano ou as datas de início e fim nos filtros acima.</p>
        </div>
      ) : (
        <>
          {selectedMot !== 'todos' ? (
            // Motorista único: cards conforme o tipo (vinculado x autônomo).
            renderCardsResumo(totals, selIsAutonomo)
          ) : (
            // "Todos": um strip de cards por grupo existente (sem total geral misturado).
            <div className="space-y-4">
              {statsVinculados.length > 0 && renderCardsResumo(totaisVinculados, false, statsAutonomos.length > 0 ? 'Motoristas Vinculados' : undefined)}
              {statsAutonomos.length > 0 && renderCardsResumo(totaisAutonomos, true, statsVinculados.length > 0 ? 'Motoristas Autônomos' : undefined)}
            </div>
          )}

          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
            {selectedMot !== 'todos' && fretesDetalhados.length > 0 ? (
              <div>
                <div className="bg-gray-50 p-4 border-b border-gray-100">
                  <h3 className="font-bold text-gray-700 flex items-center">
                    <Truck size={18} className="mr-2 text-blue-600" />
                    Fretes de {motoristas.find(m => m.uid === selectedMot)?.nomeCompleto || 'Motorista'}
                  </h3>
                  {isSuperAdmin && motoristaSelecionado && (
                    <p className="mt-1 ml-6 text-xs text-gray-500">
                      Conta: {contaLabel({ nome: motoristaSelecionado.empresaNome, tipo: motoristaSelecionado.empresaTipo })}
                    </p>
                  )}
                </div>
                <div className="divide-y divide-gray-100">
                  {fretesDetalhados.map(f => {
                    const dist = f.km_final && f.km_inicial ? f.km_final - f.km_inicial : 0;

                    return (
                      <div
                        key={f.id}
                        onClick={() => setSelectedTripId(f.id)}
                        className="cursor-pointer transition-colors hover:bg-blue-50/50"
                      >
                        <div className="flex items-center justify-between p-4">
                          <div className="flex items-center space-x-4 flex-1 min-w-0">
                            <div className="text-gray-400 flex-shrink-0">
                              <ChevronRight size={20} />
                            </div>
                            <div className="flex-shrink-0 w-10 text-center">
                              <span className="text-xs font-bold text-gray-500">{safeFmt(f.data, 'dd')}</span>
                              <p className="text-[9px] text-gray-400 uppercase">{safeFmt(f.data, 'MMM')}</p>
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="font-medium text-gray-800 truncate">{f.origem} → {f.destino}</p>
                              <p className="text-xs text-gray-400">
                                {f.placa} {dist > 0 ? ` • ${(dist || 0).toLocaleString()} km` : ''}
                              </p>
                              {isSuperAdmin && (
                                <p className="text-[11px] text-blue-600 mt-0.5">
                                  {contaLabel({ nome: f.empresaNome, tipo: f.empresaTipo })}
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center space-x-4 flex-shrink-0">
                            <span className="font-bold text-gray-800">{formatCurrency(f.valorFrete)}</span>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                              f.status === 'finalizado' ? 'bg-green-100 text-green-700' :
                              f.status === 'ativo' ? 'bg-blue-100 text-blue-700' :
                              f.status === 'cancelado' ? 'bg-red-100 text-red-700' :
                              'bg-yellow-100 text-yellow-700'
                            }`}>{f.status}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {(() => {
                  const unlinkedDesp = despesasDet.filter(d => !d.frete_id);
                  const unlinkedAbs = abastecimentosDet.filter(a => !a.frete_id);
                  const unlinkedVales = valesDet.filter(v => !v.frete_id);
                  if (unlinkedDesp.length === 0 && unlinkedAbs.length === 0 && unlinkedVales.length === 0) return null;
                  return (
                    <div className="border-t border-gray-100">
                      <div className="bg-gray-50 p-4 border-b border-gray-100">
                        <h3 className="font-bold text-gray-700 flex items-center">
                          <FileText size={18} className="mr-2 text-blue-600" />
                          Lançamentos Gerais (sem frete vinculado)
                        </h3>
                      </div>
                      <div className="p-4 space-y-2">
                        {unlinkedAbs.map((a, i) => (
                          <div key={`ul-abs-${i}`} className="flex justify-between items-center text-sm bg-blue-50/50 rounded-lg px-3 py-2 border border-blue-100">
                            <span className="text-gray-700"><Fuel size={14} className="inline mr-1 text-blue-500" />{a.posto} <span className="text-gray-400">({a.litros}L)</span>{a.fotoUrl && <> • <a href={a.fotoUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">Ver comprovante</a></>}</span>
                            <span className="font-bold text-gray-700">{formatCurrency(a.valorTotal)}</span>
                          </div>
                        ))}
                        {unlinkedDesp.map((d, i) => (
                          <div key={`ul-desp-${i}`} className="flex justify-between items-center text-sm bg-orange-50/50 rounded-lg px-3 py-2 border border-orange-100">
                            <span className="text-gray-700"><FileText size={14} className="inline mr-1 text-orange-500" />{d.descricao}{d.fotoUrl && <> • <a href={d.fotoUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">Ver comprovante</a></>}</span>
                            <span className="font-bold text-gray-700">{formatCurrency(d.valor)}</span>
                          </div>
                        ))}
                        {unlinkedVales.map((v, i) => (
                          <div key={`ul-vale-${i}`} className="flex justify-between items-center text-sm bg-red-50/50 rounded-lg px-3 py-2 border border-red-100">
                            <span className="text-gray-700"><DollarSign size={14} className="inline mr-1 text-red-500" />{v.descricao || v.posto || 'Vale/Adiantamento'}</span>
                            <span className="font-bold text-red-600">{formatCurrency(v.valor)}</span>
                          </div>
                        ))}
                        {(() => {
                          const total = [...unlinkedDesp, ...unlinkedAbs, ...unlinkedVales].reduce((s, i) => s + (i.valor || i.valorTotal || 0), 0);
                          return (
                            <div className="flex justify-between items-center text-sm font-bold text-gray-800 border-t border-gray-200 pt-2 mt-2">
                              <span>Total Geral</span>
                              <span className="text-red-600">{formatCurrency(total)}</span>
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  );
                })()}
              </div>
            ) : (
              // PR7B.1: "Todos" separado em grupos (Vinculados / Autônomos), cada um com subtotal próprio.
              <div className="space-y-6">
                {statsVinculados.length > 0 && renderTabelaGrupo('Motoristas Vinculados', statsVinculados, totaisVinculados, false)}
                {statsAutonomos.length > 0 && renderTabelaGrupo('Motoristas Autônomos', statsAutonomos, totaisAutonomos, true)}
              </div>
            )}
          </div>
        </>
      )}
      </>)}
    </div>
    </CatchError>
  );
};
