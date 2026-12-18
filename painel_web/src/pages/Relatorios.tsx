import React, { useState, useEffect } from 'react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { format, startOfMonth, endOfMonth } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { formatCurrency } from '../utils';
import { Calendar, FileText, User, Download, Truck, ChevronDown, ChevronRight, RotateCcw, AlertTriangle } from 'lucide-react';
import api from '../api';
import { freteContaComoReceitaRealizada, calcularComissaoCanonica, totalGastosCanonico } from '../utils/fretesFinanceiro';
import { desenharBrandingRelatorio } from '../utils/relatorioBranding';
import { resolverPeriodoRelatorio } from '../utils/periodoRelatorio';
import { useAuth } from '../contexts/AuthContext';
import { CardParametros, CampoParametro, ComboboxParametro, OpcoesParametro, BotaoPrimarioParametro, BotaoSecundarioParametro, classeCampoParametro } from '../components/CardParametros';
import { Link, useLocation } from 'react-router-dom';
import { empresaDoDeepLink } from '../utils/empresaDeepLink';

// Cor do cabeçalho das tabelas do PDF: verde da direção B (acento #17663a),
// o mesmo da tela — antes era o azul genérico [59, 130, 246].
const COR_CABECALHO_PDF: [number, number, number] = [23, 102, 58];

const estaVinculadoAFreteCancelado = (item: any, fretesCanceladosIds: Set<any>) =>
  item.frete_id !== null && item.frete_id !== undefined && fretesCanceladosIds.has(item.frete_id);

// PR3B.2: renderiza a tabela-resumo + bloco de resumo de UM grupo (vinculados OU autônomos).
// Compartilhado entre generatePDF e generatePDFSelected para evitar divergência.
// - tipo 'vinculado'  → colunas Fretes/Total Frete/Comissão/Despesas/Saldo Líq./Média.
// - tipo 'autonomo'   → colunas Fretes/Faturamento/Gastos/Resultado/Média (sem comissão/saldo).
// - titulo = null reproduz o layout validado no PR3B.1 / atual (grupo único, sem cabeçalho de seção).
// - titulo != null adiciona o cabeçalho de seção (modo misto). Retorna o Y ao final do bloco de resumo.
const renderResumoGrupo = (
  doc: jsPDF,
  stats: any[],
  tipo: 'vinculado' | 'autonomo',
  startY: number,
  titulo: string | null,
  resumoLabel: string
): number => {
  const isAuto = tipo === 'autonomo';
  let y = startY;

  if (titulo) {
    doc.setFontSize(13).setFont('helvetica', 'bold').setTextColor(31, 41, 55);
    doc.text(titulo, 14, y);
    doc.setTextColor(0, 0, 0);
    y += 6;
  }

  const tableBody = stats.map(s => isAuto
    ? [s.nome, s.viagens.toString(), formatCurrency(s.totalFrete), formatCurrency(s.totalGastos), formatCurrency(s.totalFrete - s.totalGastos), `${s.media} KM/L`]
    : [s.nome, s.viagens.toString(), formatCurrency(s.totalFrete), formatCurrency(s.comissao), formatCurrency(s.totalGastos), formatCurrency(s.saldoLiq), `${s.media} KM/L`]
  );

  const totals = stats.reduce((acc, s) => ({
    viagens: acc.viagens + s.viagens,
    totalFrete: acc.totalFrete + s.totalFrete,
    comissao: acc.comissao + s.comissao,
    totalGastos: acc.totalGastos + s.totalGastos,
    saldoLiq: acc.saldoLiq + s.saldoLiq,
    totalKm: acc.totalKm + s.totalKm,
    totalLitros: acc.totalLitros + s.totalLitros
  }), { viagens: 0, totalFrete: 0, comissao: 0, totalGastos: 0, saldoLiq: 0, totalKm: 0, totalLitros: 0 });

  const mediaGlobal = `${totals.totalLitros > 0 ? (totals.totalKm / totals.totalLitros).toFixed(2) : '0.00'} KM/L`;

  autoTable(doc, {
    startY: y,
    head: isAuto
      ? [['Motorista', 'Fretes', 'Faturamento', 'Gastos', 'Resultado', 'Média']]
      : [['Motorista', 'Fretes', 'Total Frete', 'Comissão', 'Despesas', 'Saldo Líq.', 'Média']],
    body: tableBody,
    theme: 'striped',
    headStyles: { fillColor: COR_CABECALHO_PDF },
    foot: [isAuto
      ? ['TOTAIS', totals.viagens.toString(), formatCurrency(totals.totalFrete), formatCurrency(totals.totalGastos), formatCurrency(totals.totalFrete - totals.totalGastos), mediaGlobal]
      : ['TOTAIS', totals.viagens.toString(), formatCurrency(totals.totalFrete), formatCurrency(totals.comissao), formatCurrency(totals.totalGastos), formatCurrency(totals.saldoLiq), mediaGlobal]
    ],
    footStyles: { fillColor: [241, 245, 249], textColor: [31, 41, 55], fontStyle: 'bold' }
  });

  const finalY = (doc as any).lastAutoTable.finalY + 15;
  const rightEdge = 195;
  const labelX = 130;

  doc.setFontSize(12).setFont('helvetica', 'bold').setTextColor(0, 0, 0);
  doc.text(resumoLabel, rightEdge, finalY, { align: 'right' });

  doc.setFontSize(10).setFont('helvetica', 'normal');
  if (isAuto) {
    const resultado = totals.totalFrete - totals.totalGastos;
    doc.text('Receita realizada:', labelX, finalY + 10);
    doc.text(`${formatCurrency(totals.totalFrete)}`, rightEdge, finalY + 10, { align: 'right' });

    doc.text('Total Gastos:', labelX, finalY + 18);
    doc.text(`${formatCurrency(totals.totalGastos)}`, rightEdge, finalY + 18, { align: 'right' });

    doc.setDrawColor(200).line(labelX, finalY + 22, rightEdge, finalY + 22);

    doc.setFontSize(11).setFont('helvetica', 'bold');
    if (resultado >= 0) { doc.setTextColor(21, 128, 61); } else { doc.setTextColor(185, 28, 28); }
    doc.text('RESULTADO:', labelX, finalY + 30);
    doc.text(`${formatCurrency(resultado)}`, rightEdge, finalY + 30, { align: 'right' });
    doc.setTextColor(0, 0, 0);
    return finalY + 30;
  }

  doc.text('Total Bruto (Fretes):', labelX, finalY + 10);
  doc.text(`${formatCurrency(totals.totalFrete)}`, rightEdge, finalY + 10, { align: 'right' });

  doc.text('Total Comissões:', labelX, finalY + 18);
  doc.text(`${formatCurrency(totals.comissao)}`, rightEdge, finalY + 18, { align: 'right' });

  doc.text('Total Despesas/Vales:', labelX, finalY + 26);
  doc.text(`${formatCurrency(totals.totalGastos)}`, rightEdge, finalY + 26, { align: 'right' });

  doc.setDrawColor(200).line(labelX, finalY + 30, rightEdge, finalY + 30);

  doc.setFontSize(11).setFont('helvetica', 'bold');
  if (totals.saldoLiq >= 0) { doc.setTextColor(21, 128, 61); } else { doc.setTextColor(185, 28, 28); }
  doc.text('SALDO LÍQUIDO FINAL:', labelX, finalY + 38);
  doc.text(`${formatCurrency(totals.saldoLiq)}`, rightEdge, finalY + 38, { align: 'right' });
  doc.setTextColor(0, 0, 0);
  return finalY + 38;
};

export const Relatorios: React.FC = () => {
  const { user } = useAuth();
  const isSuperAdmin = user?.is_super_admin === true;
  const location = useLocation();
  // Escopo por empresa (2026-12-14): super-admin escolhe a empresa (ou
  // Todas as empresas) e o motorista é filtrado por ela; vindo da
  // subpágina (?empresa=) nasce travado. Cliente nunca vê seletor nem
  // outra empresa: a empresa é sempre a do token e ?empresa= é ignorado.
  const empresaTravadaId = empresaDoDeepLink(location.search, isSuperAdmin);
  const [empresas, setEmpresas] = useState<any[]>([]);
  const [selectedEmpresaId, setSelectedEmpresaId] = useState<string>(() => empresaTravadaId || 'todas');
  const [erroEmpresas, setErroEmpresas] = useState<string>('');
  const empresaSelecionada = empresas.find((e: any) => e.id === selectedEmpresaId);
  const empresaEscopoLabel = !isSuperAdmin
    ? (user?.empresa_nome || 'Sua empresa')
    : selectedEmpresaId === 'todas'
      ? 'Todas as empresas'
      : (empresaSelecionada?.nome || 'Empresa selecionada');
  // Identidade de quem gera o PDF (empresa × super-admin + "Gerado por").
  const brandingOpts = {
    geradoPor: user?.nome || user?.email || null,
    isSuperAdmin: user?.is_super_admin === true,
    empresaNome: user?.empresa_nome || null,
  };
  const [motoristas, setMotoristas] = useState<any[]>([]);
  const [selectedMot, setSelectedMot] = useState<string>('todos');
  const [reportType, setReportType] = useState<'individual' | 'mensal' | 'anual' | 'personalizado'>('mensal');
  const [selectedDate, setSelectedDate] = useState<string>(format(new Date(), 'yyyy-MM'));
  const [startDate, setStartDate] = useState<string>(format(startOfMonth(new Date()), 'yyyy-MM-dd'));
  const [endDate, setEndDate] = useState<string>(format(endOfMonth(new Date()), 'yyyy-MM-dd'));
  
  const [fretes, setFretes] = useState<any[]>([]);
  const [despesas, setDespesas] = useState<any[]>([]);
  const [abastecimentos, setAbastecimentos] = useState<any[]>([]);
  const [vales, setVales] = useState<any[]>([]);
  // PR G/H (G4): ids de fretes cancelados SEM filtro de período (mesmo
  // escopo motorista/empresa). Lançamento do período vinculado a frete
  // cancelado de outro período também fica fora — igual ao dashboard
  // backend. Antes o conjunto nascia só dos fretes do período e vazava.
  const [fretesCanceladosIdsGlobais, setFretesCanceladosIdsGlobais] = useState<string[]>([]);
  const idsCanceladosComGlobais = (lista: any[]) => new Set<string>([
    ...fretesCanceladosIdsGlobais,
    ...(lista || []).filter(f => f.status === 'cancelado').map(f => f.id),
  ]);
  
  const [isGenerating, setIsGenerating] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [erro, setErro] = useState<string>('');
  const [erroMotoristas, setErroMotoristas] = useState<string>('');
  const [selectedTripIds, setSelectedTripIds] = useState<string[]>([]);
  const [expandedTripId, setExpandedTripId] = useState<string | null>(null);

  // PR6: navegação em escala — combobox de busca, expandir/ocultar grupos e paginação por motorista.
  const [vincAberto, setVincAberto] = useState(true);
  const [autoAberto, setAutoAberto] = useState(true);
  const [pageVinc, setPageVinc] = useState(1);
  const [pageAuto, setPageAuto] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  useEffect(() => {
    if (!isSuperAdmin) { setEmpresas([]); return; }
    api.get('/painel-admin/empresas' + (empresaTravadaId ? '?includeArchived=true' : ''))
      .then((r) => {
        setErroEmpresas('');
        setEmpresas((r.data || []).slice().sort((a: any, b: any) => (a.nome || '').localeCompare(b.nome || '')));
      })
      .catch(() => setErroEmpresas('Não foi possível carregar a lista de empresas. Recarregue a página.'));
  }, [isSuperAdmin, empresaTravadaId]);

  useEffect(() => {
    const fetchMotoristas = async () => {
      try {
        setErroMotoristas('');
        // Motorista filtrado pela empresa escolhida (super-admin); cliente
        // sem parâmetro — o backend força a empresa do token.
        const params = isSuperAdmin && selectedEmpresaId !== 'todas'
          ? { empresa_id: selectedEmpresaId }
          : undefined;
        const response = await api.get('/admin/motoristas', { params });
        setMotoristas((response.data || []).map((m: any) => {
          const empresa = Array.isArray(m.empresas) ? m.empresas[0] : m.empresas;
          return {
            uid: m.id,
            nomeCompleto: m.usuarios.nome,
            percentualComissao: m.paga_comissao === false ? 0 : m.percentual_comissao,
            pagaComissao: m.paga_comissao,
            empresaTipo: empresa?.tipo || m.empresa_tipo,
            empresaNome: empresa?.nome || m.empresa_nome || null,
          };
        }));
      } catch (err: any) {
        // Nunca silencioso: sem motoristas o relatório sai vazio/errado.
        // (Financeiro sem drivers.view caía aqui com 403 e combobox vazio.)
        console.error('Erro ao buscar motoristas:', err);
        setErroMotoristas(
          err?.response?.status === 403
            ? 'Seu perfil não tem permissão para listar motoristas (drivers.view). Peça a um administrador para liberar, ou gere o relatório após a atualização de permissões.'
            : 'Não foi possível carregar a lista de motoristas. Verifique sua conexão e recarregue a página.',
        );
      }
    };
    fetchMotoristas();
  }, [isSuperAdmin, selectedEmpresaId]);

  // Período é fonte única (tela + PDF): resolverPeriodoRelatorio valida e
  // rotula; inválido mostra mensagem e não busca nem gera PDF.
  const periodo = resolverPeriodoRelatorio({ tipo: reportType, selectedDate, startDate, endDate });
  const erroPeriodo = periodo.ok ? '' : periodo.erro;

  const loadReportData = async () => {
    if (!periodo.ok) return;
    const sIso = periodo.inicio.toISOString();
    const eIso = periodo.fim.toISOString();

    setLoadingData(true);
    setErro('');
    try {
      let fUrl = '/fretes?data_inicio=' + sIso + '&data_fim=' + eIso;
      let dUrl = '/despesas?data_inicio=' + sIso + '&data_fim=' + eIso;
      let aUrl = '/abastecimentos?data_inicio=' + sIso + '&data_fim=' + eIso;
      let vUrl = '/vales?data_inicio=' + sIso + '&data_fim=' + eIso;

      if (selectedMot !== 'todos') {
        fUrl += '&motorista_id=' + selectedMot;
        dUrl += '&motorista_id=' + selectedMot;
        aUrl += '&motorista_id=' + selectedMot;
        vUrl += '&motorista_id=' + selectedMot;
      }

      // Dados no mesmo escopo do seletor: empresa específica vai como
      // empresa_id (backend só aceita de super-admin); Todas = sem
      // parâmetro (visão global do super-admin); cliente nunca envia.
      if (isSuperAdmin && selectedEmpresaId !== 'todas') {
        const empresaParam = '&empresa_id=' + encodeURIComponent(selectedEmpresaId);
        fUrl += empresaParam;
        dUrl += empresaParam;
        aUrl += empresaParam;
        vUrl += empresaParam;
      }

      // Cancelados de qualquer período, mesmo recorte de motorista/empresa
      // (sem data_inicio/data_fim): é o conjunto que exclui lançamentos
      // vinculados a frete cancelado fora do período (regra canônica).
      let cUrl = '/fretes?status=cancelado';
      if (selectedMot !== 'todos') cUrl += '&motorista_id=' + selectedMot;
      if (isSuperAdmin && selectedEmpresaId !== 'todas') {
        cUrl += '&empresa_id=' + encodeURIComponent(selectedEmpresaId);
      }

      const [resF, resD, resA, resV, resC] = await Promise.all([
        api.get(fUrl),
        api.get(dUrl),
        api.get(aUrl),
        api.get(vUrl),
        api.get(cUrl)
      ]);
      setFretesCanceladosIdsGlobais((resC.data || []).map((f: any) => f.id));

      setFretes((resF.data || []).map((f: any) => ({
        id: f.id,
        motoristaUid: f.motorista_id,
        motoristaNome: f.motoristas?.usuarios?.nome || 'N/A',
        placa: f.placa,
        origem: f.origem,
        destino: f.destino,
        valorFrete: parseFloat(f.valor_frete),
        quemRecebeu: f.quem_recebeu,
        km_inicial: parseFloat(f.km_inicial),
        km_final: parseFloat(f.km_final),
        status: f.status,
        data: f.data
      })));

      setDespesas((resD.data || []).filter((d: any) => d.status === 'aprovado' || d.status === 'finalizado').map((d: any) => ({
        id: d.id,
        motoristaUid: d.motorista_id,
        valor: parseFloat(d.valor),
        descricao: d.descricao,
        tipo: d.tipo,
        quemPagou: d.quem_pagou,
        status: d.status,
        data: d.data,
        frete_id: d.frete_id
      })));

      setAbastecimentos((resA.data || []).filter((a: any) => a.status === 'aprovado' || a.status === 'finalizado').map((a: any) => ({
        id: a.id,
        motoristaUid: a.motorista_id,
        valorTotal: parseFloat(a.valor_total),
        litros: parseFloat(a.litros),
        arlaLitros: a.arla_litros ? parseFloat(a.arla_litros) : null,
        arlaValor: a.arla_valor ? parseFloat(a.arla_valor) : null,
        posto: a.posto,
        quemPagou: a.quem_pagou,
        frete_id: a.frete_id,
        status: a.status,
        data: a.data
      })));

      setVales((resV.data || []).filter((v: any) => v.status === 'aprovado' || v.status === 'finalizado').map((v: any) => ({
        id: v.id,
        motoristaUid: v.motorista_id,
        valor: parseFloat(v.valor),
        posto: v.posto,
        litros: v.litros ? parseFloat(v.litros) : null,
        quemPagou: v.quem_pagou,
        status: v.status,
        data: v.data,
        frete_id: v.frete_id
      })));

    } catch (err) {
      console.error('Erro ao carregar dados do relatório', err);
      setErro('Não foi possível carregar os dados do relatório. Verifique sua conexão e tente novamente.');
    } finally {
      setLoadingData(false);
    }
  };

  // Restaura os filtros ao padrão (mês corrente, todos os motoristas) e limpa a seleção.
  const limparFiltros = () => {
    if (isSuperAdmin && !empresaTravadaId) setSelectedEmpresaId('todas');
    setSelectedMot('todos');
    setReportType('mensal');
    setSelectedDate(format(new Date(), 'yyyy-MM'));
    setStartDate(format(startOfMonth(new Date()), 'yyyy-MM-dd'));
    setEndDate(format(endOfMonth(new Date()), 'yyyy-MM-dd'));
    setSelectedTripIds([]);
  };

  useEffect(() => {
    loadReportData();
  }, [reportType, selectedDate, startDate, endDate, selectedMot, isSuperAdmin, selectedEmpresaId]);

  const generatePDF = async () => {
    if (isGenerating || loadingData || erro || erroPeriodo || erroMotoristas) return;
    try {
      setIsGenerating(true);
      
      if (fretes.length === 0 && despesas.length === 0) {
        alert("Nenhum dado encontrado para o período selecionado.");
        return;
      }

      const doc = new jsPDF();

    // Cabeçalho padrão (logo per-tenant + empresa/fallback + carimbo de geração).
    await desenharBrandingRelatorio(doc, brandingOpts);

    const displayPeriod = periodo.ok ? periodo.rotulo : '';

    doc.setFontSize(16).setFont("helvetica", "bold");
    doc.text(`RELATÓRIO FINANCEIRO - ${displayPeriod}`, 105, 65, { align: 'center' });
    
    doc.setFontSize(10).setFont("helvetica", "normal");
    const motLabel = selectedMot === 'todos' ? 'TODOS OS MOTORISTAS' : motoristas.find(m => String(m.uid).trim() === String(selectedMot).trim())?.nomeCompleto;
    doc.text(`EMPRESA: ${empresaEscopoLabel} | ALVO: ${motLabel}`, 14, 75);
    doc.text(`PERÍODO: ${periodo.ok ? periodo.periodoTexto : ''}`, 14, 82);

    // Consolidated Table Data
    const targetMotsForSummary = motoristas.filter(m => selectedMot === 'todos' || String(m.uid).trim() === String(selectedMot).trim());
    
    const rawStats = targetMotsForSummary.map(m => {
      const mFretes = fretes.filter(f => String(f.motoristaUid).trim() === String(m.uid).trim());
      const mDesp = despesas.filter(d => String(d.motoristaUid).trim() === String(m.uid).trim());
      const mAbs = abastecimentos.filter(a => String(a.motoristaUid).trim() === String(m.uid).trim());
      const mVales = vales.filter(v => String(v.motoristaUid).trim() === String(m.uid).trim());
      const fretesCanceladosIds = idsCanceladosComGlobais(mFretes);
      const despesasParaCalculo = mDesp.filter(d => !estaVinculadoAFreteCancelado(d, fretesCanceladosIds));
      const abastecimentosParaCalculo = mAbs.filter(a => !estaVinculadoAFreteCancelado(a, fretesCanceladosIds));
      const valesParaCalculo = mVales.filter(v => !estaVinculadoAFreteCancelado(v, fretesCanceladosIds));

      const totalFrete = mFretes.filter(f => freteContaComoReceitaRealizada(f)).reduce((s, f) => s + (f.valorFrete || 0), 0);
      // Comissão e gastos pela regra canônica (G4): tipo desconhecido não
      // comissiona; vinculado deduz só quem_pagou='proprietario'.
      const comissao = calcularComissaoCanonica(totalFrete, m.percentualComissao, m.empresaTipo, m.pagaComissao);
      const totalGastos = totalGastosCanonico(
        [...despesasParaCalculo, ...abastecimentosParaCalculo, ...valesParaCalculo],
        { isAutonomo: m.empresaTipo === 'autonomo' },
      );
      const saldoLiq = comissao - totalGastos;
      
      const totalKm = mFretes.filter(f => freteContaComoReceitaRealizada(f)).reduce((s, f) => s + (f.km_final && f.km_inicial ? f.km_final - f.km_inicial : 0), 0);
      const totalLitros = abastecimentosParaCalculo.reduce((s, a) => s + (a.litros || 0), 0);
      const media = totalLitros > 0 ? (totalKm / totalLitros).toFixed(2) : '0.00';

      return {
        nome: m.nomeCompleto,
        uid: m.uid,
        isAutonomo: m.empresaTipo === 'autonomo',
        viagens: mFretes.filter(f => freteContaComoReceitaRealizada(f)).length,
        totalFrete,
        comissao,
        totalGastos,
        saldoLiq,
        totalKm,
        totalLitros,
        media
      };
    }).filter(s => s.viagens > 0 || s.totalGastos > 0);

    if (rawStats.length === 0) {
      alert("Nenhum dado consolidado para gerar o PDF.");
      setIsGenerating(false);
      return;
    }

    // PR3B.2: separar Vinculados e Autônomos. Misto → duas seções tituladas, cada uma com seu
    // próprio subtotal/resumo (sem total geral único). Grupo único preserva o layout validado
    // no PR3B.1 (autônomo) e o layout atual (vinculado).
    const vinculados = rawStats.filter(s => !s.isAutonomo);
    const autonomos = rawStats.filter(s => s.isAutonomo);

    let resumoEndY: number;
    if (vinculados.length > 0 && autonomos.length > 0) {
      let y = renderResumoGrupo(doc, vinculados, 'vinculado', 92, 'MOTORISTAS VINCULADOS', 'RESUMO — MOTORISTAS VINCULADOS');
      y += 18;
      if (y > 250) { doc.addPage(); y = 15; }
      resumoEndY = renderResumoGrupo(doc, autonomos, 'autonomo', y, 'MOTORISTAS AUTÔNOMOS', 'RESUMO — MOTORISTAS AUTÔNOMOS');
    } else {
      const soAutonomo = autonomos.length > 0;
      resumoEndY = renderResumoGrupo(doc, soAutonomo ? autonomos : vinculados, soAutonomo ? 'autonomo' : 'vinculado', 92, null, 'RESUMO GERAL DO PERÍODO');
    }

    // Detailed breakdown by type for each motorista
    const targetMots = motoristas.filter(m => {
      const isTarget = selectedMot === 'todos' || String(m.uid).trim() === String(selectedMot).trim();
      if (!isTarget) return false;
      return fretes.some(f => String(f.motoristaUid).trim() === String(m.uid).trim()) ||
             despesas.some(d => String(d.motoristaUid).trim() === String(m.uid).trim()) ||
             abastecimentos.some(a => String(a.motoristaUid).trim() === String(m.uid).trim()) ||
             vales.some(v => String(v.motoristaUid).trim() === String(m.uid).trim());
    });

    let detalhamentoY = resumoEndY + 17;

    targetMots.forEach((m) => {
      const mFretes = fretes.filter(f => String(f.motoristaUid).trim() === String(m.uid).trim());
      const mDespAll = despesas.filter(d => String(d.motoristaUid).trim() === String(m.uid).trim());
      const mAbsAll = abastecimentos.filter(a => String(a.motoristaUid).trim() === String(m.uid).trim());
      const mValAll = vales.filter(v => String(v.motoristaUid).trim() === String(m.uid).trim());
      const fretesCanceladosIds = idsCanceladosComGlobais(mFretes);
      const mDespAllParaCalculo = mDespAll.filter(d => !estaVinculadoAFreteCancelado(d, fretesCanceladosIds));
      const mAbsAllParaCalculo = mAbsAll.filter(a => !estaVinculadoAFreteCancelado(a, fretesCanceladosIds));
      const mValAllParaCalculo = mValAll.filter(v => !estaVinculadoAFreteCancelado(v, fretesCanceladosIds));

      if (mFretes.length === 0 && mDespAll.length === 0 && mAbsAll.length === 0 && mValAll.length === 0) return;

      if (detalhamentoY > 250) { doc.addPage(); detalhamentoY = 15; }
      doc.setFontSize(14).setFont("helvetica", "bold");
      doc.text(`DETALHAMENTO: ${m.nomeCompleto.toUpperCase()}`, 14, detalhamentoY);

      let yPos = detalhamentoY + 8;
      const leftX = 14;

      // ─── 1. FRETES REALIZADOS ───
      if (mFretes.length > 0) {
        if (yPos > 250) { doc.addPage(); yPos = 15; }
        yPos += 2;
        doc.setFontSize(11).setFont("helvetica", "bold").setTextColor(31, 41, 55);
        doc.text('FRETES REALIZADOS', leftX, yPos);
        doc.setTextColor(0, 0, 0);

        autoTable(doc, {
          startY: yPos + 4,
          head: [['Data', 'Rota', 'Placa', 'KM Inicial', 'KM Final', 'Distância', 'Média', 'Frete', 'Status', 'Quem Recebeu']],
          body: mFretes.map(f => {
            const kmInicial = f.km_inicial || 0;
            const kmFinal = f.km_final || 0;
            const dist = kmFinal - kmInicial;
            const litrosFrete = mAbsAll.filter(a => a.frete_id === f.id).reduce((acc, a) => acc + a.litros, 0);
            const media = (litrosFrete > 0 && dist > 0) ? (dist / litrosFrete).toFixed(2) : '0.00';
            return [
              format(new Date(f.data), 'dd/MM/yyyy'),
              `${f.origem} > ${f.destino}`,
              f.placa || '-',
              kmInicial > 0 ? kmInicial.toString() : '-',
              kmFinal > 0 ? kmFinal.toString() : '-',
              dist > 0 ? `${dist} KM` : '-',
              media !== '0.00' ? `${media} KM/L` : '-',
              formatCurrency(f.valorFrete),
              f.status ? f.status.toUpperCase() : '',
              f.quemRecebeu === 'proprietario' ? 'Proprietário' : f.quemRecebeu === 'motorista' ? 'Motorista' : '-'
            ];
          }),
          foot: [[
            'TOTAIS', '', '', '', '', '', '',
            formatCurrency(mFretes.filter(f => freteContaComoReceitaRealizada(f)).reduce((s, f) => s + (f.valorFrete || 0), 0)),
            '', ''
          ]],
          headStyles: { fillColor: COR_CABECALHO_PDF, fontSize: 7 },
          footStyles: { fillColor: [241, 245, 249], textColor: [31, 41, 55], fontStyle: 'bold', fontSize: 7 },
          styles: { fontSize: 7, cellPadding: 1.5 },
          columnStyles: { 0: { cellWidth: 18 }, 1: { cellWidth: 'auto' }, 2: { cellWidth: 14 }, 3: { cellWidth: 16, halign: 'right' }, 4: { cellWidth: 16, halign: 'right' }, 5: { cellWidth: 18, halign: 'right' }, 6: { cellWidth: 16, halign: 'right' }, 7: { cellWidth: 22, halign: 'right' }, 8: { cellWidth: 16 }, 9: { cellWidth: 18 } }
        });
        yPos = (doc as any).lastAutoTable.finalY + 6;
      }

      // ─── 2. ABASTECIMENTOS ───
      if (mAbsAll.length > 0) {
        if (yPos > 250) { doc.addPage(); yPos = 15; }
        yPos += 2;
        doc.setFontSize(11).setFont("helvetica", "bold").setTextColor(31, 41, 55);
        doc.text('ABASTECIMENTOS', leftX, yPos);
        doc.setTextColor(0, 0, 0);

        autoTable(doc, {
          startY: yPos + 4,
          head: [['Data', 'Posto', 'Litros', 'Valor', 'Pagador']],
          body: mAbsAll.map(a => [
            format(new Date(a.data), 'dd/MM'),
            a.posto || '-',
            `${(a.litros || 0).toFixed(1)}L${a.arlaLitros ? ` + ARLA ${(a.arlaLitros || 0).toFixed(1)}L` : ''}`,
            formatCurrency(a.valorTotal),
            a.quemPagou === 'proprietario' ? 'Proprietário' : 'Motorista'
          ]),
          foot: [[
            'TOTAIS',
            '',
            `${mAbsAllParaCalculo.reduce((s, a) => s + (a.litros || 0) + (a.arlaLitros || 0), 0).toFixed(1)}L`,
            formatCurrency(mAbsAllParaCalculo.reduce((s, a) => s + (a.valorTotal || 0), 0)),
            ''
          ]],
          headStyles: { fillColor: [245, 158, 11], fontSize: 8 },
          footStyles: { fillColor: [255, 247, 237], textColor: [31, 41, 55], fontStyle: 'bold', fontSize: 8 },
          styles: { fontSize: 8, cellPadding: 2 },
          columnStyles: { 0: { cellWidth: 20 }, 1: { cellWidth: 'auto' }, 2: { cellWidth: 26 }, 3: { cellWidth: 26, halign: 'right' }, 4: { cellWidth: 22 } }
        });
        yPos = (doc as any).lastAutoTable.finalY + 6;
      }

      // ─── 3. VALES / ADIANTAMENTOS ───
      if (mValAll.length > 0) {
        if (yPos > 250) { doc.addPage(); yPos = 15; }
        yPos += 2;
        doc.setFontSize(11).setFont("helvetica", "bold").setTextColor(31, 41, 55);
        doc.text('VALES / ADIANTAMENTOS', leftX, yPos);
        doc.setTextColor(0, 0, 0);

        autoTable(doc, {
          startY: yPos + 4,
          head: [['Data', 'Descrição', 'Valor', 'Pagador']],
          body: mValAll.map(v => [
            format(new Date(v.data), 'dd/MM'),
            v.posto ? `Vale - ${v.posto}` : 'Vale',
            formatCurrency(v.valor),
            v.quemPagou === 'proprietario' ? 'Proprietário' : 'Motorista'
          ]),
          foot: [['TOTAIS', '', formatCurrency(mValAllParaCalculo.reduce((s, v) => s + (v.valor || 0), 0)), '']],
          headStyles: { fillColor: [139, 92, 246], fontSize: 8 },
          footStyles: { fillColor: [245, 243, 255], textColor: [31, 41, 55], fontStyle: 'bold', fontSize: 8 },
          styles: { fontSize: 8, cellPadding: 2 },
          columnStyles: { 0: { cellWidth: 20 }, 1: { cellWidth: 'auto' }, 2: { cellWidth: 26, halign: 'right' }, 3: { cellWidth: 22 } }
        });
        yPos = (doc as any).lastAutoTable.finalY + 6;
      }

      // ─── 4. OUTRAS DESPESAS ───
      if (mDespAll.length > 0) {
        if (yPos > 250) { doc.addPage(); yPos = 15; }
        yPos += 2;
        doc.setFontSize(11).setFont("helvetica", "bold").setTextColor(31, 41, 55);
        doc.text('OUTRAS DESPESAS', leftX, yPos);
        doc.setTextColor(0, 0, 0);

        autoTable(doc, {
          startY: yPos + 4,
          head: [['Data', 'Descrição', 'Valor', 'Pagador']],
          body: mDespAll.map(d => [
            format(new Date(d.data), 'dd/MM'),
            d.descricao || 'Despesa',
            formatCurrency(d.valor),
            d.quemPagou === 'proprietario' ? 'Proprietário' : 'Motorista'
          ]),
          foot: [['TOTAIS', '', formatCurrency(mDespAllParaCalculo.reduce((s, d) => s + (d.valor || 0), 0)), '']],
          headStyles: { fillColor: [239, 68, 68], fontSize: 8 },
          footStyles: { fillColor: [254, 242, 242], textColor: [31, 41, 55], fontStyle: 'bold', fontSize: 8 },
          styles: { fontSize: 8, cellPadding: 2 },
          columnStyles: { 0: { cellWidth: 20 }, 1: { cellWidth: 'auto' }, 2: { cellWidth: 26, halign: 'right' }, 3: { cellWidth: 22 } }
        });
        yPos = (doc as any).lastAutoTable.finalY + 6;
      }

      detalhamentoY = yPos;
    });

    const pdfBlob = doc.output('blob');
    const pdfUrl = URL.createObjectURL(pdfBlob);
    const a = document.createElement('a');
    a.href = pdfUrl;
    a.download = `relatorio-matopiba-${new Date().toISOString().split('T')[0]}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(pdfUrl);
    } catch (error) {
      console.error("Erro ao gerar PDF:", error);
      alert("Ocorreu um erro ao gerar o relatório.");
    } finally {
      setIsGenerating(false);
    }
  };

  // ids explícitos = botão "Gerar Relatório de Frete" daquele frete (antes
  // gerava da seleção da tela, não do frete clicado). Sem ids = seleção atual.
  const generatePDFSelected = async (idsExplicitos?: string[]) => {
    if (isGenerating || loadingData || erro || erroPeriodo || erroMotoristas) return;
    const ids = idsExplicitos && idsExplicitos.length > 0 ? idsExplicitos : selectedTripIds;
    try {
      setIsGenerating(true);

      if (ids.length === 0) {
        alert("Nenhum frete selecionado.");
        return;
      }

      const selectedFretes = fretes.filter(f => ids.includes(f.id));

      const doc = new jsPDF();

    // Cabeçalho padrão (logo per-tenant + empresa/fallback + carimbo de geração).
    await desenharBrandingRelatorio(doc, brandingOpts);

    const displayPeriod = periodo.ok ? periodo.rotulo : '';

    doc.setFontSize(16).setFont("helvetica", "bold");
    doc.text(`RELATÓRIO FINANCEIRO - ${displayPeriod}`, 105, 65, { align: 'center' });

    doc.setFontSize(10).setFont("helvetica", "normal");
    const motLabel = selectedMot === 'todos' ? 'TODOS OS MOTORISTAS' : motoristas.find(m => String(m.uid).trim() === String(selectedMot).trim())?.nomeCompleto;
    doc.text(`EMPRESA: ${empresaEscopoLabel} | ALVO: ${motLabel}`, 14, 75);
    doc.text(`PERÍODO: ${periodo.ok ? periodo.periodoTexto : ''}`, 14, 82);

    doc.setFontSize(9).setFont("helvetica", "italic");
    doc.text(`FRETES SELECIONADOS: ${selectedFretes.length}`, 14, 89);

    // Summary table for selected trips
    const motoristaUids = [...new Set(selectedFretes.map(f => f.motoristaUid))];
    const targetMots = motoristas.filter(m => motoristaUids.includes(m.uid));

    const rawStats = targetMots.map(m => {
      const mFretes = selectedFretes.filter(f => String(f.motoristaUid).trim() === String(m.uid).trim());
      const mDesp = despesas.filter(d => String(d.motoristaUid).trim() === String(m.uid).trim() && ids.includes(d.frete_id));
      const mAbs = abastecimentos.filter(a => String(a.motoristaUid).trim() === String(m.uid).trim() && ids.includes(a.frete_id));
      const mVales = vales.filter(v => String(v.motoristaUid).trim() === String(m.uid).trim() && ids.includes(v.frete_id));
      const fretesCanceladosIds = idsCanceladosComGlobais(mFretes);
      const despesasParaCalculo = mDesp.filter(d => !estaVinculadoAFreteCancelado(d, fretesCanceladosIds));
      const abastecimentosParaCalculo = mAbs.filter(a => !estaVinculadoAFreteCancelado(a, fretesCanceladosIds));
      const valesParaCalculo = mVales.filter(v => !estaVinculadoAFreteCancelado(v, fretesCanceladosIds));

      const totalFrete = mFretes.filter(f => freteContaComoReceitaRealizada(f)).reduce((s, f) => s + (f.valorFrete || 0), 0);
      // Comissão e gastos pela regra canônica (G4): tipo desconhecido não
      // comissiona; vinculado deduz só quem_pagou='proprietario'.
      const comissao = calcularComissaoCanonica(totalFrete, m.percentualComissao, m.empresaTipo, m.pagaComissao);
      const totalGastos = totalGastosCanonico(
        [...despesasParaCalculo, ...abastecimentosParaCalculo, ...valesParaCalculo],
        { isAutonomo: m.empresaTipo === 'autonomo' },
      );
      const saldoLiq = comissao - totalGastos;

      const totalKm = mFretes.filter(f => freteContaComoReceitaRealizada(f)).reduce((s, f) => s + (f.km_final && f.km_inicial ? f.km_final - f.km_inicial : 0), 0);
      const totalLitros = abastecimentosParaCalculo.reduce((s, a) => s + (a.litros || 0), 0);
      const media = totalLitros > 0 ? (totalKm / totalLitros).toFixed(2) : '0.00';

      return {
        nome: m.nomeCompleto,
        uid: m.uid,
        isAutonomo: m.empresaTipo === 'autonomo',
        viagens: mFretes.filter(f => freteContaComoReceitaRealizada(f)).length,
        totalFrete,
        comissao,
        totalGastos,
        saldoLiq,
        totalKm,
        totalLitros,
        media
      };
    }).filter(s => s.viagens > 0 || s.totalGastos > 0);

    let detalhamentoY = 105;

    if (rawStats.length > 0) {
      // PR3B.2: mesma separação Vinculados/Autônomos do PDF geral. Seleção só-autônomos preserva
      // o layout do PR3B.1; só-vinculados preserva o atual; seleção mista vira duas seções.
      const vinculados = rawStats.filter(s => !s.isAutonomo);
      const autonomos = rawStats.filter(s => s.isAutonomo);

      let resumoEndY: number;
      if (vinculados.length > 0 && autonomos.length > 0) {
        let y = renderResumoGrupo(doc, vinculados, 'vinculado', 99, 'MOTORISTAS VINCULADOS', 'RESUMO — MOTORISTAS VINCULADOS');
        y += 18;
        if (y > 250) { doc.addPage(); y = 15; }
        resumoEndY = renderResumoGrupo(doc, autonomos, 'autonomo', y, 'MOTORISTAS AUTÔNOMOS', 'RESUMO — MOTORISTAS AUTÔNOMOS');
      } else {
        const soAutonomo = autonomos.length > 0;
        resumoEndY = renderResumoGrupo(doc, soAutonomo ? autonomos : vinculados, soAutonomo ? 'autonomo' : 'vinculado', 99, null, 'RESUMO GERAL DO PERÍODO');
      }

      detalhamentoY = resumoEndY + 17;
    }

    targetMots.forEach((m) => {
      const mFretes = selectedFretes.filter(f => String(f.motoristaUid).trim() === String(m.uid).trim());
      const selectedIds = mFretes.map(f => f.id);
      const mDespAll = despesas.filter(d => String(d.motoristaUid).trim() === String(m.uid).trim() && selectedIds.includes(d.frete_id));
      const mAbsAll = abastecimentos.filter(a => String(a.motoristaUid).trim() === String(m.uid).trim() && selectedIds.includes(a.frete_id));
      const mValAll = vales.filter(v => String(v.motoristaUid).trim() === String(m.uid).trim() && selectedIds.includes(v.frete_id));
      const fretesCanceladosIds = idsCanceladosComGlobais(mFretes);
      const mDespAllParaCalculo = mDespAll.filter(d => !estaVinculadoAFreteCancelado(d, fretesCanceladosIds));
      const mAbsAllParaCalculo = mAbsAll.filter(a => !estaVinculadoAFreteCancelado(a, fretesCanceladosIds));
      const mValAllParaCalculo = mValAll.filter(v => !estaVinculadoAFreteCancelado(v, fretesCanceladosIds));

      if (mFretes.length === 0) return;

      if (detalhamentoY > 250) { doc.addPage(); detalhamentoY = 15; }
      doc.setFontSize(14).setFont("helvetica", "bold");
      doc.text(`DETALHAMENTO: ${m.nomeCompleto.toUpperCase()}`, 14, detalhamentoY);

      let yPos = detalhamentoY + 8;
      const leftX = 14;

      // ─── 1. FRETES REALIZADOS ───
      if (mFretes.length > 0) {
        if (yPos > 250) { doc.addPage(); yPos = 15; }
        yPos += 2;
        doc.setFontSize(11).setFont("helvetica", "bold").setTextColor(31, 41, 55);
        doc.text('FRETES REALIZADOS', leftX, yPos);
        doc.setTextColor(0, 0, 0);

        autoTable(doc, {
          startY: yPos + 4,
          head: [['Data', 'Rota', 'Placa', 'KM Inicial', 'KM Final', 'Distância', 'Média', 'Frete', 'Status', 'Quem Recebeu']],
          body: mFretes.map(f => {
            const kmInicial = f.km_inicial || 0;
            const kmFinal = f.km_final || 0;
            const dist = kmFinal - kmInicial;
            const litrosFrete = mAbsAll.filter(a => a.frete_id === f.id).reduce((acc, a) => acc + a.litros, 0);
            const media = (litrosFrete > 0 && dist > 0) ? (dist / litrosFrete).toFixed(2) : '0.00';
            return [
              format(new Date(f.data), 'dd/MM/yyyy'),
              `${f.origem} > ${f.destino}`,
              f.placa || '-',
              kmInicial > 0 ? kmInicial.toString() : '-',
              kmFinal > 0 ? kmFinal.toString() : '-',
              dist > 0 ? `${dist} KM` : '-',
              media !== '0.00' ? `${media} KM/L` : '-',
              formatCurrency(f.valorFrete),
              f.status ? f.status.toUpperCase() : '',
              f.quemRecebeu === 'proprietario' ? 'Proprietário' : f.quemRecebeu === 'motorista' ? 'Motorista' : '-'
            ];
          }),
          foot: [[
            'TOTAIS', '', '', '', '', '', '',
            formatCurrency(mFretes.filter(f => freteContaComoReceitaRealizada(f)).reduce((s, f) => s + (f.valorFrete || 0), 0)),
            '', ''
          ]],
          headStyles: { fillColor: COR_CABECALHO_PDF, fontSize: 7 },
          footStyles: { fillColor: [241, 245, 249], textColor: [31, 41, 55], fontStyle: 'bold', fontSize: 7 },
          styles: { fontSize: 7, cellPadding: 1.5 },
          columnStyles: { 0: { cellWidth: 18 }, 1: { cellWidth: 'auto' }, 2: { cellWidth: 14 }, 3: { cellWidth: 16, halign: 'right' }, 4: { cellWidth: 16, halign: 'right' }, 5: { cellWidth: 18, halign: 'right' }, 6: { cellWidth: 16, halign: 'right' }, 7: { cellWidth: 22, halign: 'right' }, 8: { cellWidth: 16 }, 9: { cellWidth: 18 } }
        });
        yPos = (doc as any).lastAutoTable.finalY + 6;
      }

      // ─── 2. ABASTECIMENTOS ───
      if (mAbsAll.length > 0) {
        if (yPos > 250) { doc.addPage(); yPos = 15; }
        yPos += 2;
        doc.setFontSize(11).setFont("helvetica", "bold").setTextColor(31, 41, 55);
        doc.text('ABASTECIMENTOS', leftX, yPos);
        doc.setTextColor(0, 0, 0);

        autoTable(doc, {
          startY: yPos + 4,
          head: [['Data', 'Posto', 'Litros', 'Valor', 'Pagador']],
          body: mAbsAll.map(a => [
            format(new Date(a.data), 'dd/MM'),
            a.posto || '-',
            `${(a.litros || 0).toFixed(1)}L${a.arlaLitros ? ` + ARLA ${(a.arlaLitros || 0).toFixed(1)}L` : ''}`,
            formatCurrency(a.valorTotal),
            a.quemPagou === 'proprietario' ? 'Proprietário' : 'Motorista'
          ]),
          foot: [[
            'TOTAIS',
            '',
            `${mAbsAllParaCalculo.reduce((s, a) => s + (a.litros || 0) + (a.arlaLitros || 0), 0).toFixed(1)}L`,
            formatCurrency(mAbsAllParaCalculo.reduce((s, a) => s + (a.valorTotal || 0), 0)),
            ''
          ]],
          headStyles: { fillColor: [245, 158, 11], fontSize: 8 },
          footStyles: { fillColor: [255, 247, 237], textColor: [31, 41, 55], fontStyle: 'bold', fontSize: 8 },
          styles: { fontSize: 8, cellPadding: 2 },
          columnStyles: { 0: { cellWidth: 20 }, 1: { cellWidth: 'auto' }, 2: { cellWidth: 26 }, 3: { cellWidth: 26, halign: 'right' }, 4: { cellWidth: 22 } }
        });
        yPos = (doc as any).lastAutoTable.finalY + 6;
      }

      // ─── 3. VALES / ADIANTAMENTOS ───
      if (mValAll.length > 0) {
        if (yPos > 250) { doc.addPage(); yPos = 15; }
        yPos += 2;
        doc.setFontSize(11).setFont("helvetica", "bold").setTextColor(31, 41, 55);
        doc.text('VALES / ADIANTAMENTOS', leftX, yPos);
        doc.setTextColor(0, 0, 0);

        autoTable(doc, {
          startY: yPos + 4,
          head: [['Data', 'Descrição', 'Valor', 'Pagador']],
          body: mValAll.map(v => [
            format(new Date(v.data), 'dd/MM'),
            v.posto ? `Vale - ${v.posto}` : 'Vale',
            formatCurrency(v.valor),
            v.quemPagou === 'proprietario' ? 'Proprietário' : 'Motorista'
          ]),
          foot: [['TOTAIS', '', formatCurrency(mValAllParaCalculo.reduce((s, v) => s + (v.valor || 0), 0)), '']],
          headStyles: { fillColor: [139, 92, 246], fontSize: 8 },
          footStyles: { fillColor: [245, 243, 255], textColor: [31, 41, 55], fontStyle: 'bold', fontSize: 8 },
          styles: { fontSize: 8, cellPadding: 2 },
          columnStyles: { 0: { cellWidth: 20 }, 1: { cellWidth: 'auto' }, 2: { cellWidth: 26, halign: 'right' }, 3: { cellWidth: 22 } }
        });
        yPos = (doc as any).lastAutoTable.finalY + 6;
      }

      // ─── 4. OUTRAS DESPESAS ───
      if (mDespAll.length > 0) {
        if (yPos > 250) { doc.addPage(); yPos = 15; }
        yPos += 2;
        doc.setFontSize(11).setFont("helvetica", "bold").setTextColor(31, 41, 55);
        doc.text('OUTRAS DESPESAS', leftX, yPos);
        doc.setTextColor(0, 0, 0);

        autoTable(doc, {
          startY: yPos + 4,
          head: [['Data', 'Descrição', 'Valor', 'Pagador']],
          body: mDespAll.map(d => [
            format(new Date(d.data), 'dd/MM'),
            d.descricao || 'Despesa',
            formatCurrency(d.valor),
            d.quemPagou === 'proprietario' ? 'Proprietário' : 'Motorista'
          ]),
          foot: [['TOTAIS', '', formatCurrency(mDespAllParaCalculo.reduce((s, d) => s + (d.valor || 0), 0)), '']],
          headStyles: { fillColor: [239, 68, 68], fontSize: 8 },
          footStyles: { fillColor: [254, 242, 242], textColor: [31, 41, 55], fontStyle: 'bold', fontSize: 8 },
          styles: { fontSize: 8, cellPadding: 2 },
          columnStyles: { 0: { cellWidth: 20 }, 1: { cellWidth: 'auto' }, 2: { cellWidth: 26, halign: 'right' }, 3: { cellWidth: 22 } }
        });
        yPos = (doc as any).lastAutoTable.finalY + 6;
      }

      detalhamentoY = yPos;
    });

    const pdfBlob = doc.output('blob');
    const pdfUrl = URL.createObjectURL(pdfBlob);
    const a = document.createElement('a');
    a.href = pdfUrl;
    a.download = `relatorio-matopiba-${new Date().toISOString().split('T')[0]}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(pdfUrl);
    } catch (error) {
      console.error("Erro ao gerar PDF selecionado:", error);
      alert("Ocorreu um erro ao gerar o relatório.");
    } finally {
      setIsGenerating(false);
    }
  };

  // PR4: saneia a seleção sempre que os fretes carregados mudam. Toda troca de filtro
  // (motorista, tipo de período, mês, intervalo) passa por loadReportData → setFretes, então
  // este efeito remove IDs "fantasma" que não existem mais em `fretes`, evitando divergência
  // entre a contagem "FRETES SELECIONADOS" e o conteúdo do PDF. Depende só de `fretes`
  // (não de selectedTripIds) e só atualiza o estado quando algo muda → sem loop.
  useEffect(() => {
    setSelectedTripIds(prev => {
      const validos = prev.filter(id => fretes.some(f => f.id === id));
      return validos.length === prev.length ? prev : validos;
    });
  }, [fretes]);

  // PR6: volta para a página 1 sempre que o conjunto de dados muda por filtro/período/tamanho
  // de página — evita ficar numa página vazia após a troca. Depende só dos filtros (não das
  // próprias páginas) → sem loop.
  useEffect(() => {
    setPageVinc(1);
    setPageAuto(1);
  }, [selectedMot, selectedEmpresaId, reportType, selectedDate, startDate, endDate, pageSize]);

  // PR4: IDs dos fretes carregados por tipo de motorista. Operam só sobre `fretes` atuais
  // (nunca IDs externos), garantindo que a seleção em massa bata com o que está exibido.
  const idsVinculados = fretes.filter(f => {
    const m = motoristas.find(mt => mt.uid === f.motoristaUid);
    return m ? m.empresaTipo !== 'autonomo' : true;
  }).map(f => f.id);
  const idsAutonomos = fretes.filter(f => {
    const m = motoristas.find(mt => mt.uid === f.motoristaUid);
    return m ? m.empresaTipo === 'autonomo' : false;
  }).map(f => f.id);

  return (
    <div className="space-y-5 animate-fade-in pb-20">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h2 className="text-2xl font-bold text-gray-800">Centro de Relatórios</h2>
          <p className="text-gray-500 text-sm">Gere auditorias financeiras completas{isSuperAdmin ? ' por empresa ou de todas as empresas' : ' da sua frota'}</p>
        </div>
        <FileText size={40} className="text-green-600 opacity-20" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Filtros */}
        <div className="lg:col-span-1 space-y-5">
          <CardParametros>
              {isSuperAdmin && (
                <CampoParametro label="Empresa">
                  <select
                    value={selectedEmpresaId}
                    disabled={!!empresaTravadaId}
                    onChange={(e) => { setSelectedEmpresaId(e.target.value); setSelectedMot('todos'); setSelectedTripIds([]); }}
                    className={classeCampoParametro}
                    aria-label={empresaTravadaId ? 'Empresa fixada pela subpágina' : 'Empresa'}
                  >
                    <option value="todas">Todas as empresas</option>
                    {empresas.map((e: any) => (
                      <option key={e.id} value={e.id}>{e.nome}{e.tipo === 'autonomo' ? ' (Autônomo)' : ''}</option>
                    ))}
                  </select>
                  {empresaTravadaId && (
                    <span className="mt-1 block text-xs font-semibold text-green-800">
                      Empresa fixada pela subpágina.{' '}
                      <Link to={`/painel-administrativo/empresas/${empresaTravadaId}`} className="underline underline-offset-2">Voltar à empresa</Link>
                    </span>
                  )}
                </CampoParametro>
              )}
              <CampoParametro label="Motorista">
                <ComboboxParametro
                  valor={selectedMot}
                  valorTodos="todos"
                  opcoes={motoristas.map((m: any) => ({ valor: m.uid, label: isSuperAdmin && selectedEmpresaId === 'todas' && m.empresaNome ? `${m.nomeCompleto} — ${m.empresaNome}` : m.nomeCompleto }))}
                  chaveRecentes="matopibalog_relatorios_recent_mot"
                  onChange={setSelectedMot}
                  rotuloTodos="Todos os Motoristas"
                  placeholder="Buscar motorista..."
                  ariaLabel="Motorista"
                />
              </CampoParametro>

              <OpcoesParametro
                label="Tipo de Período"
                valor={reportType}
                onChange={(v) => setReportType(v as typeof reportType)}
                opcoes={[
                  { valor: 'mensal', label: 'Mensal' },
                  { valor: 'anual', label: 'Anual' },
                  { valor: 'personalizado', label: 'Período Personalizado', larguraTotal: true },
                ]}
              />

              {reportType === 'mensal' && (
                <CampoParametro label="Mês de Referência">
                  <input type="month" value={selectedDate} onChange={e => setSelectedDate(e.target.value)} className={classeCampoParametro} />
                </CampoParametro>
              )}

              {reportType === 'anual' && (
                <CampoParametro label="Ano de Referência">
                  <select value={selectedDate.split('-')[0]} onChange={e => setSelectedDate(e.target.value + '-01')} className={classeCampoParametro}>
                    {Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - 2 + i).map(y => <option key={y} value={y}>{y}</option>)}
                  </select>
                </CampoParametro>
              )}

              {reportType === 'personalizado' && (
                <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-3">
                  <CampoParametro label="Início">
                    <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className={classeCampoParametro} />
                  </CampoParametro>
                  <CampoParametro label="Fim">
                    <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className={classeCampoParametro} />
                  </CampoParametro>
                </div>
              )}

              {erroPeriodo && (
                <p role="alert" className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs font-semibold text-amber-800">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {erroPeriodo}
                </p>
              )}
              {erroEmpresas && (
                <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs font-semibold text-red-700">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {erroEmpresas}
                </p>
              )}
              {erroMotoristas && (
                <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs font-semibold text-red-700">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {erroMotoristas}
                </p>
              )}

              <BotaoPrimarioParametro
                onClick={generatePDF}
                disabled={isGenerating || loadingData || !!erro || !!erroPeriodo || !!erroMotoristas || (fretes.length === 0 && despesas.length === 0)}
              >
                {isGenerating ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent mr-2"></div>
                    Processando...
                  </>
                ) : (
                  <>
                    <Download size={18} className="mr-2" /> Gerar Relatório PDF
                  </>
                )}
              </BotaoPrimarioParametro>

              <BotaoSecundarioParametro onClick={limparFiltros}>
                <RotateCcw size={16} className="mr-2" /> Limpar filtros
              </BotaoSecundarioParametro>
          </CardParametros>
        </div>

        {/* Preview / Resumo */}
        <div className="lg:col-span-2 space-y-5">
          <div className="bg-white p-4 sm:p-6 rounded-2xl shadow-sm border border-gray-100 min-h-[400px]">
            <div className="flex items-center justify-between mb-8 border-b pb-4">
              <h3 className="font-bold text-gray-800">Prévia do Relatório</h3>
              <div className="flex items-center text-xs font-bold text-green-700 bg-green-50 px-3 py-1 rounded-full uppercase">
                <Calendar size={14} className="mr-1" /> 
                {reportType === 'mensal' ? (/^\d{4}-\d{2}$/.test(selectedDate) ? format(new Date(selectedDate + '-01T12:00:00'), 'MMMM / yyyy', { locale: ptBR }) : 'Selecione o mês') :
                 reportType === 'anual' ? selectedDate.split('-')[0] : 'Período Customizado'}
              </div>
            </div>

            {loadingData ? (
               <div className="py-20 text-center text-gray-500">Carregando dados...</div>
            ) : erro ? (
              <div className="py-16 flex flex-col items-center text-center">
                <div className="w-14 h-14 rounded-full bg-red-50 flex items-center justify-center mb-3">
                  <AlertTriangle size={26} className="text-red-500" />
                </div>
                <p className="text-sm text-gray-600 max-w-sm mb-4">{erro}</p>
                <button
                  onClick={loadReportData}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-green-700 text-white rounded-xl font-bold text-sm hover:bg-green-800 transition-colors active:scale-95"
                >
                  <RotateCcw size={16} /> Tentar novamente
                </button>
              </div>
            ) : (
              <>
                {(() => {
                  // PR3A: cards sensíveis ao tipo. Autônomo NÃO vê "Comissões" — vê Faturamento/Gastos/Resultado.
                  // `|| 0` em todos os somatórios evita NaN.
                  const selObj = selectedMot !== 'todos' ? motoristas.find(m => m.uid === selectedMot) : null;
                  const isAutSel = selObj?.empresaTipo === 'autonomo';
                  const fretesCanceladosIds = idsCanceladosComGlobais(fretes);
                  const despesasParaCalculo = despesas.filter(d => !estaVinculadoAFreteCancelado(d, fretesCanceladosIds));
                  const abastecimentosParaCalculo = abastecimentos.filter(a => !estaVinculadoAFreteCancelado(a, fretesCanceladosIds));
                  const valesParaCalculo = vales.filter(v => !estaVinculadoAFreteCancelado(v, fretesCanceladosIds));
                  const totalFrete = fretes.filter(f => freteContaComoReceitaRealizada(f)).reduce((s,f)=>s+(f.valorFrete||0), 0);
                  const gastosTotais = totalGastosCanonico(
                    [...despesasParaCalculo, ...abastecimentosParaCalculo, ...valesParaCalculo],
                    { isAutonomo: !!isAutSel },
                  );
                  // Card clicável (padrão da macrofrente): seleciona as viagens do
                  // grupo para o relatório ou leva à lista para conferir/resolver.
                  const irParaLista = () => document.getElementById('relatorios-lista-viagens')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  const selecionar = (ids: string[]) => { setSelectedTripIds(ids); irParaLista(); };
                  const idsRealizadas = fretes.filter(f => freteContaComoReceitaRealizada(f)).map(f => f.id);
                  const card = (label: string, value: number, opts: any = {}) => (
                    <button
                      key={label}
                      type="button"
                      onClick={opts.onClick || irParaLista}
                      aria-label={`${label}: ${opts.raw ? value : formatCurrency(value)}. ${opts.acao || 'Ver viagens do período'}`}
                      className={`p-4 rounded-2xl border text-left min-h-[104px] shadow-sm transition hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${opts.box || 'bg-white border-gray-200'}`}
                    >
                      <span className={`block text-[10px] font-bold uppercase mb-1 ${opts.labelCls || 'text-gray-400'}`}>{label}</span>
                      <span className={`block text-lg font-black tabular-nums ${opts.valCls || 'text-gray-800'}`}>{opts.raw ? value : formatCurrency(value)}</span>
                      <span className="mt-2 block text-[11px] font-semibold text-green-700">{opts.acao || 'Ver viagens do período'} →</span>
                    </button>
                  );

                  // 1) Autônomo selecionado → Faturamento / Gastos / Resultado / Viagens (sem Comissões)
                  if (isAutSel) {
                    const resultado = totalFrete - gastosTotais;
                    return (
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
                        {card('Faturamento realizado', totalFrete, { acao: 'Selecionar viagens realizadas', onClick: () => selecionar(idsRealizadas) })}
                        {card('Gastos', gastosTotais, { box: 'bg-red-50 border-red-100', labelCls: 'text-red-600', valCls: 'text-red-700' })}
                        {card('Resultado', resultado, { acao: 'Selecionar viagens do período', onClick: () => selecionar(idsRealizadas), box: 'bg-green-50 border-green-100', labelCls: 'text-green-600', valCls: resultado >= 0 ? 'text-green-700' : 'text-red-700' })}
                        {card('Viagens', fretes.filter(f => freteContaComoReceitaRealizada(f)).length, { acao: 'Selecionar viagens realizadas', onClick: () => selecionar(idsRealizadas), box: 'bg-green-50 border-green-100', labelCls: 'text-green-700', valCls: 'text-green-800', raw: true })}
                      </div>
                    );
                  }

                  // 2) Modo misto ("Todos") → separar visualmente Vinculados x Autônomos (sem total único)
                  if (selectedMot === 'todos') {
                    let tfVinc=0, comVinc=0, gVinc=0, tfAut=0, gAut=0, nVinc=0, nAut=0;
                    motoristas.forEach(m => {
                      const mTodosFretes = fretes.filter(f => f.motoristaUid === m.uid);
                      const mFretesCanceladosIds = idsCanceladosComGlobais(mTodosFretes);
                      const mF = mTodosFretes.filter(f => freteContaComoReceitaRealizada(f));
                      const g = totalGastosCanonico([
                        ...despesas.filter(d => d.motoristaUid === m.uid && !estaVinculadoAFreteCancelado(d, mFretesCanceladosIds)),
                        ...abastecimentos.filter(a => a.motoristaUid === m.uid && !estaVinculadoAFreteCancelado(a, mFretesCanceladosIds)),
                        ...vales.filter(v => v.motoristaUid === m.uid && !estaVinculadoAFreteCancelado(v, mFretesCanceladosIds)),
                      ], { isAutonomo: m.empresaTipo === 'autonomo' });
                      if (mF.length === 0 && g === 0) return;
                      const tot = mF.filter(f => freteContaComoReceitaRealizada(f)).reduce((s,f)=>s+(f.valorFrete||0),0);
                      if (m.empresaTipo === 'autonomo') { tfAut+=tot; gAut+=g; nAut++; }
                      else { tfVinc+=tot; comVinc += calcularComissaoCanonica(tot, m.percentualComissao, m.empresaTipo, m.pagaComissao); gVinc+=g; nVinc++; }
                    });
                    const resAut = tfAut - gAut;
                    return (
                      <div className="space-y-4 mb-8">
                        {nVinc > 0 && (
                          <div>
                            <p className="text-[10px] font-bold text-gray-400 uppercase mb-2 tracking-widest">Vinculados</p>
                            <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                              {card('Receita realizada', tfVinc, { acao: 'Selecionar viagens de vinculados', onClick: () => selecionar(idsVinculados) })}
                              {card('Comissões', comVinc, { acao: 'Selecionar viagens de vinculados', onClick: () => selecionar(idsVinculados), box: 'bg-green-50 border-green-100', labelCls: 'text-green-600', valCls: 'text-green-700' })}
                              {card('Despesas', gVinc, { box: 'bg-red-50 border-red-100', labelCls: 'text-red-600', valCls: 'text-red-700' })}
                            </div>
                          </div>
                        )}
                        {nAut > 0 && (
                          <div>
                            <p className="text-[10px] font-bold text-amber-500 uppercase mb-2 tracking-widest">Autônomos</p>
                            <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                              {card('Faturamento realizado', tfAut, { acao: 'Selecionar viagens de autônomos', onClick: () => selecionar(idsAutonomos) })}
                              {card('Gastos', gAut, { box: 'bg-red-50 border-red-100', labelCls: 'text-red-600', valCls: 'text-red-700' })}
                              {card('Resultado', resAut, { acao: 'Selecionar viagens de autônomos', onClick: () => selecionar(idsAutonomos), box: 'bg-green-50 border-green-100', labelCls: 'text-green-600', valCls: resAut >= 0 ? 'text-green-700' : 'text-red-700' })}
                            </div>
                          </div>
                        )}
                        {nVinc === 0 && nAut === 0 && (
                          <p className="text-sm text-gray-400 text-center py-4">Nenhum dado no período. Selecione outro período nos parâmetros do relatório.</p>
                        )}
                      </div>
                    );
                  }

                  // 3) Vinculado selecionado → comportamento atual (Total Frete / Comissões / Despesas / Viagens)
                  const comissaoVinc = fretes.filter(f => freteContaComoReceitaRealizada(f)).reduce((s,f) => {
                    const m = motoristas.find(mot => mot.uid === f.motoristaUid);
                    return s + calcularComissaoCanonica(f.valorFrete || 0, m?.percentualComissao, m?.empresaTipo, m?.pagaComissao);
                  }, 0);
                  return (
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
                      {card('Receita realizada', totalFrete, { acao: 'Selecionar viagens realizadas', onClick: () => selecionar(idsRealizadas) })}
                      {card('Comissões', comissaoVinc, { acao: 'Selecionar viagens realizadas', onClick: () => selecionar(idsRealizadas), box: 'bg-green-50 border-green-100', labelCls: 'text-green-600', valCls: 'text-green-700' })}
                      {card('Despesas', gastosTotais, { box: 'bg-red-50 border-red-100', labelCls: 'text-red-600', valCls: 'text-red-700' })}
                      {card('Viagens', fretes.filter(f => freteContaComoReceitaRealizada(f)).length, { acao: 'Selecionar viagens realizadas', onClick: () => selecionar(idsRealizadas), box: 'bg-green-50 border-green-100', labelCls: 'text-green-700', valCls: 'text-green-800', raw: true })}
                    </div>
                  );
                })()}

                {/* PR4: seleção em massa por grupo — botões toggle (selecionam todos do grupo;
                    se o grupo já está todo selecionado, limpam só aquele grupo). Operam apenas
                    sobre os fretes carregados/visíveis. Sem botão "Limpar seleção" separado. */}
                {fretes.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 mb-3">
                    <span className="text-[10px] font-bold uppercase text-gray-400 mr-1">Seleção rápida:</span>
                    {idsVinculados.length > 0 && (() => {
                      const allSel = idsVinculados.every(id => selectedTripIds.includes(id));
                      return (
                        <button
                          onClick={() => setSelectedTripIds(prev => allSel
                            ? prev.filter(id => !idsVinculados.includes(id))
                            : [...new Set([...prev, ...idsVinculados])])}
                          className={`px-3 py-1.5 text-xs font-bold rounded-lg border transition-all active:scale-95 ${allSel ? 'bg-green-700 text-white border-green-700 hover:bg-green-800' : 'border-green-200 text-green-700 hover:bg-green-50'}`}
                        >
                          Selecionar viagens dos motoristas ({idsVinculados.length})
                        </button>
                      );
                    })()}
                    {idsAutonomos.length > 0 && (() => {
                      const allSel = idsAutonomos.every(id => selectedTripIds.includes(id));
                      return (
                        <button
                          onClick={() => setSelectedTripIds(prev => allSel
                            ? prev.filter(id => !idsAutonomos.includes(id))
                            : [...new Set([...prev, ...idsAutonomos])])}
                          className={`px-3 py-1.5 text-xs font-bold rounded-lg border transition-all active:scale-95 ${allSel ? 'bg-amber-500 text-white border-amber-500 hover:bg-amber-600' : 'border-amber-200 text-amber-600 hover:bg-amber-50'}`}
                        >
                          Selecionar viagens dos autônomos ({idsAutonomos.length})
                        </button>
                      );
                    })()}
                  </div>
                )}

                {/* PR6: itens por página (paginação por motorista). Reset de página tratado por useEffect. */}
                {fretes.length > 0 && (
                  <div className="flex items-center justify-end gap-2 mb-2">
                    <span className="text-[10px] font-bold uppercase text-gray-400">Mostrar por página:</span>
                    <select
                      value={pageSize}
                      onChange={e => setPageSize(Number(e.target.value))}
                      className="border border-gray-200 rounded-lg px-2 py-1 text-xs font-bold text-gray-600 outline-none focus:border-green-700 bg-white"
                    >
                      {[5, 10, 15, 20, 30, 50].map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </div>
                )}

                <div id="relatorios-lista-viagens" className="border rounded-2xl overflow-x-auto scroll-mt-4">
                  <table className="w-full min-w-[560px] text-left">
                    <thead className="bg-gray-50 text-[10px] font-bold uppercase text-gray-400 border-b">
                      <tr>
                        <th className="p-4 w-8"></th>
                        <th className="p-4">Motorista</th>
                        <th className="p-4 text-right">{(selectedMot !== 'todos' && motoristas.find(m => m.uid === selectedMot)?.empresaTipo === 'autonomo') ? 'Faturamento' : 'Frete Bruto'}</th>
                        <th className="p-4 text-right">{(selectedMot !== 'todos' && motoristas.find(m => m.uid === selectedMot)?.empresaTipo === 'autonomo') ? 'Resultado' : selectedMot === 'todos' ? 'Comissão / Resultado' : 'Comissão'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {(() => {
                        // PR4: separa a lista em duas seções (Vinculados / Autônomos), espelhando os PDFs.
                        // Cada seção só aparece se houver motorista com frete. A renderização de cada
                        // motorista/frete (renderGrupoMotorista) é a mesma de antes — sem redesign.
                        const visiveis = motoristas.filter(m => (selectedMot === 'todos' || m.uid === selectedMot) && fretes.some(f => f.motoristaUid === m.uid));
                        const motsVinc = visiveis.filter(m => m.empresaTipo !== 'autonomo');
                        const motsAuto = visiveis.filter(m => m.empresaTipo === 'autonomo');
                        // PR6: cabeçalho de grupo clicável (expandir/ocultar). Permanece sempre visível.
                        const sectionHeader = (titulo: string, aberto: boolean, onToggle: () => void, count: number) => (
                          <tr key={`sec-${titulo}`} className="bg-gray-50">
                            <td colSpan={4} className="p-0 border-y border-gray-200">
                              <button
                                type="button"
                                onClick={onToggle}
                                className="w-full flex items-center gap-2 px-4 py-2 text-[11px] font-black uppercase tracking-widest text-gray-500 hover:bg-gray-100 transition-colors"
                              >
                                {aberto ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                {titulo}
                                <span className="ml-1 text-gray-400 font-bold normal-case tracking-normal">({count})</span>
                              </button>
                            </td>
                          </tr>
                        );
                        // PR6: controles de paginação por motorista (só quando excede o tamanho de página).
                        const pageControls = (page: number, total: number, setPage: (n: number) => void, chave: string) => {
                          if (total <= pageSize) return null;
                          const totalPages = Math.max(1, Math.ceil(total / pageSize));
                          const cur = Math.min(page, totalPages);
                          return (
                            <tr key={`pg-${chave}`}>
                              <td colSpan={4} className="px-4 py-2 bg-gray-50/40">
                                <div className="flex items-center justify-end gap-2 text-xs font-bold text-gray-500">
                                  <button type="button" disabled={cur <= 1} onClick={() => setPage(cur - 1)} className="px-2 py-1 rounded border border-gray-200 disabled:opacity-40 hover:bg-white transition-colors">Anterior</button>
                                  <span>Página {cur} de {totalPages}</span>
                                  <button type="button" disabled={cur >= totalPages} onClick={() => setPage(cur + 1)} className="px-2 py-1 rounded border border-gray-200 disabled:opacity-40 hover:bg-white transition-colors">Próxima</button>
                                </div>
                              </td>
                            </tr>
                          );
                        };
                        const renderGrupoMotorista = (m: any) => {
                        const mFretes = fretes.filter(f => f.motoristaUid === m.uid);
                        if (mFretes.length === 0) return null;
                        const fretesCanceladosIds = idsCanceladosComGlobais(mFretes);
                        const total = mFretes.filter(f => freteContaComoReceitaRealizada(f)).reduce((s,f)=>s+f.valorFrete,0);
                        // PR3A + PR G/H: autônomo = Faturamento − Gastos (sem comissão).
                        // Gastos pela regra canônica de quem_pagou (totalGastosCanonico).
                        const isAut = m.empresaTipo === 'autonomo';
                        const mGastos = totalGastosCanonico([
                          ...despesas.filter(d => d.motoristaUid === m.uid && !estaVinculadoAFreteCancelado(d, fretesCanceladosIds)),
                          ...abastecimentos.filter(a => a.motoristaUid === m.uid && !estaVinculadoAFreteCancelado(a, fretesCanceladosIds)),
                          ...vales.filter(v => v.motoristaUid === m.uid && !estaVinculadoAFreteCancelado(v, fretesCanceladosIds)),
                        ], { isAutonomo: isAut });
                        const resultado = total - mGastos;
                        return (
                          <React.Fragment key={m.uid}>
                            <tr className="bg-gray-100/30">
                              <td className="p-4"></td>
                              <td className="p-4 flex items-center">
                                <div className="bg-green-100 p-1.5 rounded-lg mr-3">
                                  <User size={16} className="text-green-700" />
                                </div>
                                <span className="text-base font-black text-gray-800">{m.nomeCompleto}</span>
                                {isAut && <span className="ml-2 text-[9px] font-bold uppercase bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">Autônomo</span>}
                              </td>
                              <td className="p-4 text-right text-sm font-black text-gray-700">{formatCurrency(total)}</td>
                              <td className="p-4 text-right text-sm font-black">
                                {isAut ? (
                                  <div>
                                    <span className={resultado >= 0 ? 'text-green-600' : 'text-red-600'}>{formatCurrency(resultado)}</span>
                                    <p className="text-[9px] font-bold text-gray-400 uppercase">Resultado · Gastos {formatCurrency(mGastos)}</p>
                                  </div>
                                ) : (
                                  <span className="text-green-700">{formatCurrency(calcularComissaoCanonica(total, m.percentualComissao, m.empresaTipo, m.pagaComissao))}</span>
                                )}
                              </td>
                            </tr>
                            {mFretes.map(f => {
                              const kmInicial = f.km_inicial || 0;
                              const kmFinal = f.km_final || 0;
                              const distancia = kmFinal - kmInicial;
                              const litrosFrete = abastecimentos.filter(a => a.frete_id === f.id).reduce((acc, a) => acc + a.litros, 0);
                              const media = litrosFrete > 0 && distancia > 0 ? (distancia / litrosFrete).toFixed(2) : null;
                              const isSelected = selectedTripIds.includes(f.id);
                              const isExpanded = expandedTripId === f.id;

                              const fAbs = abastecimentos.filter(a => a.frete_id === f.id);
                              const fDesp = despesas.filter(d => d.frete_id === f.id);
                              const fVal = vales.filter(v => v.frete_id === f.id);

                              return (
                                <React.Fragment key={f.id}>
                                  <tr
                                    className={`border-b border-gray-50 transition-colors cursor-pointer ${isExpanded ? 'bg-green-50/50' : 'hover:bg-green-50/30'}`}
                                    onClick={() => setExpandedTripId(isExpanded ? null : f.id)}
                                  >
                                    <td className="pl-4 py-2" onClick={(e) => e.stopPropagation()}>
                                      <input
                                        type="checkbox"
                                        checked={isSelected}
                                        onChange={(e) => {
                                          e.stopPropagation();
                                          setSelectedTripIds(prev =>
                                            prev.includes(f.id) ? prev.filter(id => id !== f.id) : [...prev, f.id]
                                          );
                                        }}
                                        className="w-4 h-4 rounded border-gray-300 text-green-700 cursor-pointer"
                                      />
                                    </td>
                                    <td colSpan={3} className="pr-4 py-2">
                                      <div className="flex items-center justify-between">
                                        <div className="flex items-center text-xs font-bold text-gray-600 min-w-0">
                                          <span className="w-10 text-gray-400">{format(new Date(f.data), 'dd/MM')}</span>
                                          <Truck size={12} className="mx-2 text-green-500 flex-shrink-0" />
                                          <span className="truncate">{f.origem}</span>
                                          <span className="mx-2 text-gray-300 flex-shrink-0">➔</span>
                                          <span className="truncate">{f.destino}</span>
                                        </div>
                                        <div className="flex items-center gap-3 text-[10px] font-bold flex-shrink-0">
                                          <span className="text-gray-400">INI: <span className="text-gray-600">{kmInicial > 0 ? kmInicial.toLocaleString() : '-'}</span></span>
                                          <span className="text-gray-400">FIM: <span className="text-gray-600">{kmFinal > 0 ? kmFinal.toLocaleString() : '-'}</span></span>
                                          <span className="text-gray-400">DIST: <span className="text-green-700">{distancia > 0 ? `${distancia.toLocaleString()} KM` : '-'}</span></span>
                                          <span className="text-gray-400">MÉD: <span className="text-green-600">{media ? `${media} KM/L` : '-'}</span></span>
                                          <span className="text-gray-800 ml-1">{formatCurrency(f.valorFrete)}</span>
                                        </div>
                                      </div>
                                    </td>
                                  </tr>
                                  {isExpanded && (
                                    <tr>
                                      <td colSpan={4} className="bg-green-50/30 px-6 py-4">
                                        <div className="grid grid-cols-2 md:grid-cols-5 gap-2 mb-4">
                                          <div className="bg-white p-2.5 rounded-lg border border-gray-100">
                                            <p className="text-[9px] font-bold text-gray-400 uppercase mb-0.5">Data</p>
                                            <p className="text-sm font-bold text-gray-800">{format(new Date(f.data), 'dd/MM/yyyy')}</p>
                                          </div>
                                          <div className="bg-white p-2.5 rounded-lg border border-gray-100">
                                            <p className="text-[9px] font-bold text-gray-400 uppercase mb-0.5">Placa</p>
                                            <p className="text-sm font-bold text-gray-800">{f.placa || '-'}</p>
                                          </div>
                                          <div className="bg-white p-2.5 rounded-lg border border-gray-100">
                                            <p className="text-[9px] font-bold text-gray-400 uppercase mb-0.5">Valor Frete</p>
                                            <p className="text-sm font-bold text-green-700">{formatCurrency(f.valorFrete)}</p>
                                          </div>
                                          <div className="bg-white p-2.5 rounded-lg border border-gray-100">
                                            <p className="text-[9px] font-bold text-gray-400 uppercase mb-0.5">Status</p>
                                            <p className="text-sm font-bold text-gray-800">{f.status ? f.status.toUpperCase() : '-'}</p>
                                          </div>
                                          <div className="bg-white p-2.5 rounded-lg border border-gray-100">
                                            <p className="text-[9px] font-bold text-gray-400 uppercase mb-0.5">Quem Recebeu</p>
                                            <p className="text-sm font-bold text-gray-800">{f.quemRecebeu === 'proprietario' ? 'Proprietário' : f.quemRecebeu === 'motorista' ? 'Motorista' : '-'}</p>
                                          </div>
                                        </div>
                                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
                                          <div className="bg-white p-2.5 rounded-lg border border-gray-100">
                                            <p className="text-[9px] font-bold text-gray-400 uppercase mb-0.5">KM Inicial</p>
                                            <p className="text-sm font-bold text-gray-800">{kmInicial > 0 ? kmInicial.toLocaleString() : '-'}</p>
                                          </div>
                                          <div className="bg-white p-2.5 rounded-lg border border-gray-100">
                                            <p className="text-[9px] font-bold text-gray-400 uppercase mb-0.5">KM Final</p>
                                            <p className="text-sm font-bold text-gray-800">{kmFinal > 0 ? kmFinal.toLocaleString() : '-'}</p>
                                          </div>
                                          <div className="bg-white p-2.5 rounded-lg border border-gray-100">
                                            <p className="text-[9px] font-bold text-gray-400 uppercase mb-0.5">Distância</p>
                                            <p className="text-sm font-bold text-green-700">{distancia > 0 ? `${distancia.toLocaleString()} KM` : '-'}</p>
                                          </div>
                                          <div className="bg-white p-2.5 rounded-lg border border-gray-100">
                                            <p className="text-[9px] font-bold text-gray-400 uppercase mb-0.5">Média Consumo</p>
                                            <p className="text-sm font-bold text-green-600">{media ? `${media} KM/L` : '-'}</p>
                                          </div>
                                        </div>

                                        {fAbs.length === 0 && fDesp.length === 0 && fVal.length === 0 ? (
                                          <p className="text-xs text-gray-400 text-center py-2">Nenhum lançamento neste frete.</p>
                                        ) : (
                                          <div className="space-y-3">
                                            {fAbs.length > 0 && (
                                              <div>
                                                <p className="text-[9px] font-bold text-green-700 uppercase mb-1.5 flex items-center gap-1">⛽ Abastecimentos</p>
                                                {fAbs.map((a, i) => (
                                                  <div key={`a-${i}`} className="flex justify-between items-center text-xs bg-white rounded px-3 py-1.5 border border-green-100 mb-1">
                                                    <span className="text-gray-700">{a.posto} <span className="text-gray-400">({a.litros}L{a.arlaLitros ? ` + ARLA ${a.arlaLitros}L` : ''})</span></span>
                                                    <span className="font-bold text-gray-800">{formatCurrency(a.valorTotal)}</span>
                                                  </div>
                                                ))}
                                              </div>
                                            )}
                                            {fDesp.length > 0 && (
                                              <div>
                                                <p className="text-[9px] font-bold text-red-500 uppercase mb-1.5 flex items-center gap-1">📋 Despesas</p>
                                                {fDesp.map((d, i) => (
                                                  <div key={`d-${i}`} className="flex justify-between items-center text-xs bg-white rounded px-3 py-1.5 border border-red-100 mb-1">
                                                    <span className="text-gray-700">{d.descricao || 'Despesa'}</span>
                                                    <span className="font-bold text-gray-800">{formatCurrency(d.valor)}</span>
                                                  </div>
                                                ))}
                                              </div>
                                            )}
                                            {fVal.length > 0 && (
                                              <div>
                                                <p className="text-[9px] font-bold text-orange-500 uppercase mb-1.5 flex items-center gap-1">💰 Vales</p>
                                                {fVal.map((v, i) => (
                                                  <div key={`v-${i}`} className="flex justify-between items-center text-xs bg-white rounded px-3 py-1.5 border border-orange-100 mb-1">
                                                    <span className="text-gray-700">Vale</span>
                                                    <span className="font-bold text-orange-700">{formatCurrency(v.valor)}</span>
                                                  </div>
                                                ))}
                                              </div>
                                            )}
                                          </div>
                                        )}

                                        <div className="flex justify-center mt-4">
                                          <button
                                            type="button"
                                            disabled={isGenerating || loadingData || !!erro || !!erroPeriodo}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              generatePDFSelected([f.id]);
                                            }}
                                            className="flex items-center gap-1.5 px-4 py-2 bg-green-700 text-white rounded-lg font-bold text-xs hover:bg-green-800 transition-all active:scale-95 shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
                                          >
                                            <Download size={14} /> Gerar Relatório de Frete
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  )}
                                </React.Fragment>
                              );
                            })}
                          </React.Fragment>
                        );
                        };
                        // PR6: paginação POR MOTORISTA (mantém os fretes de cada motorista juntos).
                        const totalPagesVinc = Math.max(1, Math.ceil(motsVinc.length / pageSize));
                        const totalPagesAuto = Math.max(1, Math.ceil(motsAuto.length / pageSize));
                        const curVinc = Math.min(pageVinc, totalPagesVinc);
                        const curAuto = Math.min(pageAuto, totalPagesAuto);
                        const motsVincPag = motsVinc.slice((curVinc - 1) * pageSize, curVinc * pageSize);
                        const motsAutoPag = motsAuto.slice((curAuto - 1) * pageSize, curAuto * pageSize);
                        return (
                          <>
                            {motsVinc.length > 0 && sectionHeader('MOTORISTAS VINCULADOS', vincAberto, () => setVincAberto(v => !v), motsVinc.length)}
                            {vincAberto && motsVincPag.map(renderGrupoMotorista)}
                            {vincAberto && pageControls(curVinc, motsVinc.length, setPageVinc, 'vinc')}
                            {motsAuto.length > 0 && sectionHeader('MOTORISTAS AUTÔNOMOS', autoAberto, () => setAutoAberto(v => !v), motsAuto.length)}
                            {autoAberto && motsAutoPag.map(renderGrupoMotorista)}
                            {autoAberto && pageControls(curAuto, motsAuto.length, setPageAuto, 'auto')}
                            {fretes.length === 0 && (
                              <tr>
                                <td colSpan={4} className="p-6 text-center text-gray-400 text-sm">Nenhum frete encontrado neste período. Selecione outro período nos parâmetros do relatório.</td>
                              </tr>
                            )}
                          </>
                        );
                      })()}
                    </tbody>
                  </table>
                </div>

                {selectedTripIds.length > 0 && (
                  <div className="flex justify-center mt-4">
                    <button
                      type="button"
                      onClick={() => generatePDFSelected()}
                      disabled={isGenerating || loadingData || !!erro || !!erroPeriodo}
                      className={`flex items-center gap-2 px-6 py-3 rounded-xl font-bold shadow-lg transition-all active:scale-95 ${
                        isGenerating
                          ? 'bg-gray-100 text-gray-400 cursor-not-allowed shadow-none'
                          : 'bg-green-700 text-white hover:bg-green-800 shadow-green-100'
                      }`}
                    >
                      {isGenerating ? (
                        <>
                          <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent"></div>
                          Processando...
                        </>
                      ) : (
                        <>
                          <Download size={18} /> Gerar relatórios selecionados ({selectedTripIds.length})
                        </>
                      )}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
