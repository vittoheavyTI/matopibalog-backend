import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, CalendarClock, Calculator, FileText, Landmark,
  Percent, Save, ShieldCheck,
} from 'lucide-react';
import api from '../api';
import { formatCurrency } from '../utils';
import { usePermissions } from '../hooks/usePermissions';
import { CartaoAncora, CartaoMetrica, SecaoGrafico } from '../components/FinanceiroMetricas';

// Preparo para a Reforma Tributária do Consumo (jan/2027): perfil fiscal da
// empresa, parâmetros por vigência, simulador de impacto no frete,
// calendário da transição e destaque CBS/IBS preparado nos documentos.
// Estimativas rotuladas; nenhuma emissão fiscal acontece nesta tela
// (gate de homologação/contador). Fontes: docs/REFORMA_TRIBUTARIA_2027.md.

const REGIME_ROTULOS: Record<string, string> = {
  nao_definido: 'Não definido (definir com o contador)',
  simples_nacional: 'Simples Nacional (CBS/IBS no DAS)',
  simples_hibrido: 'Simples Nacional híbrido (CBS/IBS pelo regime regular)',
  lucro_presumido: 'Lucro Presumido',
  lucro_real: 'Lucro Real',
  mei: 'MEI',
};

const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];

type CampoNumero = { chave: string; rotulo: string; ajuda: string };

const CAMPOS_PARAMETROS: CampoNumero[] = [
  { chave: 'cbsReferencia2027', rotulo: 'Alíquota de referência da CBS 2027 (%)', ajuda: 'TCU calculou 11,3%; fixação pelo Senado pendente. Em 2027–2028 cobra-se a referência menos 0,1 p.p.' },
  { chave: 'ibsEstadualReferencia2029', rotulo: 'IBS estadual de referência 2029+ (%)', ajuda: 'Depende de cálculo TCU/Senado e da alíquota do destino. Deixe vazio até a regulamentação.' },
  { chave: 'ibsMunicipalReferencia2029', rotulo: 'IBS municipal de referência 2029+ (%)', ajuda: 'Idem: alíquota do município de destino da entrega.' },
  { chave: 'aliquotaPisCofinsAtual', rotulo: 'PIS/Cofins atual sobre o frete (%)', ajuda: 'Ex.: 3,65 no cumulativo (presumido) ou 9,25 no não cumulativo. Extinto em jan/2027.' },
  { chave: 'aliquotaIcmsFrete', rotulo: 'ICMS atual do frete (%)', ajuda: 'Transporte intermunicipal/interestadual. Reduz de 2029 a 2032 e extingue em 2033.' },
  { chave: 'aliquotaIssFrete', rotulo: 'ISS atual do frete (%)', ajuda: 'Transporte intramunicipal, se aplicável. Mesma transição do ICMS.' },
  { chave: 'percentualCustosCreditaveis', rotulo: 'Custos creditáveis estimados (%)', ajuda: 'Parcela dos custos informados no simulador que gera crédito CBS/IBS no regime regular.' },
  { chave: 'creditoPresumidoAutonomoCbs', rotulo: 'Crédito presumido autônomo — CBS (%)', ajuda: 'Art. 169 da LC 214/2025; percentual anual por ato MF/CGIBS até setembro.' },
  { chave: 'creditoPresumidoAutonomoIbs', rotulo: 'Crédito presumido autônomo — IBS (%)', ajuda: 'Idem, parcela do IBS.' },
];

const numeroTexto = (v: any) => (v == null ? '' : String(v).replace('.', ','));
const textoNumero = (v: string) => {
  const bruto = v.trim();
  if (bruto === '') return null;
  // Com vírgula, ponto é milhar (1.500,25). Sem vírgula, ponto é decimal
  // (11.3 = 11,3) — antes "11.3" virava 113.
  const t = bruto.includes(',') ? bruto.replace(/\./g, '').replace(',', '.') : bruto;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};
const pctTexto = (v: any) => (v == null ? 'a regulamentar' : `${Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`);
const dataTexto = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('pt-BR');

const classeInput = 'w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 outline-none focus:border-green-600 focus:ring-2 focus:ring-green-600/30 disabled:bg-gray-50 disabled:text-gray-400';
const classeRotulo = 'mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500';

export const ReformaTributaria: React.FC = () => {
  const { canAny } = usePermissions();
  const podeGerenciar = canAny('finance.tax.manage', 'company.settings.manage');
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [dados, setDados] = useState<any>(null);
  const [perfil, setPerfil] = useState<any>({});
  const [parametros, setParametros] = useState<any>({});
  const [sim, setSim] = useState({ ano: '2027', valorFrete: '', custosCreditaveis: '', valorAutonomo: '', creditoCombustivelManual: '', margemAtualPct: '' });
  const [resultado, setResultado] = useState<any>(null);
  const [destaque, setDestaque] = useState<any>(null);
  const [docTipo, setDocTipo] = useState('CT-e');

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro(null);
    try {
      const { data } = await api.get('/fiscal/reforma-tributaria');
      setDados(data);
      setPerfil(data.perfil || {});
      setParametros(data.parametros || {});
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível carregar o preparo tributário. Tente novamente.');
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => { carregar(); }, [carregar]);

  const proximoMarco = useMemo(
    () => (dados?.calendario || []).find((i: any) => i.status !== 'passado'),
    [dados],
  );
  const faseAtual = useMemo(() => {
    const hoje = new Date().toISOString().slice(0, 10);
    return (dados?.fases || []).find((f: any) => hoje >= f.vigenciaInicio && (!f.vigenciaFim || hoje <= f.vigenciaFim));
  }, [dados]);

  const irPara = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const salvar = async () => {
    setSalvando(true);
    setFeedback(null);
    setErro(null);
    try {
      const parametrosNumericos: Record<string, any> = { ...parametros };
      for (const campo of CAMPOS_PARAMETROS) {
        parametrosNumericos[campo.chave] = typeof parametros[campo.chave] === 'string'
          ? textoNumero(parametros[campo.chave])
          : parametros[campo.chave] ?? null;
      }
      const { data } = await api.put('/fiscal/reforma-tributaria', { perfil, parametros: parametrosNumericos });
      setPerfil(data.perfil);
      setParametros(data.parametros);
      setDados((d: any) => ({ ...d, available: true, updatedAt: data.updatedAt }));
      setFeedback('Perfil fiscal e parâmetros salvos. Administradores foram notificados e a alteração ficou registrada em auditoria.');
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível salvar. Confira os campos e tente novamente.');
    } finally {
      setSalvando(false);
    }
  };

  const simular = async () => {
    setErro(null);
    try {
      const { data } = await api.post('/fiscal/reforma-tributaria/simular', {
        ano: Number(sim.ano),
        valorFrete: textoNumero(sim.valorFrete),
        custosCreditaveis: textoNumero(sim.custosCreditaveis),
        valorAutonomo: textoNumero(sim.valorAutonomo),
        creditoCombustivelManual: textoNumero(sim.creditoCombustivelManual),
        margemAtualPct: textoNumero(sim.margemAtualPct),
      });
      setResultado(data);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível simular. Confira os valores informados.');
    }
  };

  const prepararDestaque = async () => {
    setErro(null);
    try {
      const { data } = await api.post('/fiscal/reforma-tributaria/destaque-documento', {
        tipo: docTipo,
        ano: Number(sim.ano),
        valorOperacao: textoNumero(sim.valorFrete),
      });
      setDestaque(data);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível preparar o destaque. Informe o valor do frete no simulador.');
    }
  };

  if (carregando) {
    return <div className="p-8 text-center text-sm text-gray-500">Carregando tributação da empresa…</div>;
  }

  return (
    <div className="space-y-4 animate-fade-in">
      <div className="flex items-center space-x-3 bg-white p-4 rounded-xl shadow-sm border border-gray-100">
        <div className="bg-gray-800 p-2 rounded-lg text-white"><Landmark size={24} /></div>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-gray-800">Tributação</h1>
          <p className="text-sm text-gray-500">
            Tributação da empresa selecionada — preparo para a reforma tributária de jan/2027: CBS substitui PIS/Cofins, IBS entra em 0,1% e ICMS/ISS descem de 2029 a 2032.
            Estimativas para precificação — apuração e emissão seguem com o contador e o emissor fiscal.
          </p>
        </div>
      </div>

      {erro && (
        <div role="alert" className="flex items-start gap-2 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <span className="flex-1">{erro}</span>
          <button type="button" onClick={carregar} className="font-bold underline">Recarregar</button>
        </div>
      )}
      {feedback && (
        <div role="status" className="rounded-2xl border border-green-200 bg-green-50 p-4 text-sm font-semibold text-green-800">{feedback}</div>
      )}
      {dados && dados.available === false && (
        <div className="flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <span>Configuração aguardando a migration 096 em produção: você já pode consultar fases, calendário e simular com os parâmetros padrão; salvar o perfil fica liberado após a migration.</span>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <CartaoAncora label="Fase atual da transição" valor={faseAtual?.rotulo || '—'}
          badge={faseAtual?.recolhimento === 'regular' ? 'recolhimento regular' : 'ano de teste'}
          acao="Ver calendário da transição" Icon={CalendarClock} onClick={() => irPara('calendario-tributario')} />
        <CartaoMetrica label="CBS em 2027 (estimativa)" valor={pctTexto(parametros.cbsReferencia2027 == null ? null : Math.max(0, parametros.cbsReferencia2027 - 0.1))}
          sub={`Referência ${pctTexto(parametros.cbsReferencia2027)} menos 0,1 p.p. · IBS 0,05% + 0,05%`}
          acao="Ajustar parâmetros" Icon={Percent} onClick={() => irPara('parametros-tributarios')} />
        <CartaoMetrica label="Próximo marco" valor={proximoMarco ? dataTexto(proximoMarco.data) : '—'}
          sub={proximoMarco?.titulo || 'Sem marcos futuros'} alerta={proximoMarco?.status === 'proximo'}
          destaque={proximoMarco?.status === 'proximo'}
          acao="Ver o que fazer" Icon={AlertTriangle} onClick={() => irPara('calendario-tributario')} />
        <CartaoMetrica label="Perfil fiscal" valor={REGIME_ROTULOS[perfil.regime] || 'Não definido'}
          sub={[perfil.cnaePrincipal, perfil.uf, perfil.municipio].filter(Boolean).join(' · ') || 'Regime, CNAE e UF ainda não informados'}
          acao="Completar perfil da empresa" Icon={ShieldCheck} onClick={() => irPara('perfil-fiscal')} />
      </div>

      <div id="perfil-fiscal" className="scroll-mt-4">
        <SecaoGrafico titulo="Perfil fiscal da empresa">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label htmlFor="perfil-regime" className={classeRotulo}>Regime tributário</label>
              <select id="perfil-regime" className={classeInput} disabled={!podeGerenciar}
                value={perfil.regime || 'nao_definido'}
                onChange={(e) => setPerfil({ ...perfil, regime: e.target.value })}>
                {Object.entries(REGIME_ROTULOS).map(([valor, rotulo]) => (
                  <option key={valor} value={valor}>{rotulo}</option>
                ))}
              </select>
              <p className="mt-1 text-xs text-gray-400">A escolha Simples puro x híbrido para 2027 tinha prazo em out/2026; registre aqui a decisão tomada com o contador.</p>
            </div>
            <div>
              <label htmlFor="perfil-cnae" className={classeRotulo}>CNAE principal</label>
              <input id="perfil-cnae" className={classeInput} disabled={!podeGerenciar} placeholder="4930-2/02"
                value={perfil.cnaePrincipal || ''} onChange={(e) => setPerfil({ ...perfil, cnaePrincipal: e.target.value })} />
            </div>
            <div>
              <label htmlFor="perfil-uf" className={classeRotulo}>UF da empresa</label>
              <select id="perfil-uf" className={classeInput} disabled={!podeGerenciar}
                value={perfil.uf || ''} onChange={(e) => setPerfil({ ...perfil, uf: e.target.value || null })}>
                <option value="">Selecione</option>
                {UFS.map((uf) => <option key={uf} value={uf}>{uf}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="perfil-municipio" className={classeRotulo}>Município</label>
              <input id="perfil-municipio" className={classeInput} disabled={!podeGerenciar}
                value={perfil.municipio || ''} onChange={(e) => setPerfil({ ...perfil, municipio: e.target.value })} />
            </div>
            <div>
              <label htmlFor="perfil-ie" className={classeRotulo}>Inscrição estadual</label>
              <input id="perfil-ie" className={classeInput} disabled={!podeGerenciar}
                value={perfil.inscricaoEstadual || ''} onChange={(e) => setPerfil({ ...perfil, inscricaoEstadual: e.target.value })} />
            </div>
            <div>
              <label htmlFor="perfil-contador" className={classeRotulo}>Contador responsável</label>
              <input id="perfil-contador" className={classeInput} disabled={!podeGerenciar}
                value={perfil.contadorResponsavel || ''} onChange={(e) => setPerfil({ ...perfil, contadorResponsavel: e.target.value })} />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-4 text-sm text-gray-700">
            {([['emiteCte', 'Emite CT-e'], ['emiteMdfe', 'Emite MDF-e'], ['emiteNfe', 'Emite NF-e']] as const).map(([chave, rotulo]) => (
              <label key={chave} className="inline-flex items-center gap-2">
                <input type="checkbox" disabled={!podeGerenciar} checked={perfil[chave] === true}
                  onChange={(e) => setPerfil({ ...perfil, [chave]: e.target.checked })} />
                {rotulo}
              </label>
            ))}
          </div>
        </SecaoGrafico>
      </div>

      <div id="parametros-tributarios" className="scroll-mt-4">
        <SecaoGrafico titulo="Parâmetros tributários por vigência (editáveis com o contador)">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {CAMPOS_PARAMETROS.map((campo) => (
              <div key={campo.chave}>
                <label htmlFor={`param-${campo.chave}`} className={classeRotulo}>{campo.rotulo}</label>
                <input id={`param-${campo.chave}`} inputMode="decimal" className={classeInput} disabled={!podeGerenciar}
                  value={typeof parametros[campo.chave] === 'string' ? parametros[campo.chave] : numeroTexto(parametros[campo.chave])}
                  onChange={(e) => setParametros({ ...parametros, [campo.chave]: e.target.value })} />
                <p className="mt-1 text-xs text-gray-400">{campo.ajuda}</p>
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-4 text-sm text-gray-700">
            <label className="inline-flex items-center gap-2">
              <input type="checkbox" disabled={!podeGerenciar} checked={parametros.splitPaymentAtivo === true}
                onChange={(e) => setParametros({ ...parametros, splitPaymentAtivo: e.target.checked })} />
              Split payment ativo (tributo segregado no pagamento)
            </label>
            <label className="inline-flex items-center gap-2">
              <input type="checkbox" disabled={!podeGerenciar} checked={parametros.destaqueDocumentosAtivo === true}
                onChange={(e) => setParametros({ ...parametros, destaqueDocumentosAtivo: e.target.checked })} />
              Destaque CBS/IBS ativo nos documentos (preparo; emissão segue no emissor)
            </label>
          </div>
          {parametros.cbsReferenciaFonte && (
            <p className="mt-3 text-xs text-gray-400">Fonte da referência CBS: {parametros.cbsReferenciaFonte}.</p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" onClick={salvar} disabled={!podeGerenciar || salvando}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-4 py-2 text-sm font-bold text-white transition hover:bg-green-800 disabled:cursor-not-allowed disabled:bg-gray-300">
              <Save size={16} /> {salvando ? 'Salvando…' : 'Salvar perfil e parâmetros'}
            </button>
            {!podeGerenciar && <span className="text-xs text-gray-400">Somente leitura: salvar exige a permissão de gerenciar parâmetros tributários.</span>}
            {dados?.updatedAt && <span className="text-xs text-gray-400">Última atualização: {new Date(dados.updatedAt).toLocaleString('pt-BR')}</span>}
          </div>
        </SecaoGrafico>
      </div>

      <div id="simulador-frete" className="scroll-mt-4">
        <SecaoGrafico titulo="Simulador de impacto no frete e na margem (estimativa)">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label htmlFor="sim-ano" className={classeRotulo}>Ano da vigência</label>
              <select id="sim-ano" className={classeInput} value={sim.ano} onChange={(e) => setSim({ ...sim, ano: e.target.value })}>
                {[2026, 2027, 2028, 2029, 2030, 2031, 2032, 2033].map((ano) => <option key={ano} value={ano}>{ano}</option>)}
              </select>
            </div>
            {([
              ['valorFrete', 'Valor do frete (R$)', 'Base da simulação, sem os tributos destacados.'],
              ['custosCreditaveis', 'Custos creditáveis do frete (R$)', 'Manutenção, pedágio, serviços etc. com documento fiscal. Combustível entra no campo próprio.'],
              ['valorAutonomo', 'Pago a transportador autônomo (R$)', 'Gera crédito presumido no regime regular (art. 169), se parametrizado.'],
              ['creditoCombustivelManual', 'Crédito de combustível estimado (R$)', 'Monofásico por quantidade: use o valor da nota do fornecedor, não percentual do preço.'],
              ['margemAtualPct', 'Margem atual do frete (%)', 'Opcional: estima a margem após a nova carga.'],
            ] as const).map(([chave, rotulo, ajuda]) => (
              <div key={chave}>
                <label htmlFor={`sim-${chave}`} className={classeRotulo}>{rotulo}</label>
                <input id={`sim-${chave}`} inputMode="decimal" className={classeInput}
                  value={sim[chave]} onChange={(e) => setSim({ ...sim, [chave]: e.target.value })} />
                <p className="mt-1 text-xs text-gray-400">{ajuda}</p>
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" onClick={simular}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-4 py-2 text-sm font-bold text-white transition hover:bg-green-800">
              <Calculator size={16} /> Simular impacto
            </button>
            <div className="inline-flex items-center gap-2">
              <label htmlFor="doc-tipo" className="text-xs font-semibold uppercase tracking-wide text-gray-500">Documento</label>
              <select id="doc-tipo" className={classeInput} value={docTipo} onChange={(e) => setDocTipo(e.target.value)}>
                {['CT-e', 'CT-e OS', 'MDF-e', 'NF-e', 'NFS-e'].map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <button type="button" onClick={prepararDestaque}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-green-700 px-4 py-2 text-sm font-bold text-green-800 transition hover:bg-green-50">
                <FileText size={16} /> Preparar destaque CBS/IBS
              </button>
            </div>
          </div>

          {resultado && (
            <div className="mt-4 rounded-2xl border border-gray-100 bg-gray-50 p-4">
              <p className="text-sm font-bold text-gray-800">
                Estimativa {resultado.ano} — {resultado.fase.rotulo} · frete de {formatCurrency(resultado.valorFrete)}
              </p>
              <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-sm">
                <div><dt className="text-gray-500">CBS ({pctTexto(resultado.aliquotas.cbs)})</dt><dd className="font-bold text-gray-900">{resultado.debitos.cbs == null ? 'no DAS / a regulamentar' : formatCurrency(resultado.debitos.cbs)}</dd></div>
                <div><dt className="text-gray-500">IBS estadual + municipal</dt><dd className="font-bold text-gray-900">{resultado.debitos.ibsEstadual == null ? 'no DAS / a regulamentar' : formatCurrency((resultado.debitos.ibsEstadual || 0) + (resultado.debitos.ibsMunicipal || 0))}</dd></div>
                <div><dt className="text-gray-500">ICMS/ISS residual (fator {resultado.aliquotas.icmsIssFator})</dt><dd className="font-bold text-gray-900">{resultado.debitos.icmsIssResidual == null ? 'informe a alíquota atual' : formatCurrency(resultado.debitos.icmsIssResidual)}</dd></div>
                <div><dt className="text-gray-500">Créditos estimados</dt><dd className="font-bold text-green-700">{formatCurrency(resultado.creditos.total)}</dd></div>
                <div><dt className="text-gray-500">Carga atual estimada</dt><dd className="font-bold text-gray-900">{resultado.cargaAtualEstimada == null ? 'informe PIS/Cofins e ICMS/ISS' : formatCurrency(resultado.cargaAtualEstimada)}</dd></div>
                <div><dt className="text-gray-500">Carga nova líquida estimada</dt><dd className="font-bold text-gray-900">{resultado.cargaNovaLiquidaEstimada == null ? '—' : formatCurrency(resultado.cargaNovaLiquidaEstimada)}</dd></div>
                <div><dt className="text-gray-500">Diferença estimada</dt><dd className={`font-bold ${resultado.diferencaEstimada > 0 ? 'text-red-600' : 'text-green-700'}`}>{resultado.diferencaEstimada == null ? '—' : formatCurrency(resultado.diferencaEstimada)}</dd></div>
                <div><dt className="text-gray-500">Preço para manter o líquido</dt><dd className="font-bold text-gray-900">{resultado.precoSugeridoManterLiquido == null ? '—' : formatCurrency(resultado.precoSugeridoManterLiquido)}</dd></div>
                <div><dt className="text-gray-500">Margem estimada</dt><dd className="font-bold text-gray-900">{resultado.margemNovaEstimadaPct == null ? 'informe a margem atual' : `${resultado.margemNovaEstimadaPct.toLocaleString('pt-BR')}%`}</dd></div>
              </dl>
              <p className="mt-3 text-xs text-gray-500">{resultado.splitPayment}</p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-amber-800">
                {resultado.avisos.map((aviso: string) => <li key={aviso}>{aviso}</li>)}
              </ul>
            </div>
          )}

          {destaque && (
            <div className="mt-4 rounded-2xl border border-gray-100 bg-white p-4">
              <p className="text-sm font-bold text-gray-800">
                Destaque preparado — {destaque.documento} {destaque.ano} · operação de {formatCurrency(destaque.valorOperacao)}
              </p>
              <dl className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                <div><dt className="text-gray-500">CBS ({pctTexto(destaque.cbs.aliquota)})</dt><dd className="font-bold text-gray-900">{destaque.cbs.valor == null ? 'a regulamentar' : formatCurrency(destaque.cbs.valor)}</dd></div>
                <div><dt className="text-gray-500">IBS estadual ({pctTexto(destaque.ibsEstadual.aliquota)})</dt><dd className="font-bold text-gray-900">{destaque.ibsEstadual.valor == null ? 'a regulamentar' : formatCurrency(destaque.ibsEstadual.valor)}</dd></div>
                <div><dt className="text-gray-500">IBS municipal ({pctTexto(destaque.ibsMunicipal.aliquota)})</dt><dd className="font-bold text-gray-900">{destaque.ibsMunicipal.valor == null ? 'a regulamentar' : formatCurrency(destaque.ibsMunicipal.valor)}</dd></div>
              </dl>
              <p className="mt-3 text-xs text-gray-500">Local da operação: {destaque.localOperacao}.</p>
              <p className="mt-1 text-xs font-semibold text-amber-800">{destaque.aviso}</p>
            </div>
          )}
        </SecaoGrafico>
      </div>

      <div id="calendario-tributario" className="scroll-mt-4">
        <SecaoGrafico titulo="Calendário e alertas da transição">
          <ol className="space-y-3">
            {(dados?.calendario || []).map((item: any) => (
              <li key={item.data + item.titulo} className="flex gap-3 rounded-2xl border border-gray-100 p-3">
                <span className={`mt-0.5 inline-flex h-fit shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${item.status === 'passado' ? 'bg-gray-100 text-gray-500' : item.status === 'proximo' ? 'bg-amber-100 text-amber-900' : 'bg-green-50 text-green-800'}`}>
                  {dataTexto(item.data)}
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-800">{item.titulo}</p>
                  <p className="text-xs text-gray-500">{item.acao}</p>
                  <p className="text-xs text-gray-400">Fonte: {item.fonte}{item.status === 'proximo' ? ` · em ${item.diasRestantes} dia(s)` : ''}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-3 text-xs text-gray-400">
            Transporte de carga não tem alíquota reduzida geral de CBS/IBS; o local da operação é a entrega ao
            destinatário (IBS do destino). Créditos amplos no regime regular, combustível monofásico por
            quantidade e crédito presumido do autônomo mudam a conta do frete — detalhes e fontes oficiais no
            documento da macrofrente (docs/REFORMA_TRIBUTARIA_2027.md).
          </p>
        </SecaoGrafico>
      </div>
    </div>
  );
};
