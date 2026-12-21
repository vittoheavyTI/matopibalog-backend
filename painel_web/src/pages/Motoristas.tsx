import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, X, MessageCircle, Trash2, AlertTriangle, Camera, MapPin, UserPlus, ArrowUpCircle } from 'lucide-react';
import { ModalFormulario, SecaoFormulario, Campo, CLASSE_INPUT, CLASSE_BOTAO_PRIMARIO, CLASSE_BOTAO_SECUNDARIO, CLASSE_GRADE_2 } from '../components/ModalFormulario';
import { CampoCepEndereco } from '../components/CampoCepEndereco';
import { ChaveLigaDesliga } from '../components/ChaveLigaDesliga';
import api from '../api';
import { mensagemErro } from '../utils/mensagemErro';
import { maskPhone, maskCPF } from '../utils/masks';
import { CampoBusca } from '../components/CampoBusca';
import { ImportarMotoristasModal } from '../components/ImportarMotoristasModal';
import { PLACEHOLDER_TELEFONE, exibirTelefone, numeroWhatsapp } from '../utils/telefone';
import { usePermissions } from '../hooks/usePermissions';
import { erroComissao, parsePercentualPtBr, formatarPercentual, pagaComissaoDe, motoristaCorrespondeBusca } from '../utils/comissaoMotorista';

// "Paga comissão?" no mesmo padrão visual do switch "Motorista pode
// finalizar frete pelo app" (card + descrição + chave). Ao desligar, o
// percentual desabilita sem apagar o valor, para religar sem redigitar.
const CamposComissao: React.FC<{
  idPrefixo: string;
  paga: boolean;
  percentual: string;
  aoAlterar: (patch: { pagaComissao: boolean; percentualComissao: string }) => void;
  desabilitado?: boolean;
  ajudaAutonomo?: boolean;
}> = ({ idPrefixo, paga, percentual, aoAlterar, desabilitado, ajudaAutonomo }) => (
  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
    <ChaveLigaDesliga
      titulo="Paga comissão?"
      descricao={ajudaAutonomo
        ? 'Motorista autônomo não usa comissão percentual. O resultado é faturamento menos gastos.'
        : paga
          ? 'A comissão entra no acerto, na rentabilidade e nos relatórios.'
          : 'Sem comissão nos cálculos. O percentual fica guardado se religar.'}
      ligado={paga}
      desabilitado={desabilitado}
      aoAlterar={(ligado) => aoAlterar({ pagaComissao: ligado, percentualComissao: percentual })}
    />
    <div>
      <label htmlFor={`${idPrefixo}-percentual`} className="block text-xs font-bold text-gray-500 uppercase mb-1.5 ml-1">Comissão (%)</label>
      <input
        id={`${idPrefixo}-percentual`}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        disabled={desabilitado || !paga}
        aria-describedby={`${idPrefixo}-percentual-ajuda`}
        className="w-full border-gray-200 rounded-xl p-2.5 outline-none border focus:border-blue-500 bg-white disabled:bg-gray-100 disabled:text-gray-400 min-h-[44px]"
        value={percentual}
        onChange={(e) => aoAlterar({ pagaComissao: paga, percentualComissao: e.target.value.replace(/[^0-9.,]/g, '') })}
        placeholder="Ex.: 12,5"
      />
      <p id={`${idPrefixo}-percentual-ajuda`} className="text-[11px] text-gray-400 mt-1 ml-1">Percentual sobre o valor do frete.</p>
    </div>
  </div>
);

export const Motoristas: React.FC = () => {
  const [motoristas, setMotoristas] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [erroCarga, setErroCarga] = useState('');
  const { can } = usePermissions();
  const podeGerenciar = can('drivers.manage');

  // Modal Novo Motorista
  const [showNewModal, setShowNewModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  // Mostrar/ocultar o campo "Senha Inicial" do cadastro de motorista.
  const [showSenhaMotorista, setShowSenhaMotorista] = useState(false);
  const [newMot, setNewMot] = useState({
    nomeCompleto: '', cpf: '', email: '', senha: '', placaVeiculo: '',
    telefone: '', cep: '', endereco: '', bairro: '', cidade: '', fotoUrl: '',
    pagaComissao: true, percentualComissao: '12', podeFinalizarViagem: false
  });
  const [searchParams] = useSearchParams();
  const [busca, setBusca] = useState(() => searchParams.get('busca') || '');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Modal Editar Motorista
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingMot, setEditingMot] = useState<any | null>(null);
  // Exclusão
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Frente #7: uso do plano (limite de motoristas) + modal de upgrade.
  const navigate = useNavigate();
  const [planoUso, setPlanoUso] = useState<{ limite: number | null; totalAtual: number | null; planoAtual: string | null; ilimitado: boolean } | null>(null);
  const [upgradeInfo, setUpgradeInfo] = useState<{ limite?: number | null; totalAtual?: number | null; planoAtual?: string | null; message?: string } | null>(null);

  const loadMotoristas = async () => {
    try {
      setLoading(true);
      setErroCarga('');
      const response = await api.get('/admin/motoristas');
      setMotoristas((response.data || []).map((m: any) => ({
        uid: m.id,
        nomeCompleto: m.usuarios?.nome || m.nome || 'Motorista sem nome',
        email: m.usuarios?.email || m.email || '',
        cpf: m.cpf || '',
        telefone: m.usuarios?.telefone || m.telefone || '',
        cep: m.usuarios?.cep || '',
        endereco: m.usuarios?.endereco || '',
        bairro: m.usuarios?.bairro || '',
        cidade: m.usuarios?.cidade || '',
        fotoUrl: m.usuarios?.foto_url || '',
        placaVeiculo: m.placa_veiculo,
        percentualComissao: formatarPercentual(m.percentual_comissao ?? 12),
        pagaComissao: pagaComissaoDe(m),
        statusCadastro: m.status_cadastro,
        podeFinalizarViagem: m.pode_finalizar_viagem ?? false,
        empresaTipo: m.empresa_tipo
      })));
    } catch (error: any) {
      if (import.meta.env.DEV) console.error('[Motoristas] carregar falhou', { status: error?.response?.status });
      setErroCarga(mensagemErro(error, 'Não foi possível carregar os motoristas.'));
    } finally {
      setLoading(false);
    }
  };

  // Uso do plano para o indicador X/Y. Nunca bloqueia a tela: em erro, some o
  // indicador (fail-open no cliente também).
  const loadPlanoUso = async () => {
    try {
      const r = await api.get('/admin/plano-uso');
      setPlanoUso(r.data);
    } catch (error: any) {
      if (import.meta.env.DEV) console.error('[Motoristas] carregar plano-uso falhou', { status: error?.response?.status });
      setPlanoUso(null);
    }
  };

  useEffect(() => {
    loadMotoristas();
    loadPlanoUso();
  }, []);

  // Limite atingido (só quando há limite finito conhecido). Ilimitado nunca bloqueia.
  const limiteAtingido = !!planoUso && !planoUso.ilimitado && planoUso.limite != null && (planoUso.totalAtual ?? 0) >= planoUso.limite;

  const handleAddMotorista = async () => {
    const erro = erroComissao(newMot.pagaComissao, newMot.percentualComissao);
    if (erro) { alert(erro); return; }
    try {
      setIsSubmitting(true);
      const respostaCadastro = await api.post('/admin/motoristas', {
        nome: newMot.nomeCompleto,
        cpf: newMot.cpf,
        email: newMot.email,
        senha: newMot.senha,
        placa_veiculo: newMot.placaVeiculo,
        telefone: newMot.telefone,
        cep: newMot.cep,
        endereco: newMot.endereco,
        bairro: newMot.bairro,
        cidade: newMot.cidade,
        foto_url: newMot.fotoUrl,
        paga_comissao: newMot.pagaComissao,
        percentual_comissao: parsePercentualPtBr(newMot.percentualComissao) ?? 12,
        pode_finalizar_viagem: newMot.podeFinalizarViagem
      });
      await loadMotoristas();
      await loadPlanoUso();
      setShowNewModal(false);
      setNewMot({ nomeCompleto: '', cpf: '', email: '', senha: '', placaVeiculo: '', telefone: '', cep: '', endereco: '', bairro: '', cidade: '', fotoUrl: '', pagaComissao: true, percentualComissao: '12', podeFinalizarViagem: false });
      alert(respostaCadastro.data?.message || 'Motorista cadastrado. Ele valida o e-mail e ativa o acesso pelo código da empresa.');
    } catch (error: any) {
      if (import.meta.env.DEV) console.error('[Motoristas] cadastrar falhou', { status: error?.response?.status });
      // Frente #7: limite de motoristas → modal amigável de upgrade, nunca alert genérico.
      const data = error?.response?.data;
      if (error?.response?.status === 409 && data?.limiteMotoristasAtingido) {
        setShowNewModal(false);
        setUpgradeInfo(data);
        await loadPlanoUso();
      } else {
        alert('Erro ao cadastrar motorista: ' + mensagemErro(error, 'tente novamente.'));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateMotorista = async () => {
    if (!editingMot) return;
    const erro = editingMot.empresaTipo === 'autonomo'
      ? null
      : erroComissao(editingMot.pagaComissao !== false, editingMot.percentualComissao);
    if (erro) { alert(erro); return; }
    try {
      setIsSubmitting(true);
      await api.put('/admin/usuarios/' + editingMot.uid, {
        nome: editingMot.nomeCompleto,
        telefone: editingMot.telefone,
        cep: editingMot.cep,
        endereco: editingMot.endereco,
        bairro: editingMot.bairro,
        cidade: editingMot.cidade,
        foto_url: editingMot.fotoUrl
      });

      await api.put('/admin/motoristas/' + editingMot.uid + '/comissao', {
        paga_comissao: editingMot.empresaTipo === 'autonomo' ? false : editingMot.pagaComissao !== false,
        percentual_comissao: parsePercentualPtBr(editingMot.percentualComissao) ?? 0,
        placa_veiculo: editingMot.placaVeiculo,
        cpf: editingMot.cpf,
        pode_finalizar_viagem: editingMot.podeFinalizarViagem ?? false
      });

      const motoristaOriginal = motoristas.find(m => m.uid === editingMot.uid);
      if (motoristaOriginal && motoristaOriginal.statusCadastro !== editingMot.statusCadastro) {
        if (editingMot.statusCadastro === 'aprovado') {
          await api.patch('/admin/motoristas/' + editingMot.uid + '/approve', {
            paga_comissao: editingMot.empresaTipo === 'autonomo' ? false : editingMot.pagaComissao !== false,
            percentual_comissao: parsePercentualPtBr(editingMot.percentualComissao) ?? 0
          });
        } else if (editingMot.statusCadastro === 'bloqueado' || editingMot.statusCadastro === 'pendente') {
           const status = editingMot.statusCadastro === 'bloqueado' ? 'bloqueado' : 'ativo';
           await api.patch('/admin/motoristas/' + editingMot.uid + '/block', { status });
        }
      }

      await loadMotoristas();
      await loadPlanoUso();
      setShowEditModal(false);
      setEditingMot(null);
    } catch (error: any) {
      if (import.meta.env.DEV) console.error('[Motoristas] atualizar falhou', { status: error?.response?.status });
      alert('Erro ao atualizar motorista: ' + mensagemErro(error, 'tente novamente.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const openEditModal = (mot: any) => {
    setEditingMot({ ...mot });
    setShowEditModal(true);
  };

  const handleDeleteMotorista = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      await api.delete('/admin/motoristas/' + deleteTarget.uid);
      setDeleteTarget(null);
      await loadMotoristas();
      await loadPlanoUso();
    } catch (error: any) {
      if (import.meta.env.DEV) console.error('[Motoristas] excluir falhou', { status: error?.response?.status });
      alert(mensagemErro(error, 'Erro ao excluir motorista.'));
    } finally {
      setIsDeleting(false);
    }
  };

  // Lista completa da empresa já vem do servidor (sem paginação): a busca
  // filtra sobre todos os motoristas, sem acento/caixa.
  const motoristasFiltrados = motoristas.filter((m) => motoristaCorrespondeBusca(m, busca));

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64String = reader.result as string;
        if (editingMot) {
          setEditingMot({ ...editingMot, fotoUrl: base64String });
        } else {
          setNewMot({ ...newMot, fotoUrl: base64String });
        }
      };
      reader.readAsDataURL(file);
    }
  };

  return (
    <div className="space-y-8 pb-20">
      <div className="flex justify-between items-center">
        <div>
          <h2 className="text-2xl font-bold text-gray-800">Motoristas</h2>
          <p className="text-gray-600 text-sm">Cadastre e gerencie motoristas da operação.</p>
        </div>
        <div className="flex items-center gap-4">
          {planoUso && (
            <div className="text-right leading-tight">
              <span className="text-[11px] uppercase tracking-wide text-gray-400">Motoristas</span>
              <p className={`text-sm font-bold ${limiteAtingido ? 'text-amber-600' : 'text-gray-700'}`}>
                {planoUso.ilimitado || planoUso.limite == null
                  ? 'Ilimitado'
                  : `${planoUso.totalAtual ?? 0} / ${planoUso.limite}`}
              </p>
            </div>
          )}
          {!podeGerenciar ? null : limiteAtingido ? (
            <button
              onClick={() => setUpgradeInfo({
                limite: planoUso!.limite,
                totalAtual: planoUso!.totalAtual,
                planoAtual: planoUso!.planoAtual,
                message: `Seu plano ${planoUso!.planoAtual ?? 'atual'} permite ${planoUso!.limite} motorista(s) e você já utiliza ${planoUso!.totalAtual ?? planoUso!.limite}. Faça upgrade do plano para adicionar mais motoristas.`,
              })}
              className="flex items-center px-4 py-2 bg-amber-500 text-white rounded-lg hover:bg-amber-600 transition-all shadow-md active:scale-95"
            >
              <ArrowUpCircle size={20} className="mr-2" /> Fazer upgrade
            </button>
          ) : (
            <>
            <button onClick={() => setShowImportModal(true)} className="flex items-center px-4 py-2 bg-white text-green-800 border border-green-700 rounded-lg hover:bg-green-50 transition-all shadow-sm active:scale-95">
              Importar em lote
            </button>
            <button
              onClick={() => setShowNewModal(true)}
              className="flex items-center px-4 py-2 bg-green-700 text-white rounded-lg hover:bg-green-800 transition-all shadow-md active:scale-95"
            >
              <Plus size={20} className="mr-2" /> Adicionar Motorista
            </button>
            </>
          )}
        </div>
      </div>
      
      {/* SEÇÃO: LISTA DE MOTORISTAS */}
      <section className="space-y-4">
        <CampoBusca
          id="busca-motorista"
          className="max-w-xl"
          valor={busca}
          aoMudar={setBusca}
          rotulo="Pesquisar motorista"
          placeholder="Pesquisar por nome, CPF, telefone, e-mail ou placa…"
          contagem={motoristasFiltrados.length}
          rotuloContagem="motorista(s)"
        />

        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
          <div className="overflow-x-auto">
            {loading ? (
              <p className="p-8 text-center text-gray-500">Carregando motoristas...</p>
            ) : erroCarga ? (
              <div role="alert" className="p-8 text-center text-red-700">
                <p className="font-semibold">{erroCarga}</p>
                <button type="button" onClick={loadMotoristas} className="mt-3 min-h-[44px] rounded-xl bg-red-600 px-4 py-2 font-bold text-white hover:bg-red-700">Tentar novamente</button>
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-gray-50/50 text-gray-500 text-xs uppercase tracking-wider font-semibold">
                    <th className="px-4 py-2.5 border-b">Nome</th>
                    <th className="px-4 py-2.5 border-b">Placa</th>
                    <th className="px-4 py-2.5 border-b">Telefone</th>
                    <th className="px-4 py-2.5 border-b">Comissão</th>
                    <th className="px-4 py-2.5 border-b">Status Cadastro</th>
                    <th className="px-4 py-2.5 border-b text-center">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {motoristasFiltrados.map(mot => {
                    const whatsapp = numeroWhatsapp(mot.telefone);
                    return (
                      <tr
                        key={mot.uid}
                        className="hover:bg-gray-50/50 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-green-700"
                        tabIndex={0}
                        aria-label={`Abrir cadastro de ${mot.nomeCompleto}`}
                        title="Clique para abrir o cadastro"
                        onClick={() => openEditModal(mot)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openEditModal(mot);
                          }
                        }}
                      >
                        <td className="px-4 py-1.5">
                          <div className="flex items-center">
                            <div className="bg-gray-100 text-gray-600 w-8 h-8 rounded-full flex items-center justify-center mr-3 font-bold text-xs overflow-hidden border border-gray-200">
                              {mot.fotoUrl ? <img src={mot.fotoUrl} alt="" className="w-full h-full object-cover" /> : (mot.nomeCompleto || '?')?.charAt(0).toUpperCase()}
                            </div>
                            <span className="font-semibold text-gray-700">{mot.nomeCompleto}</span>
                          </div>
                        </td>
                        <td className="px-4 py-1.5 text-gray-600">{mot.placaVeiculo}</td>
                        <td className="px-4 py-1.5 text-gray-500 font-mono text-sm">{exibirTelefone(mot.telefone, 'Não informado')}</td>
                        <td className="px-4 py-1.5 text-gray-600">
                          {mot.empresaTipo === 'autonomo'
                            ? 'Autônomo'
                            : mot.pagaComissao === false
                              ? 'Não paga'
                              : `${mot.percentualComissao}%`}
                        </td>
                        <td className="px-4 py-1.5">
                          <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold tracking-wider ${
                            mot.statusCadastro === 'aprovado' ? 'bg-green-100 text-green-700' :
                            mot.statusCadastro === 'pendente' ? 'bg-yellow-100 text-yellow-700' :
                            'bg-red-100 text-red-700'
                          }`}>
                            {(mot.statusCadastro || '').toUpperCase()}
                          </span>
                        </td>
                        <td className="px-4 py-1.5" onClick={(e) => e.stopPropagation()}><div className="flex items-center justify-center gap-2">
                          {whatsapp && (
                          <a
                            href={`https://wa.me/${whatsapp}`}
                            target="_blank" 
                            rel="noopener noreferrer"
                            className="min-h-[44px] min-w-[44px] bg-green-50 text-green-600 rounded-lg hover:bg-green-600 hover:text-white transition-all shadow-sm border border-green-100 flex items-center justify-center"
                            title="Conversar no WhatsApp"
                          >
                            <MessageCircle size={20} />
                          </a>
                          )}
                          {podeGerenciar && (
                          <button
                            onClick={() => openEditModal(mot)}
                            className="min-h-[44px] px-3 bg-white text-gray-600 border border-gray-200 rounded-lg font-bold text-sm hover:border-blue-300 hover:text-blue-600 hover:bg-blue-50 transition-all"
                          >
                            Editar
                          </button>
                          )}
                          {podeGerenciar && (
                          <button
                            onClick={() => setDeleteTarget(mot)}
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center bg-red-50 text-red-500 rounded-lg hover:bg-red-600 hover:text-white transition-all border border-red-100"
                            title="Excluir motorista"
                          >
                            <Trash2 size={18} />
                          </button>
                          )}
                        </div></td>
                      </tr>
                    );
                  })}
                  {motoristasFiltrados.length === 0 && (
                    <tr>
                      <td colSpan={6} className="p-8 text-center text-gray-500">
                        {busca
                          ? <>Nenhum motorista encontrado para “{busca}”. <button type="button" className="font-bold text-blue-600 hover:underline" onClick={() => setBusca('')}>Limpar busca</button></>
                          : 'Nenhum motorista cadastrado ainda.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </section>

      {/* Frente #7: modal de limite de motoristas atingido → upgrade (sem cobrança). */}
      {upgradeInfo && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="flex justify-between items-center p-5 border-b border-amber-100 bg-amber-50">
              <h3 className="font-bold text-lg text-gray-800 flex items-center gap-2">
                <ArrowUpCircle size={20} className="text-amber-600" /> Limite de motoristas atingido
              </h3>
              <button onClick={() => setUpgradeInfo(null)} className="text-gray-400 hover:text-gray-600 p-1.5 hover:bg-white/60 rounded-lg transition-colors"><X size={20} /></button>
            </div>
            <div className="p-6 space-y-4">
              <p className="text-gray-700 text-sm">{upgradeInfo.message || 'Você atingiu o limite de motoristas do seu plano atual.'}</p>
              <div className="bg-gray-50 rounded-xl p-4 text-sm space-y-1.5">
                <div className="flex justify-between"><span className="text-gray-500">Plano atual</span><span className="font-semibold text-gray-800">{upgradeInfo.planoAtual ?? '—'}</span></div>
                <div className="flex justify-between"><span className="text-gray-500">Motoristas em uso</span><span className="font-semibold text-gray-800">{upgradeInfo.totalAtual ?? '—'}</span></div>
                <div className="flex justify-between"><span className="text-gray-500">Limite do plano</span><span className="font-semibold text-gray-800">{upgradeInfo.limite ?? '—'}</span></div>
              </div>
              <div className="flex flex-col gap-2 pt-1">
                <button
                  onClick={() => { setUpgradeInfo(null); navigate('/planos'); }}
                  className="w-full py-2.5 bg-amber-500 text-white rounded-lg font-semibold hover:bg-amber-600 transition-colors"
                >
                  Ver planos / Solicitar upgrade
                </button>
                <button
                  onClick={() => { setUpgradeInfo(null); navigate('/minhas-faturas'); }}
                  className="w-full py-2 text-gray-600 rounded-lg hover:bg-gray-100 transition-colors text-sm"
                >
                  Ver faturas / regularização
                </button>
              </div>
              <p className="text-[11px] text-gray-400 text-center">O upgrade é solicitado pela nossa equipe — nenhuma cobrança é feita automaticamente.</p>
            </div>
          </div>
        </div>
      )}

      <ImportarMotoristasModal aberto={showImportModal} aoFechar={() => setShowImportModal(false)} aoConcluir={() => { loadMotoristas(); loadPlanoUso(); }} />
      {/* Modais de Add/Edit */}
      {/* MODAL DE MOTORISTA — mesmo padrão UX_FORM_001 do usuário e do frete.
          Alinhamento VISUAL apenas: nenhum campo, regra de limite de plano ou
          invariante de aprovação/bloqueio do domínio de motorista muda aqui
          (§70/§71). O que muda é a ordem — identificação e acesso primeiro,
          endereço recolhido — e o rodapé, que antes rolava junto com o corpo. */}
      <ModalFormulario
        aberto={showNewModal}
        titulo="Cadastrar novo motorista"
        icone={<UserPlus size={20} className="text-blue-600" />}
        aoFechar={() => setShowNewModal(false)}
        rodape={(
          <>
            <button type="button" onClick={() => setShowNewModal(false)} className={CLASSE_BOTAO_SECUNDARIO}>
              Cancelar
            </button>
            <button type="button" onClick={handleAddMotorista} disabled={isSubmitting} className={CLASSE_BOTAO_PRIMARIO}>
              {isSubmitting ? 'Cadastrando…' : 'Cadastrar motorista'}
            </button>
          </>
        )}
      >
        <div className={CLASSE_GRADE_2}>
          <Campo id="mot-nome" rotulo="Nome completo" obrigatorio>
            <input
              id="mot-nome" type="text" className={CLASSE_INPUT}
              value={newMot.nomeCompleto}
              onChange={e => setNewMot({ ...newMot, nomeCompleto: e.target.value })}
              placeholder="Ex.: João da Silva"
            />
          </Campo>
          <Campo id="mot-cpf" rotulo="CPF">
            <input
              id="mot-cpf" type="text" className={CLASSE_INPUT}
              value={newMot.cpf}
              onChange={e => setNewMot({ ...newMot, cpf: maskCPF(e.target.value) })}
              placeholder="000.000.000-00"
            />
          </Campo>
        </div>

        <div className={CLASSE_GRADE_2}>
          <Campo id="mot-email" rotulo="E-mail de acesso" obrigatorio>
            <input
              id="mot-email" type="email" className={CLASSE_INPUT}
              value={newMot.email}
              onChange={e => setNewMot({ ...newMot, email: e.target.value })}
              placeholder="email@exemplo.com"
            />
          </Campo>
          <Campo id="mot-senha" rotulo="Senha inicial" obrigatorio ajuda="Mínimo de 6 caracteres.">
            <div className="relative">
              <input
                id="mot-senha"
                type={showSenhaMotorista ? 'text' : 'password'}
                autoComplete="new-password"
                className={`${CLASSE_INPUT} pr-24`}
                value={newMot.senha}
                onChange={e => setNewMot({ ...newMot, senha: e.target.value })}
              />
              <button
                type="button"
                onClick={() => setShowSenhaMotorista(!showSenhaMotorista)}
                aria-pressed={showSenhaMotorista}
                className="absolute inset-y-0 right-0 px-3 text-xs font-medium text-blue-600 hover:underline"
              >
                {showSenhaMotorista ? 'Ocultar senha' : 'Mostrar senha'}
              </button>
            </div>
          </Campo>
        </div>

        <div className={CLASSE_GRADE_2}>
          <Campo id="mot-placa" rotulo="Placa do veículo">
            <input
              id="mot-placa" type="text" className={CLASSE_INPUT}
              value={newMot.placaVeiculo}
              onChange={e => setNewMot({ ...newMot, placaVeiculo: e.target.value })}
              placeholder="AAA-0000"
            />
          </Campo>
          <Campo id="mot-telefone" rotulo="Celular">
            <input
              id="mot-telefone" type="tel" inputMode="tel" autoComplete="tel" className={CLASSE_INPUT}
              value={newMot.telefone}
              onChange={e => setNewMot({ ...newMot, telefone: maskPhone(e.target.value) })}
              placeholder={PLACEHOLDER_TELEFONE}
            />
          </Campo>
        </div>

        <CamposComissao
          idPrefixo="mot-novo"
          paga={newMot.pagaComissao}
          percentual={newMot.percentualComissao}
          aoAlterar={(patch) => setNewMot({ ...newMot, ...patch })}
        />

        <ChaveLigaDesliga
          titulo="Motorista pode finalizar frete pelo app"
          descricao="Permite que o motorista conclua fretes diretamente no app"
          ligado={newMot.podeFinalizarViagem}
          aoAlterar={(ligado) => setNewMot({ ...newMot, podeFinalizarViagem: ligado })}
        />

        <SecaoFormulario
          titulo="Informações adicionais"
          descricao="Foto e endereço. Podem ser preenchidos depois."
        >
          <div className="flex items-center gap-3">
            <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={handleFileChange} />
            <div
              onClick={() => fileInputRef.current?.click()}
              className="w-14 h-14 shrink-0 rounded-xl bg-gray-100 border-2 border-dashed border-gray-300 flex items-center justify-center text-gray-400 hover:border-blue-400 cursor-pointer overflow-hidden"
            >
              {newMot.fotoUrl
                ? <img src={newMot.fotoUrl} alt="" className="w-full h-full object-cover" />
                : <Camera size={20} />}
            </div>
            <div className="min-w-0">
              <p className="text-sm text-gray-700">Foto do motorista</p>
              {newMot.fotoUrl && (
                <button
                  type="button"
                  onClick={() => setNewMot({ ...newMot, fotoUrl: '' })}
                  className="text-xs font-bold text-red-500 hover:underline"
                >
                  Remover foto
                </button>
              )}
            </div>
          </div>

          {/* TEAM-FUNC-03/§71: o mesmo componente do formulário de usuário. Antes
              havia uma cópia idêntica aqui e uma terceira variação no modal de
              edição, que buscava no `onBlur` — três comportamentos para o mesmo
              campo. */}
          <CampoCepEndereco
            idPrefixo="mot"
            valores={{ cep: newMot.cep || '', endereco: newMot.endereco || '', bairro: newMot.bairro || '', cidade: newMot.cidade || '' }}
            aoAlterar={(patch) => setNewMot((prev: any) => ({ ...prev, ...patch }))}
          />
        </SecaoFormulario>
      </ModalFormulario>

      {showEditModal && editingMot && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="flex justify-between items-center p-5 border-b border-gray-100 bg-gray-50/50">
              <h3 className="font-bold text-lg text-gray-800">{podeGerenciar ? 'Editar Cadastro' : 'Cadastro'}: {editingMot.nomeCompleto}</h3>
              <button onClick={() => setShowEditModal(false)} className="text-gray-400 hover:text-gray-600 p-1.5 hover:bg-gray-100 rounded-lg transition-colors"><X size={20}/></button>
            </div>
            <div className="p-6 overflow-y-auto max-h-[70vh]">
            <fieldset disabled={!podeGerenciar} className="space-y-5 min-w-0 border-0 p-0 m-0">

              <div className="flex flex-col items-center space-y-2 pb-2">
                <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={handleFileChange} />
                <div
                  onClick={() => { if (podeGerenciar) fileInputRef.current?.click(); }}
                  className="w-24 h-24 rounded-2xl bg-gray-100 border-2 border-dashed border-gray-300 flex flex-col items-center justify-center text-gray-400 group hover:border-blue-400 hover:text-blue-500 cursor-pointer transition-all overflow-hidden relative"
                >
                  {editingMot.fotoUrl ? (
                    <>
                      <img src={editingMot.fotoUrl} alt="Preview" className="w-full h-full object-cover" />
                      <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                        <Camera size={24} className="text-white" />
                      </div>
                    </>
                  ) : (
                    <>
                      <Camera size={32} />
                      <span className="text-[10px] font-bold uppercase mt-1">Foto</span>
                    </>
                  )}
                </div>
                {editingMot.fotoUrl && (
                  <button onClick={() => setEditingMot({...editingMot, fotoUrl: ''})} className="text-[10px] font-bold text-red-500 uppercase hover:underline">
                    Remover Foto
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-gray-500 uppercase mb-1.5 ml-1">Nome Completo</label>
                  <input type="text" className="w-full border-gray-200 rounded-xl p-2.5 outline-none border focus:border-blue-500 bg-white" value={editingMot.nomeCompleto} onChange={e => setEditingMot({...editingMot, nomeCompleto: e.target.value})} />
                </div>
                <div>
                  <label className="block text-xs font-bold text-gray-500 uppercase mb-1.5 ml-1">CPF</label>
                  <input type="text" disabled className="w-full border-gray-200 rounded-xl p-2.5 outline-none border bg-gray-100" value={editingMot.cpf} />
                </div>
              </div>
              <CamposComissao
                idPrefixo="mot-edit"
                paga={editingMot.empresaTipo === 'autonomo' ? false : editingMot.pagaComissao !== false}
                percentual={String(editingMot.percentualComissao ?? '')}
                desabilitado={editingMot.empresaTipo === 'autonomo'}
                ajudaAutonomo={editingMot.empresaTipo === 'autonomo'}
                aoAlterar={(patch) => setEditingMot({ ...editingMot, ...patch })}
              />
              <ChaveLigaDesliga
                titulo="Motorista pode finalizar frete pelo app"
                descricao="Permite que o motorista conclua fretes diretamente no app"
                ligado={!!editingMot.podeFinalizarViagem}
                aoAlterar={(ligado) => setEditingMot({ ...editingMot, podeFinalizarViagem: ligado })}
              />
              <div>
                <label htmlFor="mot-edit-status" className="block text-xs font-bold text-gray-500 uppercase mb-1.5 ml-1">Status Cadastro</label>
                <select id="mot-edit-status" className="w-full border-gray-200 rounded-xl p-2.5 outline-none border focus:border-blue-500 bg-white min-h-[44px]" value={editingMot.statusCadastro} onChange={e => setEditingMot({...editingMot, statusCadastro: e.target.value as any})}>
                  <option value="aprovado">Aprovado</option>
                  <option value="bloqueado">Bloqueado</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-gray-500 uppercase mb-1.5 ml-1">Placa Veículo</label>
                  <input type="text" className="w-full border-gray-200 rounded-xl p-2.5 outline-none border focus:border-blue-500 bg-white" value={editingMot.placaVeiculo} onChange={e => setEditingMot({...editingMot, placaVeiculo: e.target.value})} />
                </div>
                <div>
                  <label className="block text-xs font-bold text-gray-500 uppercase mb-1.5 ml-1">Telefone (Celular)</label>
                  <input type="tel" inputMode="tel" autoComplete="tel" placeholder={PLACEHOLDER_TELEFONE} className="w-full border-gray-200 rounded-xl p-2.5 outline-none border focus:border-blue-500 bg-white" value={editingMot.telefone} onChange={e => setEditingMot({...editingMot, telefone: maskPhone(e.target.value)})} />
                </div>
              </div>

              <div className="bg-gray-50 p-4 rounded-xl border border-gray-100 space-y-4 mt-2">
                <h4 className="text-xs font-bold text-gray-500 uppercase flex items-center">
                  <MapPin size={14} className="mr-1.5 text-gray-400" /> Localização
                </h4>
                
                {/* §27: a edição usava `onBlur` enquanto a criação usava
                    `onChange` — o mesmo campo com dois comportamentos. Agora é o
                    componente compartilhado nos dois lados. */}
                <CampoCepEndereco
                  idPrefixo="mot-edit"
                  valores={{
                    cep: editingMot.cep || '',
                    endereco: editingMot.endereco || '',
                    bairro: editingMot.bairro || '',
                    cidade: editingMot.cidade || '',
                  }}
                  aoAlterar={(patch) => setEditingMot((prev: any) => ({ ...prev, ...patch }))}
                />
              </div>
              <p className="text-xs text-gray-400 mt-2">{podeGerenciar ? '* Administradores agora podem editar todas as informações, exceto o CPF.' : 'Você pode consultar o cadastro; alterações ficam com quem gerencia motoristas.'}</p>
            </fieldset>
            </div>
            <div className="p-5 bg-gray-50/80 border-t flex justify-end space-x-3">
              <button onClick={() => setShowEditModal(false)} className="px-5 py-2.5 text-gray-600 hover:bg-gray-200 rounded-xl font-bold text-sm">{podeGerenciar ? 'Cancelar' : 'Fechar'}</button>
              {podeGerenciar && (
              <button onClick={handleUpdateMotorista} disabled={isSubmitting} className="px-6 py-2.5 bg-green-600 text-white hover:bg-green-700 rounded-xl font-bold text-sm shadow-md disabled:opacity-50">
                {isSubmitting ? 'Salvando...' : 'Salvar Alterações'}
              </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Confirmação de Exclusão de Motorista */}
      {deleteTarget && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-6 flex flex-col items-center text-center space-y-4">
              <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center">
                <AlertTriangle size={32} className="text-red-600" />
              </div>
              <h3 className="text-xl font-bold text-gray-800">Excluir Motorista</h3>
              <p className="text-gray-500">
                Tem certeza que deseja excluir <strong className="text-gray-800">{deleteTarget.nomeCompleto}</strong>?
              </p>
              <div className="text-xs text-red-500 bg-red-50 p-3 rounded-xl w-full text-left space-y-1">
                <p>⚠️ <strong>Esta ação é irreversível.</strong></p>
                <p>• O motorista e sua conta de login serão removidos</p>
                <p>• Se houver viagens ativas, a exclusão será bloqueada automaticamente</p>
              </div>
            </div>
            <div className="p-4 bg-gray-50 border-t flex justify-end space-x-3">
              <button
                onClick={() => setDeleteTarget(null)}
                disabled={isDeleting}
                className="px-5 py-2.5 font-bold text-gray-500 hover:bg-gray-200 rounded-xl transition-all"
              >
                Cancelar
              </button>
              <button
                onClick={handleDeleteMotorista}
                disabled={isDeleting}
                className="px-6 py-2.5 bg-red-600 text-white font-bold rounded-xl shadow hover:bg-red-700 transition-all active:scale-95 flex items-center disabled:opacity-50"
              >
                <Trash2 size={18} className="mr-2" />
                {isDeleting ? 'Excluindo...' : 'Sim, Excluir'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
