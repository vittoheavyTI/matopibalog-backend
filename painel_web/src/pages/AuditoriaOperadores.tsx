import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, Download, FileText, RotateCcw, AlertTriangle, ChevronLeft, ChevronRight } from 'lucide-react';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';
import { ResumoCard } from '../components/ResumoCard';
import {
  CardParametros, CampoParametro, OpcoesParametro,
  BotaoPrimarioParametro, BotaoSecundarioParametro, classeCampoParametro,
} from '../components/CardParametros';
import { gerarPdfAuditoriaOperadores, formatarQuandoAuditoria } from '../utils/auditoriaOperadoresPdf';
import { Link, useLocation } from 'react-router-dom';
import { empresaDoDeepLink } from '../utils/empresaDeepLink';

// Relatórios → Auditoria de Operadores (Lote 2, 2026-12-14).
// Quem fez o quê, quando, com motivo/resultado/IP — permissão audit.view
// (Administrador/Gestor/gerentes; gerente só módulos operacionais, recorte
// no backend). Super-admin escolhe a empresa ou Todas as empresas
// (2026-12-14, mesmo escopo do Centro de Relatórios); cliente só a dele,
// sem seletor. PDF padronizado + CSV (BOM).

const POR_PAGINA = 25;
const TETO_EXPORTACAO = 500;

const MODULOS = [
  '', 'fretes', 'despesas', 'abastecimentos', 'vales', 'fleet',
  'operation-campaigns', 'dispatch', 'operacional', 'rede-parceiros',
  'shipper-inbox', 'admin', 'configuracoes', 'relatorios', 'notificacoes',
];
const ROTULO_MODULO: Record<string, string> = {
  '': 'Todos os módulos', fretes: 'Fretes', despesas: 'Despesas',
  abastecimentos: 'Abastecimentos', vales: 'Vales', fleet: 'Frota',
  'operation-campaigns': 'Campanhas', dispatch: 'Dispatch',
  operacional: 'Estrutura operacional', 'rede-parceiros': 'Rede de parceiros',
  'shipper-inbox': 'Solicitações de embarcadores', admin: 'Administração',
  configuracoes: 'Configurações', relatorios: 'Relatórios', notificacoes: 'Notificações',
};

function hojeMenos(dias: number): string {
  const d = new Date();
  d.setDate(d.getDate() - dias);
  return d.toISOString().split('T')[0];
}

export const AuditoriaOperadores: React.FC = () => {
  const { user } = useAuth();
  const isSuperAdmin = user?.is_super_admin === true;
  const location = useLocation();
  const empresaTravadaId = empresaDoDeepLink(location.search, isSuperAdmin);

  const [empresas, setEmpresas] = useState<any[]>([]);
  const [empresaId, setEmpresaId] = useState<string>(() => empresaTravadaId || 'todas');
  const [de, setDe] = useState<string>(hojeMenos(30));
  const [ate, setAte] = useState<string>(hojeMenos(0));
  const [modulo, setModulo] = useState<string>('');
  const [resultado, setResultado] = useState<string>('todos');
  const [buscaAcao, setBuscaAcao] = useState<string>('');

  const [eventos, setEventos] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [escopo, setEscopo] = useState<string>('');
  const [pagina, setPagina] = useState(1);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState('');
  const [exportando, setExportando] = useState(false);

  useEffect(() => {
    if (!isSuperAdmin) return;
    api.get('/painel-admin/empresas' + (empresaTravadaId ? '?includeArchived=true' : ''))
      .then((r) => setEmpresas((r.data || []).slice().sort((a: any, b: any) => (a.nome || '').localeCompare(b.nome || ''))))
      .catch(() => setErro('Não foi possível carregar a lista de empresas.'));
  }, [isSuperAdmin, empresaTravadaId]);

  const erroPeriodo = de && ate && de > ate
    ? 'Período inválido: a data inicial é posterior à data final.'
    : (!de || !ate ? 'Informe a data inicial e a data final.' : '');
  
  const paramsBase = useCallback(() => {
    const params: Record<string, string> = { de, ate };
    if (modulo) params.modulo = modulo;
    if (resultado !== 'todos') params.resultado = resultado;
    if (buscaAcao.trim()) params.acao = buscaAcao.trim();
    if (isSuperAdmin && empresaId) params.empresa_id = empresaId; // 'todas' = todas as empresas (backend só aceita de super-admin)
    return params;
  }, [de, ate, modulo, resultado, buscaAcao, isSuperAdmin, empresaId]);

  const carregar = useCallback(async () => {
    if (erroPeriodo) { setEventos([]); setTotal(0); return; }
    setCarregando(true);
    setErro('');
    try {
      const { data } = await api.get('/relatorios/auditoria-operadores', {
        params: { ...paramsBase(), limite: POR_PAGINA, offset: (pagina - 1) * POR_PAGINA },
      });
      setEventos(data.eventos || []);
      setTotal(data.total ?? (data.eventos || []).length);
      setEscopo(data.escopo || '');
      if (data.aviso) setErro(data.aviso);
    } catch (err: any) {
      setEventos([]);
      setTotal(0);
      setErro(err?.response?.data?.message || 'Não foi possível carregar a auditoria. Verifique sua conexão e tente novamente.');
    } finally {
      setCarregando(false);
    }
  }, [paramsBase, pagina, erroPeriodo ]);

  useEffect(() => { carregar(); }, [carregar]);
  useEffect(() => { setPagina(1); }, [de, ate, modulo, resultado, buscaAcao, empresaId]);

  const totalPaginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const sucessosPagina = eventos.filter((e) => e.success).length;
  const falhasPagina = eventos.length - sucessosPagina;

  const filtrosTexto = () => {
    const partes = [`Período: ${de.split('-').reverse().join('/')} até ${ate.split('-').reverse().join('/')}`];
    if (modulo) partes.push(`Módulo: ${ROTULO_MODULO[modulo] || modulo}`);
    if (resultado !== 'todos') partes.push(`Resultado: ${resultado}`);
    if (buscaAcao.trim()) partes.push(`Ação: ${buscaAcao.trim()}`);
    if (isSuperAdmin && empresaId === 'todas') {
      partes.push('Empresa: Todas as empresas');
    } else if (isSuperAdmin && empresaId) {
      const emp = empresas.find((e) => e.id === empresaId);
      if (emp) partes.push(`Empresa: ${emp.nome}`);
    }
    return partes.join(' · ');
  };

  const exportarCsv = async () => {
    if (exportando || carregando || erroPeriodo) return;
    setExportando(true);
    try {
      const { data } = await api.get('/relatorios/auditoria-operadores', {
        params: { ...paramsBase(), formato: 'csv' },
        responseType: 'blob',
      });
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'auditoria-operadores.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      setErro('Não foi possível exportar o CSV da auditoria. Tente novamente.');
    } finally {
      setExportando(false);
    }
  };

  const exportarPdf = async () => {
    if (exportando || carregando || erroPeriodo) return;
    setExportando(true);
    try {
      const { data } = await api.get('/relatorios/auditoria-operadores', {
        params: { ...paramsBase(), limite: TETO_EXPORTACAO, offset: 0 },
      });
      await gerarPdfAuditoriaOperadores({
        eventos: (data.eventos || []).map((e: any) => ({
          ...e,
          empresa_nome: empresas.find((emp: any) => emp.id === e.empresa_id)?.nome || null,
        })),
        total: data.total ?? (data.eventos || []).length,
        filtrosTexto: filtrosTexto(),
        geradoPor: user?.nome || user?.email || null,
        isSuperAdmin,
        empresaNome: user?.empresa_nome || null,
      });
    } catch {
      setErro('Não foi possível gerar o PDF da auditoria. Tente novamente.');
    } finally {
      setExportando(false);
    }
  };

  const limpar = () => {
    if (isSuperAdmin && !empresaTravadaId) setEmpresaId('todas');
    setDe(hojeMenos(30));
    setAte(hojeMenos(0));
    setModulo('');
    setResultado('todos');
    setBuscaAcao('');
    setPagina(1);
  };

  return (
    <div className="space-y-5 animate-fade-in pb-20">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h2 className="text-2xl font-bold text-gray-800">Auditoria de Operadores</h2>
          <p className="text-gray-500 text-sm">
            Quem fez o quê, quando e com qual resultado
            {escopo === 'operacional' ? ' — seu perfil enxerga os módulos operacionais' : ''}
          </p>
        </div>
        <ShieldCheck size={40} className="text-green-600 opacity-20" />
      </div>
      {empresaTravadaId && (
        <p className="text-xs font-semibold text-green-800">
          Empresa fixada pela subpágina.{' '}
          <Link to={`/painel-administrativo/empresas/${empresaTravadaId}`} className="underline underline-offset-2">Voltar à empresa</Link>
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <ResumoCard
          label="Registros no período" valor={String(total)} ancora
          sub={filtrosTexto()} acao="Ver registros"
          onClick={() => document.getElementById('auditoria-lista')?.scrollIntoView({ behavior: 'smooth' })}
          Icon={ShieldCheck}
        />
        <ResumoCard
          label="Sucessos nesta página" valor={String(sucessosPagina)}
          acao="Filtrar só sucessos" ativo={resultado === 'sucesso'}
          onClick={() => setResultado(resultado === 'sucesso' ? 'todos' : 'sucesso')}
          Icon={FileText}
        />
        <ResumoCard
          label="Falhas nesta página" valor={String(falhasPagina)} alerta={falhasPagina > 0}
          acao="Filtrar só falhas" ativo={resultado === 'falha'}
          onClick={() => setResultado(resultado === 'falha' ? 'todos' : 'falha')}
          Icon={AlertTriangle}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-1 space-y-5">
          <CardParametros>
            {isSuperAdmin && (
              <CampoParametro label="Empresa">
                <select value={empresaId} disabled={!!empresaTravadaId} onChange={(e) => setEmpresaId(e.target.value)} className={classeCampoParametro} aria-label={empresaTravadaId ? 'Empresa fixada pela subpágina' : 'Empresa'}>
                  <option value="todas">Todas as empresas</option>
                  {empresas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
                </select>
              </CampoParametro>
            )}
            <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-3">
              <CampoParametro label="Início">
                <input type="date" value={de} onChange={(e) => setDe(e.target.value)} className={classeCampoParametro} />
              </CampoParametro>
              <CampoParametro label="Fim">
                <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} className={classeCampoParametro} />
              </CampoParametro>
            </div>
            <CampoParametro label="Módulo">
              <select value={modulo} onChange={(e) => setModulo(e.target.value)} className={classeCampoParametro} aria-label="Módulo">
                {MODULOS.map((m) => <option key={m || 'todos'} value={m}>{ROTULO_MODULO[m]}</option>)}
              </select>
            </CampoParametro>
            <OpcoesParametro
              label="Resultado"
              valor={resultado}
              onChange={setResultado}
              opcoes={[
                { valor: 'todos', label: 'Todos' },
                { valor: 'sucesso', label: 'Sucesso' },
                { valor: 'falha', label: 'Falha' },
              ]}
            />
            <CampoParametro label="Ação (exata)">
              <input
                type="text" value={buscaAcao} onChange={(e) => setBuscaAcao(e.target.value)}
                placeholder="Ex.: update, create_or_action" className={classeCampoParametro}
              />
            </CampoParametro>

            {erroPeriodo && (
              <p role="alert" className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs font-semibold text-amber-800">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {erroPeriodo}
              </p>
            )}
            <BotaoPrimarioParametro onClick={exportarPdf} disabled={exportando || carregando || !!erroPeriodo || total === 0}>
              <Download size={18} className="mr-2" /> {exportando ? 'Gerando…' : 'Gerar PDF da auditoria'}
            </BotaoPrimarioParametro>
            <BotaoSecundarioParametro onClick={exportarCsv} disabled={exportando || carregando || !!erroPeriodo || total === 0}>
              <Download size={16} className="mr-2" /> Exportar CSV
            </BotaoSecundarioParametro>
            <BotaoSecundarioParametro onClick={limpar}>
              <RotateCcw size={16} className="mr-2" /> Limpar filtros
            </BotaoSecundarioParametro>
          </CardParametros>
        </div>

        <div className="lg:col-span-2">
          <div id="auditoria-lista" className="bg-white p-4 sm:p-6 rounded-2xl shadow-sm border border-gray-100 min-h-[400px] scroll-mt-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4 border-b pb-4">
              <h3 className="font-bold text-gray-800">Registros</h3>
              <span className="text-xs font-bold text-gray-500">
                {total} registro(s) · página {Math.min(pagina, totalPaginas)} de {totalPaginas}
              </span>
            </div>

            {carregando ? (
              <div className="py-20 text-center text-gray-500">Carregando auditoria…</div>
            ) : erro ? (
              <div className="py-16 flex flex-col items-center text-center">
                <div className="w-14 h-14 rounded-full bg-red-50 flex items-center justify-center mb-3">
                  <AlertTriangle size={26} className="text-red-500" />
                </div>
                <p className="text-sm text-gray-600 max-w-sm mb-4">{erro}</p>
                <button
                  type="button" onClick={carregar}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-green-700 text-white rounded-xl font-bold text-sm hover:bg-green-800 transition-colors active:scale-95"
                >
                  <RotateCcw size={16} /> Tentar novamente
                </button>
              </div>
            ) : eventos.length === 0 ? (
              <div className="py-20 text-center text-gray-400 text-sm">
                Nenhum registro de auditoria neste período com estes filtros.
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] text-left text-sm">
                    <thead className="bg-gray-50 text-[10px] font-bold uppercase text-gray-400 border-b">
                      <tr>
                        <th className="p-3">Quando</th>
                        {isSuperAdmin && empresaId === 'todas' && <th className="p-3">Empresa</th>}
                        <th className="p-3">Quem</th>
                        <th className="p-3">Ação / Módulo</th>
                        <th className="p-3">Rota</th>
                        <th className="p-3">Resultado</th>
                        <th className="p-3">Motivo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {eventos.map((e) => (
                        <tr key={e.id} className="align-top">
                          <td className="p-3 whitespace-nowrap text-gray-600">{formatarQuandoAuditoria(e.created_at)}</td>
                          {isSuperAdmin && empresaId === 'todas' && (
                            <td className="p-3 text-gray-600">{empresas.find((emp: any) => emp.id === e.empresa_id)?.nome || (e.empresa_id ? String(e.empresa_id).slice(0, 8) : 'Plataforma')}</td>
                          )}
                          <td className="p-3">
                            <span className="font-semibold text-gray-800">{e.actor_name || e.actor_user_id || 'Sistema'}</span>
                            {e.actor_role && <span className="block text-xs text-gray-400">{e.actor_role}</span>}
                          </td>
                          <td className="p-3">
                            <span className="font-semibold text-gray-700">{e.action}</span>
                            <span className="block text-xs text-gray-400">{ROTULO_MODULO[e.module] || e.module}</span>
                          </td>
                          <td className="p-3 text-xs text-gray-500 break-all">{e.method} {e.path}</td>
                          <td className="p-3">
                            <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-bold ${e.success ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
                              {e.success ? 'Sucesso' : 'Falha'} · {e.status_code}
                            </span>
                          </td>
                          <td className="p-3 text-gray-600">{e.reason || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center justify-end gap-2 mt-4 text-xs font-bold text-gray-500">
                  <button
                    type="button" disabled={pagina <= 1 || carregando}
                    onClick={() => setPagina((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 disabled:opacity-40 hover:bg-gray-50"
                  >
                    <ChevronLeft size={14} /> Anterior
                  </button>
                  <span>Página {Math.min(pagina, totalPaginas)} de {totalPaginas}</span>
                  <button
                    type="button" disabled={pagina >= totalPaginas || carregando}
                    onClick={() => setPagina((p) => Math.min(totalPaginas, p + 1))}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 disabled:opacity-40 hover:bg-gray-50"
                  >
                    Próxima <ChevronRight size={14} />
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
