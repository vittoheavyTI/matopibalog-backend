import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  ClipboardList,
  Eye,
  FileText,
  Gauge,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Truck,
  Trash2,
  UserRoundCheck,
  Wrench,
  X,
} from 'lucide-react';
import api from '../api';
import { ArquivoPreviewModal, type ArquivoPreview } from '../components/ArquivoPreviewModal';
import { usePermissions } from '../hooks/usePermissions';
import { empresaDoDeepLink } from '../utils/empresaDeepLink';

type Asset = {
  id: string;
  asset_type: string;
  internal_identifier: string;
  plate?: string | null;
  brand?: string | null;
  model?: string | null;
  status: string;
  useful_capacity_kg?: number | null;
  metadata?: { tipo_carreta?: string | null; equipamento?: string | null; asset_type_custom?: string | null } | null;
};

type CompositionMember = {
  id: string;
  asset_id: string;
  member_role: string;
  position_label?: string | null;
  valid_until?: string | null;
  composition_id?: string;
  vehicle_compositions?: { id: string; code: string; name?: string | null } | null;
};

type Composition = {
  id: string;
  code: string;
  name?: string | null;
  status: string;
  vehicle_composition_members?: CompositionMember[];
};

type TireInstallation = {
  id: string;
  asset_id: string;
  position_label: string;
  installed_at?: string | null;
  removed_at?: string | null;
};

type TireEvent = {
  id: string;
  event_type: string;
  occurred_at?: string | null;
  reason?: string | null;
};

type Tire = {
  id: string;
  fire_number: string;
  brand?: string | null;
  model?: string | null;
  size?: string | null;
  status: string;
  current_asset_id?: string | null;
  tire_installations?: TireInstallation[];
  tire_events?: TireEvent[];
};

type Maintenance = {
  id: string;
  asset_id: string;
  maintenance_type: string;
  category: string;
  status: string;
  supplier?: string | null;
  work_order?: string | null;
  notes?: string | null;
  parts?: { name?: string }[] | null;
  scheduled_at?: string | null;
  created_at?: string | null;
};

type FleetDocument = {
  id: string;
  asset_id: string;
  document_type: string;
  storage_path: string;
  status: string;
  expires_at?: string | null;
  nome_arquivo?: string | null;
  nome_documento?: string | null;
  mime?: string | null;
};

type DriverAssignment = {
  id: string;
  driver_id: string;
  asset_id?: string | null;
  composition_id?: string | null;
  assignment_status?: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
};

type FreightAssignment = {
  id: string;
  frete_id: string;
  asset_id?: string | null;
  composition_id?: string | null;
  assignment_status?: string | null;
  assigned_from?: string | null;
};

type OdometerEvent = {
  id: string;
  asset_id: string;
  event_type: string;
  reading_km: number;
  occurred_at?: string | null;
};

type AssetDetail = {
  asset: Asset;
  current_compositions?: CompositionMember[];
  composition_memberships?: CompositionMember[];
  driver_assignments?: DriverAssignment[];
  freight_assignments?: FreightAssignment[];
  documents?: FleetDocument[];
  odometers?: OdometerEvent[];
  maintenance?: Maintenance[];
  tires?: Tire[];
  legacy_bridge?: { message?: string };
};

type CompositionDetail = {
  composition: Composition;
  members?: (CompositionMember & { fleet_assets?: Asset })[];
  driver_assignments?: DriverAssignment[];
  freight_assignments?: FreightAssignment[];
  legacy_bridge?: { message?: string };
};

type Overview = {
  summary: {
    assets_total: number;
    assets_active: number;
    assets_available: number;
    compositions_active: number;
    tires_installed: number;
    tires_stock: number;
    maintenance_open: number;
    maintenance_scheduled?: number;
    documents_attention: number;
    active_freight_assignments: number;
  };
  attention: { code: string; label: string; count: number }[];
  assets: Asset[];
  compositions: Composition[];
  tires: Tire[];
  maintenance: Maintenance[];
  documents: FleetDocument[];
  driver_assignments: DriverAssignment[];
  freight_assignments?: FreightAssignment[];
  odometers?: OdometerEvent[];
};

type Motorista = { id: string; nome: string };
type AuditEvent = { id: string; entity: string; label: string; action: string; occurred_at: string; actor_name: string };

const assetTypeLabel: Record<string, string> = {
  truck: 'Caminhão',
  tractor: 'Cavalo mecânico',
  semitrailer: 'Semirreboque',
  trailer: 'Reboque',
  dolly: 'Dolly',
  implement: 'Implemento',
  other: 'Outro',
};

const statusLabel: Record<string, string> = {
  active: 'Ativo',
  inactive: 'Inativo',
  maintenance: 'Manutenção',
  sold: 'Vendido',
  archived: 'Arquivado',
  stock: 'Estoque',
  installed: 'Instalado',
  retread: 'Recapagem',
  retired: 'Baixado',
  lost: 'Perdido',
  open: 'Aberta',
  scheduled: 'Agendada',
  completed: 'Concluída',
  cancelled: 'Cancelada',
};

const maintenanceCategoryLabel: Record<string, string> = {
  engine: 'Motor',
  transmission: 'Transmissão',
  oil: 'Óleo',
  filters: 'Filtros',
  brake: 'Freio',
  suspension: 'Suspensão',
  electrical: 'Elétrica',
  tires: 'Pneus',
  other: 'Outros',
};

const emptyOverview: Overview = {
  summary: {
    assets_total: 0,
    assets_active: 0,
    assets_available: 0,
    compositions_active: 0,
    tires_installed: 0,
    tires_stock: 0,
    maintenance_open: 0,
    maintenance_scheduled: 0,
    documents_attention: 0,
    active_freight_assignments: 0,
  },
  attention: [],
  assets: [],
  compositions: [],
  tires: [],
  maintenance: [],
  documents: [],
  driver_assignments: [],
  freight_assignments: [],
  odometers: [],
};

const apiMessage = (error: unknown, fallback: string) => {
  if (typeof error === 'object' && error && 'response' in error) {
    const response = (error as { response?: { data?: { message?: string } } }).response;
    return response?.data?.message || fallback;
  }
  return fallback;
};

const shortDate = (iso?: string | null) => {
  if (!iso) return '-';
  const date = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleDateString('pt-BR');
};

const assetLabel = (asset?: Asset) => {
  if (!asset) return '-';
  return [asset.plate, asset.internal_identifier].filter(Boolean).join(' - ') || asset.id;
};

const metricCards = [
  ['assets_active', 'Ativos operando', Truck],
  ['assets_available', 'Disponíveis', ShieldCheck],
  ['compositions_active', 'Composições ativas', Boxes],
  ['tires_installed', 'Pneus instalados', Gauge],
  ['tires_stock', 'Pneus em estoque', Gauge],
  ['maintenance_open', 'Manutenções abertas', Wrench],
  ['maintenance_scheduled', 'Manutenções agendadas', ClipboardList],
  ['documents_attention', 'Documentos em atenção', FileText],
] as const;


type SearchOption = { value: string; label: string };
const SearchableSelect: React.FC<{ value: string; options: SearchOption[]; onChange: (value: string) => void; placeholder: string; required?: boolean; ariaLabel?: string }> = ({ value, options, onChange, placeholder, required, ariaLabel }) => {
  const selected = options.find((option) => option.value === value);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const filtered = options.filter((option) => option.label.toLocaleLowerCase('pt-BR').includes(query.trim().toLocaleLowerCase('pt-BR'))).slice(0, 50);
  return (
    <div className="relative">
      <input required={required && !value} aria-label={ariaLabel || placeholder} value={open ? query : (selected?.label || '')} placeholder={placeholder}
        onFocus={() => { setQuery(''); setOpen(true); }} onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); if (!event.target.value) onChange(''); }}
        className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm" />
      {open && (
        <div className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-gray-200 bg-white shadow-lg">
          {filtered.length === 0 ? <p className="px-3 py-2 text-sm text-gray-500">Nenhum resultado para a busca.</p> : filtered.map((option) => (
            <button key={option.value || '__empty'} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => { onChange(option.value); setQuery(''); setOpen(false); }} className="block w-full px-3 py-2 text-left text-sm hover:bg-green-50">{option.label}</button>
          ))}
        </div>
      )}
    </div>
  );
};
const assetTypeDisplay = (asset?: Asset) => asset?.asset_type === 'other' && asset.metadata?.asset_type_custom ? asset.metadata.asset_type_custom : (assetTypeLabel[asset?.asset_type || ''] || asset?.asset_type || '-');
const maintenanceCategoryDisplay = (item: Maintenance) => item.category === 'other' && item.parts?.[0]?.name ? item.parts[0].name : (maintenanceCategoryLabel[item.category] || item.category);

export const Frota: React.FC = () => {
  const { can, isSuper } = usePermissions();
  const canManage = can('fleet.manage');
  const canDelete = can('fleet.delete');
  const [overview, setOverview] = useState<Overview>(emptyOverview);
  const [motoristas, setMotoristas] = useState<Motorista[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [assetType, setAssetType] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [erro, setErro] = useState('');
  const [toast, setToast] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [assetDetail, setAssetDetail] = useState<AssetDetail | null>(null);
  const [compositionDetail, setCompositionDetail] = useState<CompositionDetail | null>(null);
  const [arquivoPreview, setArquivoPreview] = useState<ArquivoPreview | null>(null);
  const [panel, setPanel] = useState('asset');
  const cadastroRef = useRef<HTMLElement | null>(null);
  const identificadorRef = useRef<HTMLInputElement | null>(null);
  const [documentFileKey, setDocumentFileKey] = useState(0);
  // Empresa da frota: cliente usa a própria; super-admin pode assumir outra
  // (?empresa= do modo trabalho ou seletor). Sem ?empresa_id= o backend lia
  // a frota/motoristas da empresa do super-admin — cadastrar a carreta da
  // empresa assumida caía na conta errada.
  const [empresas, setEmpresas] = useState<{ id: string; nome: string }[]>([]);
  const [empresaId, setEmpresaId] = useState(
    () => empresaDoDeepLink(window.location.search, true) || '',
  );
  const apiEmpresa = {
    get: (url: string, config?: { params?: Record<string, unknown> }) => api.get(url, {
      ...config,
      params: { ...(config?.params || {}), ...(isSuper && empresaId ? { empresa_id: empresaId } : {}) },
    }),
    post: (url: string, data?: unknown, config?: { params?: Record<string, unknown> }) => api.post(url, data, {
      ...config,
      params: { ...(config?.params || {}), ...(isSuper && empresaId ? { empresa_id: empresaId } : {}) },
    }),
    patch: (url: string, data?: unknown, config?: { params?: Record<string, unknown> }) => api.patch(url, data, {
      ...config,
      params: { ...(config?.params || {}), ...(isSuper && empresaId ? { empresa_id: empresaId } : {}) },
    }),
    delete: (url: string, config?: { params?: Record<string, unknown> }) => api.delete(url, {
      ...config,
      params: { ...(config?.params || {}), ...(isSuper && empresaId ? { empresa_id: empresaId } : {}) },
    }),
  };
  useEffect(() => {
    if (!isSuper) return;
    api.get('/painel-admin/empresas')
      .then(({ data }) => setEmpresas((Array.isArray(data) ? data : [])
        .map((e: { id: string; nome?: string | null }) => ({ id: e.id, nome: e.nome || 'Conta sem nome' }))
        .sort((a, b) => a.nome.localeCompare(b.nome))))
      .catch(() => setEmpresas([]));
  }, [isSuper]);
  const [assetForm, setAssetForm] = useState({ asset_type: 'tractor', asset_type_custom: '', internal_identifier: '', plate: '', brand: '', model: '', capacidade_toneladas: '', tipo_carreta: '', tipo_carreta_custom: '' });
  const [assetDocumentForm, setAssetDocumentForm] = useState({ document_type: '', nome_documento: '', descricao: '', expires_at: '', file: null as File | null });
  const [assetEditForm, setAssetEditForm] = useState({ capacidade_toneladas: '', tipo_carreta: '' });
  const [compositionForm, setCompositionForm] = useState({ code: '', name: '', asset_id: '', member_role: 'primary_power' });
  const [driverForm, setDriverForm] = useState({ driver_id: '', target_type: 'composition', target_id: '' });
  const [tireForm, setTireForm] = useState({ fire_number: '', brand: '', model: '', size: '', current_asset_id: '', position_label: '' });
  const [maintenanceForm, setMaintenanceForm] = useState({ asset_id: '', maintenance_type: 'preventive', category: '', category_custom: '', status: 'open', supplier: '', work_order: '', cost: '', odometer_km: '', scheduled_at: '', completed_at: '', downtime_minutes: '', notes: '' });
  const [documentForm, setDocumentForm] = useState({ asset_id: '', document_type: '', nome_documento: '', descricao: '', expires_at: '', file: null as File | null });
  const [documentoParaExistente, setDocumentoParaExistente] = useState(false);
  const [odometerForm, setOdometerForm] = useState({ asset_id: '', reading_km: '', event_type: 'manual' });
  const [memberForm, setMemberForm] = useState({ asset_id: '', member_role: 'trailer' });
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [pendenciaAberta, setPendenciaAberta] = useState<string | null>(
    () => new URLSearchParams(window.location.search).get('pendencia'),
  );
  const [agendamento, setAgendamento] = useState<Record<string, string>>({});

  const assetById = useMemo(() => {
    const map = new Map<string, Asset>();
    overview.assets.forEach((asset) => map.set(asset.id, asset));
    return map;
  }, [overview.assets]);

  const driverById = useMemo(() => {
    const map = new Map<string, string>();
    motoristas.forEach((motorista) => map.set(motorista.id, motorista.nome));
    return map;
  }, [motoristas]);

  const carregar = useCallback(async (silencioso = false) => {
    // Recarga pós-mutação não apaga a tela (loading cheio fazia a lista
    // "demorar a atualizar" e o formulário parecer não ter salvado).
    if (!silencioso) setLoading(true);
    setErro('');
    try {
      const { data } = await apiEmpresa.get('/fleet/overview', {
        params: {
          q: q || undefined,
          status: status || undefined,
          asset_type: assetType || undefined,
        },
      });
      setOverview({ ...emptyOverview, ...(data || {}) });
      apiEmpresa.get('/fleet/audit').then(({ data: audit }) => setAuditEvents(audit?.events || [])).catch(() => setAuditEvents([]));
    } catch (error) {
      setErro(apiMessage(error, 'Não foi possível carregar a frota.'));
    } finally {
      if (!silencioso) setLoading(false);
    }
  }, [assetType, q, status, empresaId, isSuper]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const timer = window.setTimeout(() => { void carregar(); }, 300);
    return () => window.clearTimeout(timer);
  }, [carregar]);

  useEffect(() => {
    apiEmpresa.get('/admin/motoristas')
      .then(({ data }) => {
        const lista = (Array.isArray(data) ? data : []).map((motorista: { id: string; usuarios?: { nome?: string | null } | null }) => ({
          id: motorista.id,
          nome: motorista.usuarios?.nome || motorista.id,
        }));
        setMotoristas(lista);
      })
      .catch((error) => { setMotoristas([]); setToast({ kind: 'error', text: apiMessage(error, 'Não foi possível carregar os motoristas.') }); });
  }, [empresaId, isSuper]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!assetDetail && !compositionDetail && !detailLoading) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') fecharDetalhe(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [assetDetail, compositionDetail, detailLoading]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const runMutation = async (action: () => Promise<unknown>, success: string) => {
    setSaving(true);
    try {
      await action();
      setToast({ kind: 'ok', text: success });
      await carregar(true);
    } catch (error) {
      setToast({ kind: 'error', text: apiMessage(error, 'Não foi possível salvar a operação de frota.') });
    } finally {
      setSaving(false);
    }
  };

  const abrirAtivo = async (assetId: string) => {
    setDetailLoading(true);
    setCompositionDetail(null);
    try {
      const { data } = await apiEmpresa.get(`/fleet/assets/${assetId}`);
      setAssetDetail(data);
      setAssetEditForm({
        capacidade_toneladas: data?.asset?.useful_capacity_kg
          ? String(Number(data.asset.useful_capacity_kg) / 1000)
          : '',
        tipo_carreta: data?.asset?.metadata?.tipo_carreta || data?.asset?.metadata?.equipamento || '',
      });
    } catch (error) {
      setToast({ kind: 'error', text: apiMessage(error, 'Não foi possível abrir o detalhe do ativo.') });
    } finally {
      setDetailLoading(false);
    }
  };

  const abrirComposicao = async (compositionId: string) => {
    setDetailLoading(true);
    setAssetDetail(null);
    try {
      const { data } = await apiEmpresa.get(`/fleet/compositions/${compositionId}`);
      setCompositionDetail(data);
    } catch (error) {
      setToast({ kind: 'error', text: apiMessage(error, 'Não foi possível abrir a composição.') });
    } finally {
      setDetailLoading(false);
    }
  };

  const fecharDetalhe = () => {
    setAssetDetail(null);
    setCompositionDetail(null);
  };

  const visualizarDocumento = async (documento: FleetDocument) => {
    try {
      const { data } = await apiEmpresa.get(`/fleet/assets/${documento.asset_id}/documents/${documento.id}/url`);
      setArquivoPreview({
        url: data.url,
        nome: data.nome_documento || data.nome_arquivo || documento.nome_documento || documento.nome_arquivo || documento.document_type,
        mime: data.mime || documento.mime,
      });
    } catch (error) {
      setToast({ kind: 'error', text: apiMessage(error, 'Não foi possível gerar a pré-visualização.') });
    }
  };

  const payloadCapacidade = (capacidadeToneladas: string, tipoCarreta: string) => {
    const toneladas = Number(String(capacidadeToneladas).replace(',', '.'));
    return {
      ...(Number.isFinite(toneladas) && toneladas > 0
        ? { useful_capacity_kg: Math.round(toneladas * 1000) }
        : {}),
      ...(tipoCarreta ? { metadata: { tipo_carreta: tipoCarreta } } : {}),
    };
  };

  const criarAtivo = (event: React.FormEvent) => {
    event.preventDefault();
    void runMutation(async () => {
      const { capacidade_toneladas, tipo_carreta, tipo_carreta_custom, asset_type_custom, ...dados } = assetForm;
      const tipoCarretaFinal = tipo_carreta === 'outro' ? tipo_carreta_custom.trim() : tipo_carreta;
      const { data } = await apiEmpresa.post('/fleet/assets', {
        ...dados,
        ...payloadCapacidade(capacidade_toneladas, tipoCarretaFinal),
        metadata: { ...(tipoCarretaFinal ? { tipo_carreta: tipoCarretaFinal } : {}), ...(dados.asset_type === 'other' ? { asset_type_custom: asset_type_custom.trim() } : {}) },
      });
      if (assetDocumentForm.file && data?.id) {
        const formData = new FormData();
        formData.append('document_type', assetDocumentForm.document_type || 'Documento do ativo');
        formData.append('documento', assetDocumentForm.file);
        if (assetDocumentForm.nome_documento) formData.append('nome_documento', assetDocumentForm.nome_documento);
        if (assetDocumentForm.descricao) formData.append('descricao', assetDocumentForm.descricao);
        if (assetDocumentForm.expires_at) formData.append('expires_at', assetDocumentForm.expires_at);
        formData.append('client_request_id', `fleet-doc:${data.id}:${Date.now()}`);
        await apiEmpresa.post(`/fleet/assets/${data.id}/documents`, formData);
      }
      // Limpa já para o próximo cadastro e tira filtros que esconderiam
      // o ativo recém-criado da lista.
      setAssetForm({ asset_type: 'tractor', asset_type_custom: '', internal_identifier: '', plate: '', brand: '', model: '', capacidade_toneladas: '', tipo_carreta: '', tipo_carreta_custom: '' });
      setAssetDocumentForm({ document_type: '', nome_documento: '', descricao: '', expires_at: '', file: null });
      setDocumentFileKey((key) => key + 1);
      setQ(''); setStatus(''); setAssetType('');
      identificadorRef.current?.focus();
    }, assetDocumentForm.file ? 'Ativo e documento cadastrados.' : 'Ativo cadastrado.');
  };

  // Editar capacidade/tipo da carreta já cadastrada (alimenta o cálculo da
  // chamada Uber: toneladas moram no cadastro da carreta, não no app).
  const salvarCapacidadeAtivo = (assetId: string) => {
    void runMutation(async () => {
      await apiEmpresa.patch(`/fleet/assets/${assetId}`,
        payloadCapacidade(assetEditForm.capacidade_toneladas, assetEditForm.tipo_carreta));
      await abrirAtivo(assetId);
    }, 'Capacidade da carreta atualizada.');
  };

  const criarComposicao = (event: React.FormEvent) => {
    event.preventDefault();
    void runMutation(async () => {
      const { data } = await apiEmpresa.post('/fleet/compositions', { code: compositionForm.code, name: compositionForm.name });
      if (compositionForm.asset_id && data?.id) {
        await apiEmpresa.post(`/fleet/compositions/${data.id}/members`, {
          asset_id: compositionForm.asset_id,
          member_role: compositionForm.member_role,
          position_order: 1,
        });
      }
      setCompositionForm({ code: '', name: '', asset_id: '', member_role: 'primary_power' });
    }, 'Composição montada.');
  };

  const atribuirMotorista = (event: React.FormEvent) => {
    event.preventDefault();
    const payload = driverForm.target_type === 'asset'
      ? { driver_id: driverForm.driver_id, asset_id: driverForm.target_id }
      : { driver_id: driverForm.driver_id, composition_id: driverForm.target_id };
    void runMutation(async () => {
      await apiEmpresa.post('/fleet/driver-handoffs', payload);
      setDriverForm({ driver_id: '', target_type: 'composition', target_id: '' });
    }, 'Motorista trocado com fechamento dos vínculos anteriores.');
  };

  const registrarPneu = (event: React.FormEvent) => {
    event.preventDefault();
    void runMutation(async () => {
      const { data } = await apiEmpresa.post('/fleet/tires', {
        fire_number: tireForm.fire_number,
        brand: tireForm.brand,
        model: tireForm.model,
        size: tireForm.size,
        status: 'stock',
      });
      if (tireForm.current_asset_id && data?.id) {
        await apiEmpresa.post(`/fleet/tires/${data.id}/installations`, {
          asset_id: tireForm.current_asset_id,
          position_label: tireForm.position_label,
        });
      }
      setTireForm({ fire_number: '', brand: '', model: '', size: '', current_asset_id: '', position_label: '' });
    }, 'Pneu registrado.');
  };

  const registrarManutencao = (event: React.FormEvent) => {
    event.preventDefault();
    void runMutation(async () => {
      const known = Object.entries(maintenanceCategoryLabel).find(([code, label]) => code !== 'other' && (code === maintenanceForm.category || label.toLocaleLowerCase('pt-BR') === maintenanceForm.category.trim().toLocaleLowerCase('pt-BR')));
      await apiEmpresa.post('/fleet/maintenance', { ...maintenanceForm, category: known ? known[0] : 'other', category_custom: known ? '' : maintenanceForm.category.trim() });
      setMaintenanceForm({ asset_id: '', maintenance_type: 'preventive', category: '', category_custom: '', status: 'open', supplier: '', work_order: '', cost: '', odometer_km: '', scheduled_at: '', completed_at: '', downtime_minutes: '', notes: '' });
    }, 'Manutenção registrada.');
  };

  const registrarDocumento = (event: React.FormEvent) => {
    event.preventDefault();
    void runMutation(async () => {
      if (!documentForm.file) throw new Error('missing_file');
      const formData = new FormData();
      formData.append('document_type', documentForm.document_type);
      formData.append('documento', documentForm.file);
      if (documentForm.nome_documento) formData.append('nome_documento', documentForm.nome_documento);
      if (documentForm.descricao) formData.append('descricao', documentForm.descricao);
      if (documentForm.expires_at) formData.append('expires_at', documentForm.expires_at);
      formData.append('client_request_id', `fleet-doc:${documentForm.asset_id}:${Date.now()}`);
      await apiEmpresa.post(`/fleet/assets/${documentForm.asset_id}/documents`, formData);
      setDocumentForm({ asset_id: '', document_type: '', nome_documento: '', descricao: '', expires_at: '', file: null });
      setDocumentFileKey((key) => key + 1);
    }, 'Documento enviado ao ativo.');
  };

  const registrarOdometro = (event: React.FormEvent) => {
    event.preventDefault();
    void runMutation(async () => {
      await apiEmpresa.post('/fleet/odometer-events', odometerForm);
      setOdometerForm({ asset_id: '', reading_km: '', event_type: 'manual' });
    }, 'Odômetro registrado.');
  };

  const removerPneu = (installationId: string) => {
    if (!window.confirm('Remover este pneu da posição atual?')) return;
    void runMutation(async () => {
      await apiEmpresa.patch(`/fleet/tire-installations/${installationId}/remove`, { removal_reason: 'remocao_web' });
    }, 'Pneu removido da posição.');
  };

  const comecarPelaFrota = () => {
    setPanel('asset');
    window.requestAnimationFrame(() => {
      cadastroRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      identificadorRef.current?.focus({ preventScroll: true });
    });
  };

  const tabs = [
    ['asset', 'Cadastrar ativo', Truck],
    ['composition', 'Montar composição', Boxes],
    ['driver', 'Atribuir motorista', UserRoundCheck],
    ['tire', 'Registrar pneu', Gauge],
    ['maintenance', 'Registrar manutenção', Wrench],
    ['odometer', 'Registrar odômetro', ClipboardList],
  ] as const;

  const activeDriverFor = (target: { asset_id?: string | null; composition_id?: string | null }) => {
    const assignment = overview.driver_assignments.find((item) => (
      (target.asset_id && item.asset_id === target.asset_id) || (target.composition_id && item.composition_id === target.composition_id)
    ));
    return assignment ? driverById.get(assignment.driver_id) || assignment.driver_id : 'Sem motorista ativo';
  };

  const activeDriverForAsset = (assetId: string) => {
    const direct = activeDriverFor({ asset_id: assetId });
    if (direct !== 'Sem motorista ativo') return direct;
    const composition = overview.compositions.find((item) => (item.vehicle_composition_members || [])
      .some((member) => member.asset_id === assetId && !member.valid_until));
    return composition ? activeDriverFor({ composition_id: composition.id }) : direct;
  };

  const baixarRelatorio = () => {
    const linhas = [['Data', 'Usuário', 'Ação', 'Registro', 'Detalhe'],
      ...auditEvents.map((event) => [new Date(event.occurred_at).toLocaleString('pt-BR'), event.actor_name, event.action, event.entity, event.label])];
    const csv = linhas.map((linha) => linha.map((celula) => `"${String(celula).replace(/"/g, '""')}"`).join(';')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'relatorio-auditoria-frota.csv'; link.click();
    URL.revokeObjectURL(url);
  };

  const adicionarMembro = (compositionId: string) => {
    void runMutation(async () => {
      await apiEmpresa.post(`/fleet/compositions/${compositionId}/members`, { ...memberForm, position_order: (compositionDetail?.members?.length || 0) + 1 });
      setMemberForm({ asset_id: '', member_role: 'trailer' });
      await abrirComposicao(compositionId);
    }, 'Membro adicionado à composição.');
  };

  const removerMembro = (compositionId: string, memberId: string) => {
    if (!window.confirm('Remover este ativo da composição? O histórico será mantido para auditoria.')) return;
    void runMutation(async () => {
      await apiEmpresa.patch(`/fleet/compositions/${compositionId}/members/${memberId}/end`, {});
      await abrirComposicao(compositionId);
    }, 'Membro removido da composição.');
  };

  const cancelarRegistro = (rotulo: string, action: () => Promise<unknown>) => {
    if (!window.confirm(`${rotulo}? O registro será mantido para relatório e auditoria.`)) return;
    void runMutation(action, 'Registro cancelado/arquivado com histórico preservado.');
  };

  const irParaFormulario = (destino: string) => {
    setPanel(destino);
    window.requestAnimationFrame(() => cadastroRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const concluirManutencao = (item: Maintenance) => {
    if (!window.confirm('Concluir esta manutenção? O registro será mantido para relatório e auditoria.')) return;
    void runMutation(async () => {
      await apiEmpresa.patch(`/fleet/maintenance/${item.id}`, { status: 'completed' });
    }, 'Manutenção concluída.');
  };

  const agendarManutencao = (item: Maintenance) => {
    const quando = agendamento[item.id];
    if (!quando) { setToast({ kind: 'error', text: 'Escolha a data e a hora do agendamento.' }); return; }
    void runMutation(async () => {
      await apiEmpresa.patch(`/fleet/maintenance/${item.id}`, { status: 'scheduled', scheduled_at: quando });
    }, 'Manutenção agendada.');
  };

  // Itens de cada pendência, derivados do mesmo overview que gera os contadores.
  const itensPendencia = (code: string) => {
    const emComposicao = new Set(overview.compositions.flatMap((c) => (c.vehicle_composition_members || []).filter((m) => !m.valid_until).map((m) => m.asset_id)));
    const ativosComMotorista = new Set(overview.driver_assignments.filter((a) => a.asset_id).map((a) => a.asset_id));
    const composicoesComMotorista = new Set(overview.driver_assignments.filter((a) => a.composition_id).map((a) => a.composition_id));
    const hoje = new Date();
    const vencimento = (doc: FleetDocument) => (doc.expires_at ? new Date(`${doc.expires_at}T00:00:00`).getTime() - hoje.getTime() : null);
    switch (code) {
      case 'assets_without_assignment':
        return overview.assets.filter((a) => a.status === 'active' && !emComposicao.has(a.id) && !ativosComMotorista.has(a.id))
          .map((asset) => ({ id: asset.id, titulo: assetLabel(asset), detalhe: `${assetTypeDisplay(asset)} · ${statusLabel[asset.status] || asset.status} · sem composição e sem motorista`, asset }));
      case 'compositions_without_driver':
        return overview.compositions.filter((c) => c.status === 'active' && !composicoesComMotorista.has(c.id))
          .map((composition) => ({ id: composition.id, titulo: composition.code, detalhe: `${(composition.vehicle_composition_members || []).filter((m) => !m.valid_until).length} ativo(s) vinculados · sem motorista ativo`, composition }));
      case 'maintenance_open':
      case 'maintenance_scheduled':
        return overview.maintenance.filter((m) => m.status === (code === 'maintenance_open' ? 'open' : 'scheduled'))
          .map((maintenance) => ({ id: maintenance.id, titulo: `${maintenanceCategoryDisplay(maintenance)}${maintenance.work_order ? ` · OS ${maintenance.work_order}` : ''}`, detalhe: `${assetLabel(assetById.get(maintenance.asset_id))} · ${statusLabel[maintenance.status] || maintenance.status}${maintenance.scheduled_at ? ` · agendada para ${shortDate(maintenance.scheduled_at)}` : ''}${maintenance.supplier ? ` · ${maintenance.supplier}` : ''}`, maintenance }));
      case 'documents_expired':
      case 'documents_expiring':
        return overview.documents.filter((doc) => { const diff = vencimento(doc); return diff !== null && (code === 'documents_expired' ? diff < 0 : diff >= 0 && diff <= 1000 * 60 * 60 * 24 * 30); })
          .map((documento) => ({ id: documento.id, titulo: documento.nome_documento || documento.nome_arquivo || documento.document_type, detalhe: `${assetLabel(assetById.get(documento.asset_id))} · ${documento.document_type} · vencimento ${shortDate(documento.expires_at)}`, documento }));
      default:
        return [];
    }
  };

  const hasFleetData = overview.assets.length > 0 || overview.compositions.length > 0 || overview.tires.length > 0 || overview.maintenance.length > 0;

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4">
      {toast && (
        <div role="status" className={`fixed left-4 right-4 top-20 z-30 sm:left-auto sm:right-6 rounded-lg px-4 py-3 text-sm font-semibold shadow ${toast.kind === 'ok' ? 'bg-green-700 text-white' : 'bg-red-600 text-white'}`}>
          {toast.text}
        </div>
      )}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Truck className="text-green-700" size={24} aria-hidden="true" />
            <h1 className="text-2xl font-bold text-gray-900">Frota</h1>
          </div>
          <p className="mt-1 text-sm text-gray-500">Disponibilidade, pendências, composições, ativos, pneus e manutenção.</p>
        </div>
        <div className="grid gap-2 sm:grid-cols-[minmax(190px,1fr)_150px_150px_auto]">
          {isSuper && (
            <label className="text-xs font-medium text-gray-600">
              Empresa da frota
              <SearchableSelect value={empresaId} onChange={(value) => { setEmpresaId(value); fecharDetalhe(); }} placeholder="Buscar empresa" options={[{ value: '', label: 'Minha empresa (plataforma)' }, ...empresas.map((empresa) => ({ value: empresa.id, label: empresa.nome }))]} />
            </label>
          )}
          <label className="relative text-xs font-medium text-gray-600">
            Buscar
            <Search className="pointer-events-none absolute bottom-2.5 left-2 text-gray-400" size={14} aria-hidden="true" />
            <input value={q} onChange={(event) => setQ(event.target.value)} placeholder="Placa, código ou identificador" className="mt-1 w-full rounded-lg border border-gray-300 py-2 pl-8 pr-3 text-sm" />
          </label>
          <label className="text-xs font-medium text-gray-600">
            Status
            <select value={status} onChange={(event) => setStatus(event.target.value)} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
              <option value="">Todos</option>
              <option value="active">Ativo</option>
              <option value="maintenance">Manutenção</option>
              <option value="inactive">Inativo</option>
              <option value="archived">Arquivado</option>
            </select>
          </label>
          <label className="text-xs font-medium text-gray-600">
            Tipo
            <select value={assetType} onChange={(event) => setAssetType(event.target.value)} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
              <option value="">Todos</option>
              {Object.entries(assetTypeLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <button onClick={() => void carregar()} disabled={loading} className="mt-5 inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> Atualizar
          </button>
        </div>
      </div>

      {erro && (
        <div role="alert" className="rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
          {erro}
        </div>
      )}

      <section aria-labelledby="resumo-frota">
        <h2 id="resumo-frota" className="mb-2 text-sm font-bold uppercase text-gray-500">Resumo Operacional</h2>
        {/* Grade adaptativa pela largura real do conteúdo (sidebar aberta/recolhida,
            qualquer tela): cada card mantém largura mínima para o título caber em
            até duas linhas; sem isso, 8 colunas fixas estreitavam os cards e os
            títulos quebravam de forma desigual. */}
        <div
          data-testid="fleet-summary-grid"
          className="grid gap-3"
          style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(160px, 100%), 1fr))' }}
        >
          {metricCards.map(([key, label, Icon]) => (
            <div
              key={key}
              data-testid="fleet-summary-card"
              className="rounded-lg border border-gray-200 bg-white p-4"
              style={{ display: 'grid', gridTemplateRows: '36px 1fr', height: '100%', minHeight: 104 }}
            >
              <div className="text-xs font-semibold text-gray-500" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, height: 36 }}>
                <span
                  data-testid="fleet-summary-icon-slot"
                  style={{ display: 'inline-flex', width: 20, height: 20, flex: '0 0 20px', alignItems: 'center', justifyContent: 'center' }}
                >
                  <Icon size={18} strokeWidth={2.25} aria-hidden="true" style={{ display: 'block', width: 18, height: 18, flexShrink: 0 }} />
                </span>
                <span style={{ display: 'block', minHeight: 32, lineHeight: '16px', overflowWrap: 'normal', wordBreak: 'normal', hyphens: 'none' }}>{label}</span>
              </div>
              <p className="text-2xl font-bold text-gray-900" style={{ alignSelf: 'end', lineHeight: '32px', paddingTop: 8 }}>{overview.summary[key]}</p>
            </div>
          ))}
        </div>
      </section>

      {!loading && !erro && !hasFleetData && (
        <section className="rounded-lg border border-dashed border-green-300 bg-green-50 p-6">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="text-lg font-bold text-green-900">{canManage ? 'Cadastre o primeiro ativo' : 'Nenhum ativo cadastrado ainda'}</h2>
              <p className="mt-1 text-sm text-green-800">{canManage
                ? 'Depois monte uma composição para transformar a base da frota em operação diária. Informe a capacidade em toneladas da carreta: é ela que a Mesa de Frete usa para calcular quantos caminhões são necessários.'
                : 'Seu perfil só consulta a frota. Peça ao Gestor ou ao Gerente de Frota para cadastrar a carreta/ativo com a capacidade em toneladas e vincular ao motorista — sem isso, a Mesa de Frete lança com vagas estimadas, sem o cálculo exato de caminhões.'}</p>
            </div>
            {canManage && (
              <button type="button" onClick={comecarPelaFrota} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800">
                <Plus size={16} /> Começar pela frota
              </button>
            )}
          </div>
        </section>
      )}

      <section id="secao-pendencias-frota" aria-labelledby="pendencias-frota" className="scroll-mt-24 rounded-lg border border-gray-200 bg-white p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 id="pendencias-frota" className="text-lg font-bold text-gray-900">Pendências</h2>
          <AlertTriangle className={overview.attention.length ? 'text-amber-600' : 'text-green-600'} size={20} aria-hidden="true" />
        </div>
        <p className="mt-1 text-sm text-gray-500">Toque em uma pendência para ver os itens afetados e resolver direto daqui.</p>
        <div className="mt-3 grid gap-2 md:grid-cols-3">
          {overview.attention.length === 0 ? (
            <div className="rounded-lg border border-green-100 bg-green-50 px-3 py-3 text-sm font-semibold text-green-800">Nenhuma exceção operacional ativa.</div>
          ) : overview.attention.map((item) => (
            <button
              key={item.code}
              type="button"
              aria-expanded={pendenciaAberta === item.code}
              aria-controls={`pendencia-${item.code}`}
              onClick={() => setPendenciaAberta(pendenciaAberta === item.code ? null : item.code)}
              className={`rounded-lg border px-3 py-3 text-left transition hover:border-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${pendenciaAberta === item.code ? 'border-amber-400 bg-amber-100' : 'border-amber-100 bg-amber-50'}`}
            >
              <span className="block text-sm font-bold text-amber-900">{item.label}</span>
              <span className="block text-2xl font-bold text-amber-700">{item.count}</span>
              <span className="mt-1 block text-xs font-semibold text-amber-800">{pendenciaAberta === item.code ? 'Fechar itens' : 'Ver itens e resolver'} {pendenciaAberta === item.code ? '▴' : '▾'}</span>
            </button>
          ))}
        </div>
        {overview.attention.filter((item) => item.code === pendenciaAberta).map((item) => (
          <div key={item.code} id={`pendencia-${item.code}`} className="mt-3 rounded-lg border border-amber-200 bg-white">
            <h3 className="border-b border-amber-100 px-4 py-3 text-sm font-bold text-gray-900">{item.label} ({item.count})</h3>
            <ul className="divide-y divide-gray-100">
              {itensPendencia(item.code).length === 0 && (
                <li className="px-4 py-3 text-sm text-gray-500">Nenhum item detalhado disponível no momento. Atualize a página para conferir.</li>
              )}
              {itensPendencia(item.code).map((registro) => (
                <li key={registro.id} className="flex flex-col gap-3 px-4 py-3 md:flex-row md:items-center md:justify-between">
                  <div>
                    <p className="font-bold text-gray-900">{registro.titulo}</p>
                    <p className="text-sm text-gray-600">{registro.detalhe}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {'asset' in registro && registro.asset && (
                      <>
                        {canManage && <button type="button" onClick={() => { setDriverForm({ driver_id: '', target_type: 'asset', target_id: registro.asset!.id }); irParaFormulario('driver'); }} className="rounded-lg bg-green-700 px-3 py-2 text-sm font-semibold text-white hover:bg-green-800">Atribuir motorista</button>}
                        {canManage && <button type="button" onClick={() => { setCompositionForm({ code: '', name: '', asset_id: registro.asset!.id, member_role: 'primary_power' }); irParaFormulario('composition'); }} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">Montar composição</button>}
                        <button type="button" onClick={() => abrirAtivo(registro.asset!.id)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">Ver ativo</button>
                      </>
                    )}
                    {'composition' in registro && registro.composition && (
                      <>
                        {canManage && <button type="button" onClick={() => { setDriverForm({ driver_id: '', target_type: 'composition', target_id: registro.composition!.id }); irParaFormulario('driver'); }} className="rounded-lg bg-green-700 px-3 py-2 text-sm font-semibold text-white hover:bg-green-800">Atribuir motorista</button>}
                        <button type="button" onClick={() => abrirComposicao(registro.composition!.id)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">Ver composição</button>
                      </>
                    )}
                    {'maintenance' in registro && registro.maintenance && (
                      <>
                        <button type="button" onClick={() => abrirAtivo(registro.maintenance!.asset_id)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">Ver ativo</button>
                        {canManage && (
                          <>
                            <label className="text-xs font-medium text-gray-600">Agendar para
                              <input type="datetime-local" aria-label={`Data e hora para agendar ${registro.titulo}`} value={agendamento[registro.maintenance.id] || ''} onChange={(event) => setAgendamento({ ...agendamento, [registro.maintenance!.id]: event.target.value })} className="ml-2 rounded-lg border border-gray-300 px-2 py-2 text-sm" />
                            </label>
                            <button type="button" disabled={saving} onClick={() => agendarManutencao(registro.maintenance!)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">{registro.maintenance.status === 'scheduled' ? 'Reagendar' : 'Agendar'}</button>
                            <button type="button" disabled={saving} onClick={() => concluirManutencao(registro.maintenance!)} className="rounded-lg bg-green-700 px-3 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60">Concluir</button>
                          </>
                        )}
                      </>
                    )}
                    {'documento' in registro && registro.documento && (
                      <>
                        <button type="button" onClick={() => visualizarDocumento(registro.documento!)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">Ver documento</button>
                        <button type="button" onClick={() => abrirAtivo(registro.documento!.asset_id)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">Ver ativo</button>
                        {canManage && <button type="button" onClick={() => { setDocumentForm({ asset_id: registro.documento!.asset_id, document_type: registro.documento!.document_type, nome_documento: registro.documento!.nome_documento || '', descricao: '', expires_at: '', file: null }); setDocumentoParaExistente(true); irParaFormulario('asset'); }} className="rounded-lg bg-green-700 px-3 py-2 text-sm font-semibold text-white hover:bg-green-800">Substituir documento</button>}
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      {canManage && (
        <section ref={cadastroRef} id="cadastro-frota" className="scroll-mt-24 rounded-lg border border-gray-200 bg-white p-4">
          <div className="mb-3 flex flex-wrap gap-2">
            {tabs.map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setPanel(id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold ${panel === id ? 'bg-gray-900 text-white' : 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50'}`}
              >
                <Icon size={16} aria-hidden="true" /> {label}
              </button>
            ))}
          </div>

          {panel === 'asset' && (
            <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Modo de cadastro do ativo">
              <button type="button" aria-pressed={!documentoParaExistente} onClick={() => setDocumentoParaExistente(false)} className={`rounded-lg px-3 py-2 text-sm font-semibold ${!documentoParaExistente ? 'bg-green-700 text-white' : 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50'}`}>Novo ativo</button>
              <button type="button" aria-pressed={documentoParaExistente} onClick={() => setDocumentoParaExistente(true)} className={`rounded-lg px-3 py-2 text-sm font-semibold ${documentoParaExistente ? 'bg-green-700 text-white' : 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50'}`}>Documento para ativo já cadastrado</button>
            </div>
          )}

          {panel === 'asset' && !documentoParaExistente && (
            <form onSubmit={criarAtivo} className="grid gap-3 md:grid-cols-6">
              <select value={assetForm.asset_type} onChange={(event) => setAssetForm({ ...assetForm, asset_type: event.target.value })} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                {Object.entries(assetTypeLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              {assetForm.asset_type === 'other' && <input required value={assetForm.asset_type_custom} onChange={(event) => setAssetForm({ ...assetForm, asset_type_custom: event.target.value })} placeholder="Digite o tipo do ativo" aria-label="Digite o tipo do ativo" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />}
              <input ref={identificadorRef} required value={assetForm.internal_identifier} onChange={(event) => setAssetForm({ ...assetForm, internal_identifier: event.target.value })} placeholder="Identificador interno" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={assetForm.plate} onChange={(event) => setAssetForm({ ...assetForm, plate: event.target.value.toUpperCase() })} placeholder="Placa" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={assetForm.brand} onChange={(event) => setAssetForm({ ...assetForm, brand: event.target.value })} placeholder="Marca" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={assetForm.model} onChange={(event) => setAssetForm({ ...assetForm, model: event.target.value })} placeholder="Modelo" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={assetForm.capacidade_toneladas} onChange={(event) => setAssetForm({ ...assetForm, capacidade_toneladas: event.target.value })} placeholder="Capacidade (t)" inputMode="decimal" aria-label="Capacidade da carreta em toneladas" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <select value={assetForm.tipo_carreta} onChange={(event) => setAssetForm({ ...assetForm, tipo_carreta: event.target.value })} aria-label="Tipo de carreta" className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                <option value="">Tipo de carreta</option>
                <option value="graneleiro">Graneleiro</option>
                <option value="basculante">Basculante</option>
                <option value="tanque">Tanque</option>
                <option value="sider">Sider</option>
                <option value="baú">Baú</option>
                <option value="plataforma">Plataforma</option>
                <option value="outro">Outro (digitar)</option>
              </select>
{assetForm.tipo_carreta === 'outro' && <input required value={assetForm.tipo_carreta_custom} onChange={(event) => setAssetForm({ ...assetForm, tipo_carreta_custom: event.target.value })} placeholder="Digite o tipo de carreta" aria-label="Digite o tipo de carreta" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />}
              <fieldset className="grid gap-3 rounded-lg border border-gray-200 p-3 md:col-span-6 md:grid-cols-5">
                <legend className="px-1 text-sm font-bold text-gray-800">Documentos do ativo (opcional)</legend>
                <input value={assetDocumentForm.document_type} onChange={(event) => setAssetDocumentForm({ ...assetDocumentForm, document_type: event.target.value })} placeholder="Tipo de documento" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                <input value={assetDocumentForm.nome_documento} onChange={(event) => setAssetDocumentForm({ ...assetDocumentForm, nome_documento: event.target.value })} placeholder="Nome do documento" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                <input value={assetDocumentForm.descricao} onChange={(event) => setAssetDocumentForm({ ...assetDocumentForm, descricao: event.target.value })} placeholder="Descrição" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                <label className="text-xs font-medium text-gray-600">Data de vencimento<input type="date" value={assetDocumentForm.expires_at} onChange={(event) => setAssetDocumentForm({ ...assetDocumentForm, expires_at: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" /></label>
                <input key={`asset-doc-${documentFileKey}`} type="file" accept=".pdf,.xml,image/jpeg,image/png,image/webp" aria-label="Arquivo do documento do ativo" onChange={(event) => setAssetDocumentForm({ ...assetDocumentForm, file: event.target.files?.[0] || null })} className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              </fieldset>
              <button disabled={saving} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60"><Plus size={16} /> Salvar ativo{assetDocumentForm.file ? ' e documento' : ''}</button>
            </form>
          )}

          {panel === 'composition' && (
            <form onSubmit={criarComposicao} className="grid gap-3 md:grid-cols-5">
              <input required value={compositionForm.code} onChange={(event) => setCompositionForm({ ...compositionForm, code: event.target.value })} placeholder="Código da composição" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={compositionForm.name} onChange={(event) => setCompositionForm({ ...compositionForm, name: event.target.value })} placeholder="Nome operacional" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <SearchableSelect value={compositionForm.asset_id} onChange={(value) => setCompositionForm({ ...compositionForm, asset_id: value })} placeholder="Buscar ativo" options={[{ value: '', label: 'Adicionar ativo depois' }, ...overview.assets.map((asset) => ({ value: asset.id, label: assetLabel(asset) }))]} />
              <select value={compositionForm.member_role} onChange={(event) => setCompositionForm({ ...compositionForm, member_role: event.target.value })} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                <option value="primary_power">Tração principal</option>
                <option value="trailer">Carreta</option>
                <option value="dolly">Dolly</option>
                <option value="implement">Implemento</option>
                <option value="accessory">Acessório</option>
              </select>
              <button disabled={saving} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60"><Boxes size={16} /> Montar</button>
            </form>
          )}

          {panel === 'driver' && (
            <form onSubmit={atribuirMotorista} className="grid gap-3 md:grid-cols-4">
              <SearchableSelect required value={driverForm.driver_id} onChange={(value) => setDriverForm({ ...driverForm, driver_id: value })} placeholder="Buscar motorista" ariaLabel="Buscar motorista" options={motoristas.map((motorista) => ({ value: motorista.id, label: motorista.nome }))} />
              <select value={driverForm.target_type} onChange={(event) => setDriverForm({ ...driverForm, target_type: event.target.value, target_id: '' })} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                <option value="composition">Composição</option>
                <option value="asset">Ativo isolado</option>
              </select>
              <SearchableSelect required value={driverForm.target_id} onChange={(value) => setDriverForm({ ...driverForm, target_id: value })} placeholder="Buscar destino" options={driverForm.target_type === 'asset' ? overview.assets.map((asset) => ({ value: asset.id, label: assetLabel(asset) })) : overview.compositions.map((composition) => ({ value: composition.id, label: composition.code }))} />
              <button disabled={saving} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60"><UserRoundCheck size={16} /> Atribuir</button>
            </form>
          )}

          {panel === 'tire' && (
            <form onSubmit={registrarPneu} className="grid gap-3 md:grid-cols-7">
              <input required value={tireForm.fire_number} onChange={(event) => setTireForm({ ...tireForm, fire_number: event.target.value })} placeholder="Número de fogo" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={tireForm.brand} onChange={(event) => setTireForm({ ...tireForm, brand: event.target.value })} placeholder="Marca" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={tireForm.model} onChange={(event) => setTireForm({ ...tireForm, model: event.target.value })} placeholder="Modelo" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={tireForm.size} onChange={(event) => setTireForm({ ...tireForm, size: event.target.value })} placeholder="Medida" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <SearchableSelect value={tireForm.current_asset_id} onChange={(value) => setTireForm({ ...tireForm, current_asset_id: value })} placeholder="Buscar ativo ou estoque" options={[{ value: '', label: 'Estoque' }, ...overview.assets.map((asset) => ({ value: asset.id, label: assetLabel(asset) }))]} />
              <input required={Boolean(tireForm.current_asset_id)} value={tireForm.position_label} onChange={(event) => setTireForm({ ...tireForm, position_label: event.target.value })} placeholder="Posição do pneu" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <button disabled={saving} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60"><Gauge size={16} /> Registrar</button>
            </form>
          )}

          {panel === 'maintenance' && (
            <form onSubmit={registrarManutencao} className="grid gap-3 md:grid-cols-6">
              <SearchableSelect required value={maintenanceForm.asset_id} onChange={(value) => setMaintenanceForm({ ...maintenanceForm, asset_id: value })} placeholder="Buscar ativo" options={overview.assets.map((asset) => ({ value: asset.id, label: assetLabel(asset) }))} />
              <select value={maintenanceForm.maintenance_type} onChange={(event) => setMaintenanceForm({ ...maintenanceForm, maintenance_type: event.target.value })} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                <option value="preventive">Preventiva</option>
                <option value="corrective">Corretiva</option>
              </select>
              <><input required list="partes-manutencao" value={maintenanceForm.category} onChange={(event) => setMaintenanceForm({ ...maintenanceForm, category: event.target.value })} placeholder="Digite a parte/peça (ex.: turbina)" aria-label="Parte ou peça da manutenção" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" /><datalist id="partes-manutencao">{Object.entries(maintenanceCategoryLabel).filter(([code]) => code !== 'other').map(([code, label]) => <option key={code} value={label} />)}</datalist></>
              <select value={maintenanceForm.status} onChange={(event) => setMaintenanceForm({ ...maintenanceForm, status: event.target.value })} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                <option value="open">Aberta</option>
                <option value="scheduled">Agendada</option>
                <option value="completed">Concluída</option>
                <option value="cancelled">Cancelada</option>
              </select>
              <input value={maintenanceForm.work_order} onChange={(event) => setMaintenanceForm({ ...maintenanceForm, work_order: event.target.value })} placeholder="Ordem de serviço (OS)" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={maintenanceForm.supplier} onChange={(event) => setMaintenanceForm({ ...maintenanceForm, supplier: event.target.value })} placeholder="Fornecedor" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input type="number" min="0" step="0.01" value={maintenanceForm.cost} onChange={(event) => setMaintenanceForm({ ...maintenanceForm, cost: event.target.value })} placeholder="Custo (R$)" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input type="number" min="0" step="0.1" value={maintenanceForm.odometer_km} onChange={(event) => setMaintenanceForm({ ...maintenanceForm, odometer_km: event.target.value })} placeholder="Odômetro (km)" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <label className="text-xs font-medium text-gray-600">Data e hora agendada
                <input type="datetime-local" value={maintenanceForm.scheduled_at} onChange={(event) => setMaintenanceForm({ ...maintenanceForm, scheduled_at: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              </label>
              <label className="text-xs font-medium text-gray-600">Data e hora de conclusão
                <input type="datetime-local" value={maintenanceForm.completed_at} onChange={(event) => setMaintenanceForm({ ...maintenanceForm, completed_at: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              </label>
              <input type="number" min="0" step="1" value={maintenanceForm.downtime_minutes} onChange={(event) => setMaintenanceForm({ ...maintenanceForm, downtime_minutes: event.target.value })} placeholder="Tempo de parada (minutos)" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={maintenanceForm.notes} onChange={(event) => setMaintenanceForm({ ...maintenanceForm, notes: event.target.value })} placeholder="Observação" className="rounded-lg border border-gray-300 px-3 py-2 text-sm md:col-span-2" />
              <button disabled={saving} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60"><Wrench size={16} /> Registrar</button>
            </form>
          )}

          {panel === 'asset' && documentoParaExistente && (
            <form onSubmit={registrarDocumento} className="grid gap-3 md:grid-cols-6">
              <SearchableSelect required value={documentForm.asset_id} onChange={(value) => setDocumentForm({ ...documentForm, asset_id: value })} placeholder="Buscar ativo já cadastrado" options={overview.assets.map((asset) => ({ value: asset.id, label: assetLabel(asset) }))} />
              <input required value={documentForm.document_type} onChange={(event) => setDocumentForm({ ...documentForm, document_type: event.target.value })} placeholder="Tipo de documento" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={documentForm.nome_documento} onChange={(event) => setDocumentForm({ ...documentForm, nome_documento: event.target.value })} placeholder="Nome do documento" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <input value={documentForm.descricao} onChange={(event) => setDocumentForm({ ...documentForm, descricao: event.target.value })} placeholder="Descrição" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <label className="text-xs font-medium text-gray-600">Data de vencimento
                <input type="date" value={documentForm.expires_at} onChange={(event) => setDocumentForm({ ...documentForm, expires_at: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              </label>
              <input key={documentFileKey} required type="file" accept=".pdf,.xml,image/jpeg,image/png,image/webp" onChange={(event) => setDocumentForm({ ...documentForm, file: event.target.files?.[0] || null })} className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <button disabled={saving} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60 md:col-span-6"><FileText size={16} /> Enviar documento</button>
            </form>
          )}

          {panel === 'odometer' && (
            <form onSubmit={registrarOdometro} className="grid gap-3 md:grid-cols-4">
              <SearchableSelect required value={odometerForm.asset_id} onChange={(value) => setOdometerForm({ ...odometerForm, asset_id: value })} placeholder="Buscar ativo" options={overview.assets.map((asset) => ({ value: asset.id, label: assetLabel(asset) }))} />
              <input required type="number" min="0" step="0.1" value={odometerForm.reading_km} onChange={(event) => setOdometerForm({ ...odometerForm, reading_km: event.target.value })} placeholder="Leitura km" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              <select value={odometerForm.event_type} onChange={(event) => setOdometerForm({ ...odometerForm, event_type: event.target.value })} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                <option value="manual">Manual</option>
                <option value="check_in">Check-in</option>
                <option value="check_out">Check-out</option>
                <option value="correction">Correção</option>
              </select>
              <button disabled={saving} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60"><ClipboardList size={16} /> Registrar</button>
            </form>
          )}
        </section>
      )}

      <section aria-labelledby="composicoes-frota" className="rounded-lg border border-gray-200 bg-white">
        <div className="border-b border-gray-100 px-4 py-3">
          <h2 id="composicoes-frota" className="text-lg font-bold text-gray-900">Composições</h2>
        </div>
        <div className="divide-y divide-gray-100">
          {overview.compositions.length === 0 ? (
            <p className="p-6 text-sm text-gray-500">Nenhuma composição cadastrada.</p>
          ) : overview.compositions.map((composition) => (
            <div key={composition.id} className="grid gap-3 px-4 py-3 md:grid-cols-[1.1fr_1.2fr_1fr_auto] md:items-center">
              <div>
                <p className="font-bold text-gray-900">{composition.code}</p>
                <p className="text-sm text-gray-500">{composition.name || 'Sem nome operacional'}</p>
              </div>
              <p className="text-sm text-gray-700">
                {(composition.vehicle_composition_members || []).filter((member) => !member.valid_until).length} ativo(s) vinculados
              </p>
              <p className="text-sm font-semibold text-gray-700">{activeDriverFor({ composition_id: composition.id })}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => { void abrirComposicao(composition.id); }} className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">
                  <Eye size={16} /> Detalhar
                </button>
                {canDelete && composition.status !== 'archived' && (
                  <button type="button" onClick={() => cancelarRegistro('Cancelar esta composição', () => apiEmpresa.delete(`/fleet/compositions/${composition.id}`))} className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50">
                    <Trash2 size={16} /> Cancelar
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="ativos-frota" className="rounded-lg border border-gray-200 bg-white">
        <div className="border-b border-gray-100 px-4 py-3">
          <h2 id="ativos-frota" className="text-lg font-bold text-gray-900">Ativos</h2>
        </div>
        <div className="divide-y divide-gray-100">
          {overview.assets.length === 0 ? (
            <p className="p-6 text-sm text-gray-500">Nenhum ativo encontrado.</p>
          ) : overview.assets.map((asset) => (
            <div key={asset.id} className="grid gap-3 px-4 py-3 md:grid-cols-[1.2fr_1fr_1fr_1fr_auto] md:items-center">
              <div>
                <p className="font-bold text-gray-900">{assetLabel(asset)}</p>
                <p className="text-sm text-gray-500">{assetTypeDisplay(asset)}</p>
              </div>
              <p className="text-sm text-gray-700">{[asset.brand, asset.model].filter(Boolean).join(' ') || '-'}</p>
              <p className="text-sm font-semibold text-gray-700">{statusLabel[asset.status] || asset.status}</p>
              <p className="text-sm text-gray-600">{activeDriverForAsset(asset.id)}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => { void abrirAtivo(asset.id); }} className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">
                  <Eye size={16} /> Detalhar
                </button>
                {canDelete && asset.status !== 'archived' && (
                  <button type="button" onClick={() => cancelarRegistro('Arquivar este ativo', () => apiEmpresa.delete(`/fleet/assets/${asset.id}`))} className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50">
                    <Trash2 size={16} /> Arquivar
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="grid gap-5 xl:grid-cols-2">
        <section aria-labelledby="pneus-frota" className="rounded-lg border border-gray-200 bg-white">
          <div className="border-b border-gray-100 px-4 py-3">
            <h2 id="pneus-frota" className="text-lg font-bold text-gray-900">Pneus</h2>
          </div>
          <div className="divide-y divide-gray-100">
            {overview.tires.length === 0 ? (
              <p className="p-6 text-sm text-gray-500">Nenhum pneu registrado.</p>
            ) : overview.tires.map((tire) => (
              <div key={tire.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-gray-900">{tire.fire_number}</p>
                  <span className="rounded-full bg-gray-100 px-2 py-1 text-xs font-semibold text-gray-700">{statusLabel[tire.status] || tire.status}</span>
                </div>
                <p className="mt-1 text-sm text-gray-600">{[tire.brand, tire.model, tire.size].filter(Boolean).join(' - ') || '-'}</p>
                <p className="mt-1 text-xs text-gray-500">Ativo atual: {assetLabel(assetById.get(tire.current_asset_id || ''))}</p>
                <div className="mt-2 space-y-1">
                  {(tire.tire_installations || []).slice(0, 3).map((installation) => (
                    <div key={installation.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">
                      <span>{assetLabel(assetById.get(installation.asset_id))} / {installation.position_label} / {installation.removed_at ? `removido em ${shortDate(installation.removed_at)}` : 'instalado'}</span>
                      {canDelete && !installation.removed_at && (
                        <button type="button" onClick={() => removerPneu(installation.id)} className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-2 py-1 font-semibold text-gray-700 hover:bg-gray-100">
                          <Trash2 size={13} /> Remover
                        </button>
                      )}
                    </div>
                  ))}
                  {(tire.tire_events || []).slice(0, 2).map((event) => (
                    <p key={event.id} className="text-xs text-gray-500">{event.event_type} em {shortDate(event.occurred_at)}{event.reason ? ` - ${event.reason}` : ''}</p>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="manutencoes-frota" className="rounded-lg border border-gray-200 bg-white">
          <div className="border-b border-gray-100 px-4 py-3">
            <h2 id="manutencoes-frota" className="text-lg font-bold text-gray-900">Manutenções</h2>
          </div>
          <div className="divide-y divide-gray-100">
            {overview.maintenance.length === 0 ? (
              <p className="p-6 text-sm text-gray-500">Nenhuma manutenção registrada.</p>
            ) : overview.maintenance.map((item) => (
              <div key={item.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-gray-900">{maintenanceCategoryDisplay(item)}</p>
                  <span className="rounded-full bg-gray-100 px-2 py-1 text-xs font-semibold text-gray-700">{statusLabel[item.status] || item.status}</span>
                </div>
                <p className="mt-1 text-sm text-gray-600">{assetLabel(assetById.get(item.asset_id))} - {item.supplier || 'Fornecedor não informado'}</p>
                <p className="mt-1 text-xs text-gray-500">OS: {item.work_order || 'não informada'} · {item.status === 'scheduled' ? `Agendada para ${shortDate(item.scheduled_at)}` : `Criada em ${shortDate(item.created_at)}`}</p>
                {item.notes && <p className="mt-1 text-xs text-gray-500">{item.notes}</p>}
                {canDelete && !['cancelled', 'completed'].includes(item.status) && (
                  <button type="button" onClick={() => cancelarRegistro('Cancelar esta manutenção', () => apiEmpresa.patch(`/fleet/maintenance/${item.id}/cancel`, {}))} className="mt-2 inline-flex items-center gap-1 rounded-lg border border-red-200 px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50">
                    <Trash2 size={13} /> Cancelar manutenção
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>

      <section aria-labelledby="auditoria-frota" className="rounded-lg border border-gray-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-4 py-3">
          <h2 id="auditoria-frota" className="text-lg font-bold text-gray-900">Histórico e auditoria</h2>
          <button type="button" onClick={baixarRelatorio} disabled={auditEvents.length === 0} className="inline-flex items-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">
            <FileText size={16} /> Baixar relatório da frota (CSV)
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-[640px] w-full text-left text-sm">
            <thead className="bg-gray-50 text-xs uppercase text-gray-500">
              <tr><th className="px-4 py-2">Data</th><th className="px-4 py-2">Usuário</th><th className="px-4 py-2">Ação</th><th className="px-4 py-2">Registro</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {auditEvents.length === 0 ? (
                <tr><td colSpan={4} className="px-4 py-6 text-gray-500">Nenhum evento de auditoria registrado.</td></tr>
              ) : auditEvents.slice(0, 30).map((event) => (
                <tr key={event.id}>
                  <td className="whitespace-nowrap px-4 py-2 text-gray-600">{new Date(event.occurred_at).toLocaleString('pt-BR')}</td>
                  <td className="px-4 py-2 text-gray-700">{event.actor_name}</td>
                  <td className="px-4 py-2 font-semibold text-gray-800">{event.action}</td>
                  <td className="px-4 py-2 text-gray-700">{event.entity}: {event.label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {(assetDetail || compositionDetail || detailLoading) && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-3" role="dialog" aria-modal="true" onClick={(event) => { if (event.target === event.currentTarget) fecharDetalhe(); }}>
          <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3">
              <div>
                <p className="text-lg font-bold text-gray-900">
                  {assetDetail ? assetLabel(assetDetail.asset) : compositionDetail?.composition.code || 'Detalhe'}
                </p>
                <p className="text-xs font-semibold text-gray-500">
                  {assetDetail ? 'Ativo Fleet' : 'Composição Fleet'}
                </p>
              </div>
              <button type="button" onClick={fecharDetalhe} className="rounded-lg p-2 text-gray-600 hover:bg-gray-100" aria-label="Fechar">
                <X size={18} />
              </button>
            </div>
            <div className="overflow-y-auto p-4">
              {detailLoading && <p className="text-sm font-semibold text-gray-500">Carregando detalhe...</p>}

              {assetDetail && !detailLoading && (
                <div className="grid gap-4 lg:grid-cols-2">
                  <section className="rounded-lg border border-gray-200 p-4">
                    <h3 className="font-bold text-gray-900">Operação</h3>
                    <dl className="mt-3 grid gap-2 text-sm">
                      <div className="flex justify-between gap-3"><dt className="text-gray-500">Status</dt><dd className="font-semibold text-gray-800">{statusLabel[assetDetail.asset.status] || assetDetail.asset.status}</dd></div>
                      <div className="flex justify-between gap-3"><dt className="text-gray-500">Tipo</dt><dd className="font-semibold text-gray-800">{assetTypeDisplay(assetDetail.asset)}</dd></div>
                      <div className="flex justify-between gap-3"><dt className="text-gray-500">Motorista atual</dt><dd className="font-semibold text-gray-800">{activeDriverForAsset(assetDetail.asset.id)}</dd></div>
                      <div className="flex justify-between gap-3"><dt className="text-gray-500">Capacidade</dt><dd className="font-semibold text-gray-800">{assetDetail.asset.useful_capacity_kg ? `${(Number(assetDetail.asset.useful_capacity_kg) / 1000).toLocaleString('pt-BR')} t` : 'Não cadastrada'}</dd></div>
                      <div className="flex justify-between gap-3"><dt className="text-gray-500">Tipo de carreta</dt><dd className="font-semibold text-gray-800">{assetDetail.asset.metadata?.tipo_carreta || assetDetail.asset.metadata?.equipamento || 'Não cadastrado'}</dd></div>
                      <div className="flex justify-between gap-3"><dt className="text-gray-500">Composição atual</dt><dd className="text-right font-semibold text-gray-800">{(assetDetail.current_compositions || []).map((member) => member.vehicle_compositions?.code || member.composition_id).filter(Boolean).join(', ') || 'Sem composição atual'}</dd></div>
                    </dl>
                    {canManage && (
                      <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                        <input value={assetEditForm.capacidade_toneladas} onChange={(event) => setAssetEditForm({ ...assetEditForm, capacidade_toneladas: event.target.value })} placeholder="Capacidade (t)" inputMode="decimal" aria-label="Capacidade da carreta em toneladas" className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                        <select value={assetEditForm.tipo_carreta} onChange={(event) => setAssetEditForm({ ...assetEditForm, tipo_carreta: event.target.value })} aria-label="Tipo de carreta" className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                          <option value="">Tipo de carreta</option>
                          <option value="graneleiro">Graneleiro</option>
                          <option value="basculante">Basculante</option>
                          <option value="tanque">Tanque</option>
                          <option value="sider">Sider</option>
                          <option value="baú">Baú</option>
                          <option value="plataforma">Plataforma</option>
                        </select>
                        <button type="button" disabled={saving} onClick={() => salvarCapacidadeAtivo(assetDetail.asset.id)} className="rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60">Salvar capacidade</button>
                      </div>
                    )}
                  </section>

                  <section className="rounded-lg border border-gray-200 p-4">
                    <h3 className="font-bold text-gray-900">Documentos</h3>
                    <div className="mt-3 space-y-2">
                      {(assetDetail.documents || []).length === 0 ? <p className="text-sm text-gray-500">Nenhum documento.</p> : assetDetail.documents?.map((documento) => (
                        <div key={documento.id} className="flex items-center justify-between gap-3 rounded-lg bg-gray-50 px-3 py-2">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-gray-800">{documento.nome_documento || documento.nome_arquivo || documento.document_type}</p>
                            <p className="text-xs text-gray-500">{documento.expires_at ? `Vence em ${shortDate(documento.expires_at)}` : statusLabel[documento.status] || documento.status}</p>
                          </div>
                          <button type="button" onClick={() => { void visualizarDocumento(documento); }} className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-100">
                            <Eye size={14} /> Ver
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>

                  <section className="rounded-lg border border-gray-200 p-4">
                    <h3 className="font-bold text-gray-900">Odômetro</h3>
                    <div className="mt-3 space-y-2">
                      {(assetDetail.odometers || []).length === 0 ? <p className="text-sm text-gray-500">Sem leituras.</p> : assetDetail.odometers?.slice(0, 6).map((item) => (
                        <p key={item.id} className="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700">{Number(item.reading_km).toLocaleString('pt-BR')} km / {item.event_type} / {shortDate(item.occurred_at)}</p>
                      ))}
                    </div>
                  </section>

                  <section className="rounded-lg border border-gray-200 p-4">
                    <h3 className="font-bold text-gray-900">Pneus e manutenção</h3>
                    <div className="mt-3 space-y-2 text-sm text-gray-700">
                      {(assetDetail.tires || []).slice(0, 5).map((tire) => <p key={tire.id} className="rounded-lg bg-gray-50 px-3 py-2">{tire.fire_number} / {statusLabel[tire.status] || tire.status}</p>)}
                      {(assetDetail.maintenance || []).slice(0, 5).map((item) => <p key={item.id} className="rounded-lg bg-gray-50 px-3 py-2">{maintenanceCategoryDisplay(item)} / {statusLabel[item.status] || item.status} / {shortDate(item.created_at)}</p>)}
                      {!(assetDetail.tires || []).length && !(assetDetail.maintenance || []).length && <p className="text-gray-500">Sem pneus ou manutenções no detalhe.</p>}
                    </div>
                  </section>

                  <section className="rounded-lg border border-gray-200 p-4 lg:col-span-2">
                    <h3 className="font-bold text-gray-900">Vínculos e fretes</h3>
                    <div className="mt-3 grid gap-2 md:grid-cols-2">
                      {(assetDetail.driver_assignments || []).slice(0, 5).map((item) => <p key={item.id} className="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700">{driverById.get(item.driver_id) || item.driver_id} / {statusLabel[item.assignment_status || ''] || item.assignment_status || '-'} / {shortDate(item.valid_from)}</p>)}
                      {(assetDetail.freight_assignments || []).slice(0, 5).map((item) => <p key={item.id} className="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700">Frete {item.frete_id} / {statusLabel[item.assignment_status || ''] || item.assignment_status || '-'} / {shortDate(item.assigned_from)}</p>)}
                    </div>
                    <p className="mt-3 rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">{assetDetail.legacy_bridge?.message}</p>
                  </section>
                </div>
              )}

              {compositionDetail && !detailLoading && (
                <div className="grid gap-4 lg:grid-cols-2">
                  <section className="rounded-lg border border-gray-200 p-4">
                    <h3 className="font-bold text-gray-900">Ativos da composição</h3>
                    <div className="mt-3 space-y-2">
                      {(compositionDetail.members || []).length === 0 ? <p className="text-sm text-gray-500">Sem membros vinculados.</p> : compositionDetail.members?.map((member) => (
                        <div key={member.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700">
                          <span>{assetLabel(member.fleet_assets || assetById.get(member.asset_id))} / {member.member_role} / {member.valid_until ? `encerrado em ${shortDate(member.valid_until)}` : 'ativo'}</span>
                          {canDelete && !member.valid_until && (
                            <button type="button" onClick={() => removerMembro(compositionDetail.composition.id, member.id)} className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50">
                              <Trash2 size={13} /> Remover membro
                            </button>
                          )}
                        </div>
                      ))}
                      {canManage && (
                        <div className="grid gap-2 pt-2 sm:grid-cols-[1fr_150px_auto]">
                          <SearchableSelect ariaLabel="Buscar ativo para adicionar à composição" value={memberForm.asset_id} onChange={(value) => setMemberForm({ ...memberForm, asset_id: value })} placeholder="Buscar ativo" options={overview.assets.map((asset) => ({ value: asset.id, label: assetLabel(asset) }))} />
                          <select aria-label="Função do membro" value={memberForm.member_role} onChange={(event) => setMemberForm({ ...memberForm, member_role: event.target.value })} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                            <option value="primary_power">Tração principal</option>
                            <option value="trailer">Carreta</option>
                            <option value="dolly">Dolly</option>
                            <option value="implement">Implemento</option>
                            <option value="accessory">Acessório</option>
                          </select>
                          <button type="button" disabled={saving || !memberForm.asset_id} onClick={() => adicionarMembro(compositionDetail.composition.id)} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-3 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60">
                            <Plus size={16} /> Adicionar membro
                          </button>
                        </div>
                      )}
                    </div>
                  </section>
                  <section className="rounded-lg border border-gray-200 p-4">
                    <h3 className="font-bold text-gray-900">Motoristas e fretes</h3>
                    <div className="mt-3 space-y-2">
                      {(compositionDetail.driver_assignments || []).slice(0, 5).map((item) => <p key={item.id} className="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700">{driverById.get(item.driver_id) || item.driver_id} / {statusLabel[item.assignment_status || ''] || item.assignment_status || '-'}</p>)}
                      {(compositionDetail.freight_assignments || []).slice(0, 5).map((item) => <p key={item.id} className="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700">Frete {item.frete_id} / {statusLabel[item.assignment_status || ''] || item.assignment_status || '-'}</p>)}
                      {!(compositionDetail.driver_assignments || []).length && !(compositionDetail.freight_assignments || []).length && <p className="text-sm text-gray-500">Sem vínculos recentes.</p>}
                    </div>
                  </section>
                  <p className="rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 lg:col-span-2">{compositionDetail.legacy_bridge?.message}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <ArquivoPreviewModal arquivo={arquivoPreview} onClose={() => setArquivoPreview(null)} />
    </div>
  );
};
