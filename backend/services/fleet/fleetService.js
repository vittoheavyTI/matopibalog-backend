'use strict';

const crypto = require('crypto');

const {
  canAccessUnit,
  deriveUnitForWrite,
} = require('../operationalScopeDomainService');

const ASSET_TYPES = Object.freeze(['truck', 'tractor', 'semitrailer', 'trailer', 'dolly', 'implement', 'other']);
const ASSET_STATUS = Object.freeze(['active', 'inactive', 'maintenance', 'sold', 'archived']);
const COMPOSITION_STATUS = Object.freeze(['active', 'inactive', 'archived']);
const MEMBER_ROLES = Object.freeze(['primary_power', 'trailer', 'dolly', 'implement', 'accessory']);
const TIRE_STATUS = Object.freeze(['stock', 'installed', 'retread', 'retired', 'lost']);
const TIRE_EVENT_TYPES = Object.freeze(['install', 'remove', 'retread', 'inspection', 'repair', 'retire']);
const MAINTENANCE_TYPES = Object.freeze(['preventive', 'corrective']);
const MAINTENANCE_CATEGORIES = Object.freeze(['engine', 'transmission', 'oil', 'filters', 'brake', 'suspension', 'electrical', 'tires', 'other']);
const MAINTENANCE_STATUS = Object.freeze(['open', 'scheduled', 'completed', 'cancelled']);
const ODOMETER_EVENT_TYPES = Object.freeze(['check_in', 'check_out', 'manual', 'correction']);
const DOCUMENT_STATUS = Object.freeze(['active', 'expired', 'cancelled']);
const FLEET_DOCUMENTS_BUCKET = 'fretes-documentos';
const SIGNED_URL_TTL_SECONDS = 300;
const DOCUMENT_EXTENSION_BY_MIME = Object.freeze({
  'application/pdf': 'pdf',
  'text/xml': 'xml',
  'application/xml': 'xml',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
});

class FleetError extends Error {
  constructor(status, message, code = 'fleet_error') {
    super(message);
    this.name = 'FleetError';
    this.status = status;
    this.code = code;
  }
}

function text(value) {
  if (value === undefined || value === null) return null;
  const out = String(value).trim();
  return out || null;
}

function normalizedPlate(value) {
  const out = text(value);
  return out ? out.toUpperCase().replace(/\s+/g, '') : null;
}

function sanitizeSearchFilter(value) {
  const out = text(value);
  if (!out) return null;
  const cleaned = out
    .replace(/[,%()'"\\\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned ? cleaned.slice(0, 100) : null;
}

function finiteNumber(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new FleetError(422, `${field} inválido.`, 'invalid_number');
  return n;
}

function positiveInteger(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new FleetError(422, `${field} inválido.`, 'invalid_integer');
  return n;
}

function nonNegativeInteger(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new FleetError(422, `${field} inválido.`, 'invalid_integer');
  return n;
}

function enumValue(value, allowed, field, fallback = null) {
  const out = text(value) || fallback;
  if (!out || !allowed.includes(out)) throw new FleetError(422, `${field} inválido.`, 'invalid_enum');
  return out;
}

function metadata(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new FleetError(422, 'metadata inválido.', 'invalid_metadata');
  return value;
}

function requireEmpresa(empresaId) {
  if (!empresaId) throw new FleetError(400, 'empresa_id obrigatório.', 'missing_empresa');
}

function dateText(value) {
  return text(value);
}

function partsJson(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new FleetError(422, 'parts inválido.', 'invalid_parts');
  return value;
}

function databaseError(error) {
  if (!error) return null;
  if (error instanceof FleetError) return error;
  const detail = `${error.message || ''} ${error.details || ''}`.toLowerCase();
  if (error.code === '23505' || detail.includes('duplicate key')) {
    return new FleetError(409, 'Este registro de frota já existe ou está ativo em outro vínculo.', 'fleet_conflict');
  }
  if (error.code === '23503' || detail.includes('foreign key')) {
    return new FleetError(422, 'Registro relacionado não encontrado no mesmo tenant.', 'fleet_reference_not_found');
  }
  if (error.code === '23514' || detail.includes('check constraint')) {
    return new FleetError(422, 'Dados de frota incompatíveis com a regra operacional.', 'fleet_invalid_state');
  }
  return error;
}

function throwDatabaseError(error) {
  if (error) throw databaseError(error);
}

function actorId(user) {
  return user?.uid || user?.id || null;
}

function buildAssetPayload(input, { partial = false } = {}) {
  const payload = {};
  const assetType = input.asset_type ?? input.tipo;
  const internalIdentifier = input.internal_identifier ?? input.identificador_interno;

  if (!partial || assetType !== undefined) payload.asset_type = enumValue(assetType, ASSET_TYPES, 'asset_type');
  if (!partial || internalIdentifier !== undefined) {
    const id = text(internalIdentifier);
    if (!id) throw new FleetError(422, 'internal_identifier obrigatório.', 'missing_identifier');
    payload.internal_identifier = id;
  }
  if (!partial || input.plate !== undefined || input.placa !== undefined) payload.plate = normalizedPlate(input.plate ?? input.placa);
  if (!partial || input.brand !== undefined || input.marca !== undefined) payload.brand = text(input.brand ?? input.marca);
  if (!partial || input.model !== undefined || input.modelo !== undefined) payload.model = text(input.model ?? input.modelo);
  if (!partial || input.model_year !== undefined || input.ano !== undefined) payload.model_year = positiveInteger(input.model_year ?? input.ano, 'model_year');
  if (!partial || input.status !== undefined) payload.status = enumValue(input.status, ASSET_STATUS, 'status', 'active');
  if (!partial || input.useful_capacity_kg !== undefined) payload.useful_capacity_kg = finiteNumber(input.useful_capacity_kg, 'useful_capacity_kg');
  if (!partial || input.metadata !== undefined) payload.metadata = metadata(input.metadata);
  if (!partial || input.unidade_operacional_id !== undefined) payload.unidade_operacional_id = text(input.unidade_operacional_id);

  return payload;
}

function buildCompositionPayload(input, { partial = false } = {}) {
  const payload = {};
  if (!partial || input.code !== undefined || input.codigo !== undefined) {
    const code = text(input.code ?? input.codigo);
    if (!code) throw new FleetError(422, 'code obrigatório.', 'missing_code');
    payload.code = code;
  }
  if (!partial || input.name !== undefined || input.nome !== undefined) payload.name = text(input.name ?? input.nome);
  if (!partial || input.status !== undefined) payload.status = enumValue(input.status, COMPOSITION_STATUS, 'status', 'active');
  if (!partial || input.metadata !== undefined) payload.metadata = metadata(input.metadata);
  if (!partial || input.unidade_operacional_id !== undefined) payload.unidade_operacional_id = text(input.unidade_operacional_id);
  return payload;
}

function targetPayload(input) {
  const assetId = text(input.asset_id);
  const compositionId = text(input.composition_id);
  if ((assetId && compositionId) || (!assetId && !compositionId)) {
    throw new FleetError(422, 'Informe exatamente um alvo: asset_id ou composition_id.', 'invalid_target');
  }
  return { asset_id: assetId, composition_id: compositionId };
}

function buildTirePayload(input, { partial = false } = {}) {
  const payload = {};
  if (!partial || input.fire_number !== undefined || input.numero_fogo !== undefined) {
    const fireNumber = text(input.fire_number ?? input.numero_fogo);
    if (!fireNumber) throw new FleetError(422, 'fire_number obrigatório.', 'missing_fire_number');
    payload.fire_number = fireNumber;
  }
  if (!partial || input.brand !== undefined || input.marca !== undefined) payload.brand = text(input.brand ?? input.marca);
  if (!partial || input.model !== undefined || input.modelo !== undefined) payload.model = text(input.model ?? input.modelo);
  if (!partial || input.size !== undefined || input.medida !== undefined) payload.size = text(input.size ?? input.medida);
  if (!partial || input.purchase_date !== undefined) payload.purchase_date = dateText(input.purchase_date);
  if (!partial || input.purchase_value !== undefined) payload.purchase_value = finiteNumber(input.purchase_value, 'purchase_value');
  if (!partial || input.status !== undefined) payload.status = enumValue(input.status, TIRE_STATUS, 'status', 'stock');
  if (!partial || input.current_asset_id !== undefined) payload.current_asset_id = text(input.current_asset_id);
  if (!partial || input.unidade_operacional_id !== undefined) payload.unidade_operacional_id = text(input.unidade_operacional_id);
  if (!partial || input.metadata !== undefined) payload.metadata = metadata(input.metadata);
  return payload;
}

function buildMaintenancePayload(input) {
  const assetId = text(input.asset_id);
  if (!assetId) throw new FleetError(422, 'asset_id obrigatório.', 'missing_asset');
  return {
    asset_id: assetId,
    maintenance_type: enumValue(input.maintenance_type, MAINTENANCE_TYPES, 'maintenance_type', 'preventive'),
    category: enumValue(input.category, MAINTENANCE_CATEGORIES, 'category', 'other'),
    status: enumValue(input.status, MAINTENANCE_STATUS, 'status', 'open'),
    work_order: text(input.work_order),
    supplier: text(input.supplier),
    parts: (() => { const parts = partsJson(input.parts); const custom = text(input.category_custom); return custom && !parts.some((part) => part?.name === custom) ? [{ name: custom }, ...parts] : parts; })(),
    cost: finiteNumber(input.cost, 'cost'),
    odometer_km: finiteNumber(input.odometer_km, 'odometer_km'),
    scheduled_at: dateText(input.scheduled_at),
    completed_at: dateText(input.completed_at),
    downtime_minutes: nonNegativeInteger(input.downtime_minutes, 'downtime_minutes'),
    notes: text(input.notes),
  };
}

function buildDocumentPayload(input) {
  const documentType = text(input.document_type);
  if (!documentType) throw new FleetError(422, 'document_type obrigatório.', 'missing_document_type');
  const storagePath = text(input.storage_path);
  return {
    document_category: 'VEHICLE_DOCUMENT',
    document_type: documentType,
    storage_path: storagePath,
    status: enumValue(input.status, DOCUMENT_STATUS, 'status', 'active'),
    issued_at: dateText(input.issued_at),
    expires_at: dateText(input.expires_at),
    client_request_id: text(input.client_request_id),
    nome_arquivo: text(input.nome_arquivo),
    nome_documento: text(input.nome_documento),
    descricao: text(input.descricao),
    mime: text(input.mime),
    tamanho_bytes: positiveInteger(input.tamanho_bytes, 'tamanho_bytes'),
    file_sha256: text(input.file_sha256),
    document_contract_version: positiveInteger(input.document_contract_version, 'document_contract_version') || 1,
    source: text(input.source),
    request_id: text(input.request_id),
    correlation_id: text(input.correlation_id),
  };
}

function extensionForDocument(file) {
  const byMime = DOCUMENT_EXTENSION_BY_MIME[file?.mimetype];
  if (byMime) return byMime;
  const original = text(file?.originalname);
  const match = original && original.match(/\.([a-z0-9]{1,8})$/i);
  return match ? match[1].toLowerCase() : 'bin';
}

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function buildFleetDocumentStoragePath(empresaId, assetId, documentId, file) {
  return `${empresaId}/fleet/assets/${assetId}/documents/${documentId}.${extensionForDocument(file)}`;
}

function ensureFleetDocumentStoragePath(storagePath, empresaId, assetId) {
  const expectedPrefix = `${empresaId}/fleet/assets/${assetId}/documents/`;
  if (!String(storagePath || '').startsWith(expectedPrefix)) {
    throw new FleetError(422, 'storage_path fora do domínio de documentos Fleet.', 'invalid_storage_path');
  }
}

function normalizeClientRequestId(value) {
  const out = text(value);
  return out ? out.slice(0, 180) : null;
}

function broadScope(scope) {
  return !scope || ['SUPER_ADMIN', 'LEGACY_COMPANY', 'GLOBAL', 'GLOBAL_CORPORATE'].includes(scope.mode);
}

function ensureUnitAccess(scope, unitId) {
  if (!canAccessUnit(scope, unitId || null)) {
    throw new FleetError(403, 'Unidade operacional fora do escopo.', 'operational_scope_denied');
  }
}

function deriveScopedUnit(scope, requestedUnitId) {
  const decision = deriveUnitForWrite({ scope, requestedUnitId });
  if (!decision.ok) {
    throw new FleetError(403, 'Unidade operacional nao autorizada para frota.', decision.reason || 'operational_scope_denied');
  }
  return decision.unidade_operacional_id;
}

function applyOperationalScope(query, scope) {
  if (!scope) return query;
  const empresaIds = scope.authorized_empresa_ids || [];
  if (empresaIds.length > 1) query = query.in('empresa_id', empresaIds);
  else if (empresaIds.length === 1) query = query.eq('empresa_id', empresaIds[0]);

  const filterIds = scope.effective_filter_unit_ids || [];
  if (filterIds.length) return query.in('unidade_operacional_id', filterIds);
  if (['SUPER_ADMIN', 'LEGACY_COMPANY', 'GLOBAL', 'GLOBAL_CORPORATE'].includes(scope.mode)) return query;

  const ids = scope.allowed_unit_ids || [];
  if (!ids.length) return query.in('unidade_operacional_id', ['00000000-0000-0000-0000-000000000000']);
  if (scope.include_legacy_unscoped) {
    const unitFilter = ids.length === 1
      ? `unidade_operacional_id.eq.${ids[0]}`
      : `unidade_operacional_id.in.(${ids.join(',')})`;
    return query.or(`unidade_operacional_id.is.null,${unitFilter}`);
  }
  return query.in('unidade_operacional_id', ids);
}

async function oneByEmpresa(supabase, table, empresaId, id, columns = 'id, empresa_id') {
  const { data, error } = await supabase.from(table).select(columns).eq('id', id).eq('empresa_id', empresaId).maybeSingle();
  throwDatabaseError(error);
  return data || null;
}

async function requireByEmpresa(supabase, table, empresaId, id, code) {
  const row = await oneByEmpresa(supabase, table, empresaId, id, 'id, empresa_id, unidade_operacional_id');
  if (!row) throw new FleetError(404, `${code} não encontrado no tenant.`, `${code}_not_found`);
  return row;
}

async function requireDriver(supabase, empresaId, driverId) {
  const { data, error } = await supabase
    .from('usuarios')
    .select('id, empresa_id, tipo, status')
    .eq('id', driverId)
    .eq('empresa_id', empresaId)
    .maybeSingle();
  throwDatabaseError(error);
  if (!data) throw new FleetError(404, 'Motorista não encontrado no tenant.', 'driver_not_found');
  return data;
}

async function requireTarget(supabase, empresaId, target) {
  if (target.asset_id) return requireByEmpresa(supabase, 'fleet_assets', empresaId, target.asset_id, 'asset');
  return requireByEmpresa(supabase, 'vehicle_compositions', empresaId, target.composition_id, 'composition');
}

async function listAssets(supabase, { empresaId, query = {}, operationalScope = null }) {
  requireEmpresa(empresaId);
  let q = supabase.from('fleet_assets').select('*');
  q = applyOperationalScope(q, operationalScope).eq('empresa_id', empresaId).order('created_at', { ascending: false });
  if (query.status) q = q.eq('status', query.status);
  if (query.asset_type) q = q.eq('asset_type', query.asset_type);
  const search = sanitizeSearchFilter(query.q);
  if (search) q = q.or(`plate.ilike.%${search}%,internal_identifier.ilike.%${search}%,brand.ilike.%${search}%,model.ilike.%${search}%`);
  const { data, error } = await q;
  throwDatabaseError(error);
  return data || [];
}

async function createAsset(supabase, { empresaId, user, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const payload = { ...buildAssetPayload(body), empresa_id: empresaId, created_by: actorId(user), updated_by: actorId(user) };
  payload.unidade_operacional_id = deriveScopedUnit(operationalScope, payload.unidade_operacional_id);
  const { data, error } = await supabase.from('fleet_assets').insert(payload).select('*').single();
  throwDatabaseError(error);
  return data;
}

async function updateAsset(supabase, { empresaId, user, id, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const current = await requireByEmpresa(supabase, 'fleet_assets', empresaId, id, 'asset');
  ensureUnitAccess(operationalScope, current.unidade_operacional_id);
  const payload = { ...buildAssetPayload(body, { partial: true }), updated_by: actorId(user), updated_at: new Date().toISOString() };
  if (Object.prototype.hasOwnProperty.call(payload, 'unidade_operacional_id')) {
    payload.unidade_operacional_id = deriveScopedUnit(operationalScope, payload.unidade_operacional_id);
  }
  const { data, error } = await supabase.from('fleet_assets').update(payload).eq('id', id).eq('empresa_id', empresaId).select('*').maybeSingle();
  throwDatabaseError(error);
  if (!data) throw new FleetError(404, 'Ativo não encontrado no tenant.', 'asset_not_found');
  return data;
}

async function listCompositions(supabase, { empresaId, operationalScope = null }) {
  requireEmpresa(empresaId);
  let q = supabase
    .from('vehicle_compositions')
    .select('*, vehicle_composition_members:vehicle_composition_members!veh_comp_members_comp_empresa_fk(*)')
    .eq('empresa_id', empresaId);
  q = applyOperationalScope(q, operationalScope).order('created_at', { ascending: false });
  const { data, error } = await q;
  throwDatabaseError(error);
  return data || [];
}

async function createComposition(supabase, { empresaId, user, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const payload = { ...buildCompositionPayload(body), empresa_id: empresaId, created_by: actorId(user), updated_by: actorId(user) };
  payload.unidade_operacional_id = deriveScopedUnit(operationalScope, payload.unidade_operacional_id);
  const { data, error } = await supabase.from('vehicle_compositions').insert(payload).select('*').single();
  throwDatabaseError(error);
  return data;
}

async function addCompositionMember(supabase, { empresaId, user, compositionId, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const composition = await requireByEmpresa(supabase, 'vehicle_compositions', empresaId, compositionId, 'composition');
  ensureUnitAccess(operationalScope, composition.unidade_operacional_id);
  const assetId = text(body.asset_id);
  if (!assetId) throw new FleetError(422, 'asset_id obrigatório.', 'missing_asset');
  const asset = await requireByEmpresa(supabase, 'fleet_assets', empresaId, assetId, 'asset');
  ensureUnitAccess(operationalScope, asset.unidade_operacional_id);

  const payload = {
    empresa_id: empresaId,
    composition_id: compositionId,
    asset_id: assetId,
    member_role: enumValue(body.member_role, MEMBER_ROLES, 'member_role'),
    position_order: positiveInteger(body.position_order ?? 1, 'position_order') || 1,
    position_label: text(body.position_label),
    valid_from: text(body.valid_from) || new Date().toISOString(),
    created_by: actorId(user),
  };
  const { data, error } = await supabase.from('vehicle_composition_members').insert(payload).select('*').single();
  throwDatabaseError(error);
  return data;
}

async function endCompositionMember(supabase, { empresaId, memberId, body = {}, operationalScope = null }) {
  requireEmpresa(empresaId);
  const current = await oneByEmpresa(supabase, 'vehicle_composition_members', empresaId, memberId, 'id, empresa_id, composition_id');
  if (!current) throw new FleetError(404, 'Membro de composição não encontrado no tenant.', 'member_not_found');
  const composition = await requireByEmpresa(supabase, 'vehicle_compositions', empresaId, current.composition_id, 'composition');
  ensureUnitAccess(operationalScope, composition.unidade_operacional_id);
  const payload = {
    valid_until: text(body.valid_until) || new Date().toISOString(),
    ended_reason: text(body.ended_reason),
  };
  const { data, error } = await supabase
    .from('vehicle_composition_members')
    .update(payload)
    .eq('id', memberId)
    .eq('empresa_id', empresaId)
    .select('*')
    .maybeSingle();
  throwDatabaseError(error);
  return data;
}

async function createDriverAssignment(supabase, { empresaId, user, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const driverId = text(body.driver_id);
  if (!driverId) throw new FleetError(422, 'driver_id obrigatório.', 'missing_driver');
  await requireDriver(supabase, empresaId, driverId);
  const target = targetPayload(body);
  const targetRow = await requireTarget(supabase, empresaId, target);
  ensureUnitAccess(operationalScope, targetRow.unidade_operacional_id);

  const payload = {
    empresa_id: empresaId,
    driver_id: driverId,
    ...target,
    valid_from: text(body.valid_from) || new Date().toISOString(),
    created_by: actorId(user),
  };
  const { data, error } = await supabase.from('driver_vehicle_assignments').insert(payload).select('*').single();
  throwDatabaseError(error);
  return data;
}

async function endDriverAssignment(supabase, { empresaId, assignmentId, body = {}, operationalScope = null }) {
  requireEmpresa(empresaId);
  const current = await oneByEmpresa(supabase, 'driver_vehicle_assignments', empresaId, assignmentId, 'id, empresa_id, asset_id, composition_id');
  if (!current) throw new FleetError(404, 'Vínculo de motorista não encontrado no tenant.', 'assignment_not_found');
  const targetRow = await requireTarget(supabase, empresaId, targetPayload(current));
  ensureUnitAccess(operationalScope, targetRow.unidade_operacional_id);
  const { data, error } = await supabase
    .from('driver_vehicle_assignments')
    .update({ assignment_status: 'ended', valid_until: text(body.valid_until) || new Date().toISOString(), ended_reason: text(body.ended_reason) })
    .eq('id', assignmentId)
    .eq('empresa_id', empresaId)
    .select('*')
    .maybeSingle();
  throwDatabaseError(error);
  return data;
}

async function createFreightAssignment(supabase, { empresaId, user, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const freteId = text(body.frete_id);
  if (!freteId) throw new FleetError(422, 'frete_id obrigatório.', 'missing_frete');
  const frete = await requireByEmpresa(supabase, 'fretes', empresaId, freteId, 'frete');
  ensureUnitAccess(operationalScope, frete.unidade_operacional_id);
  const target = targetPayload(body);
  const targetRow = await requireTarget(supabase, empresaId, target);
  ensureUnitAccess(operationalScope, targetRow.unidade_operacional_id);
  if (body.primary_driver_id) await requireDriver(supabase, empresaId, body.primary_driver_id);
  if (body.secondary_driver_id) await requireDriver(supabase, empresaId, body.secondary_driver_id);

  const payload = {
    empresa_id: empresaId,
    frete_id: freteId,
    ...target,
    primary_driver_id: text(body.primary_driver_id),
    secondary_driver_id: text(body.secondary_driver_id),
    assigned_from: text(body.assigned_from) || new Date().toISOString(),
    reason: text(body.reason),
    metadata: metadata(body.metadata),
    created_by: actorId(user),
  };
  const { data, error } = await supabase.from('freight_vehicle_assignments').insert(payload).select('*').single();
  throwDatabaseError(error);
  return data;
}

async function accessibleAssetIds(supabase, empresaId, operationalScope) {
  if (broadScope(operationalScope)) return null;
  const assets = await listAssets(supabase, { empresaId, operationalScope });
  return assets.map((asset) => asset.id);
}

function filterByAccessibleTargets(rows, assetIds, compositionIds) {
  if (assetIds === null && compositionIds === null) return rows;
  const assets = new Set(assetIds || []);
  const compositions = new Set(compositionIds || []);
  return rows.filter((row) => (
    (row.asset_id && assets.has(row.asset_id)) || (row.composition_id && compositions.has(row.composition_id))
  ));
}

async function listActiveDriverAssignments(supabase, { empresaId, assetIds = null, compositionIds = null }) {
  requireEmpresa(empresaId);
  const { data, error } = await supabase
    .from('driver_vehicle_assignments')
    .select('*')
    .eq('empresa_id', empresaId)
    .eq('assignment_status', 'active')
    .is('valid_until', null)
    .order('created_at', { ascending: false });
  throwDatabaseError(error);
  return filterByAccessibleTargets(data || [], assetIds, compositionIds);
}

async function listActiveFreightAssignments(supabase, { empresaId, assetIds = null, compositionIds = null }) {
  requireEmpresa(empresaId);
  const { data, error } = await supabase
    .from('freight_vehicle_assignments')
    .select('*')
    .eq('empresa_id', empresaId)
    .eq('assignment_status', 'active')
    .is('assigned_until', null)
    .order('created_at', { ascending: false });
  throwDatabaseError(error);
  return filterByAccessibleTargets(data || [], assetIds, compositionIds);
}

async function listTires(supabase, { empresaId, query = {}, operationalScope = null }) {
  requireEmpresa(empresaId);
  let q = supabase.from('tires').select('*, tire_installations:tire_installations!tire_inst_tire_empresa_fk(*), tire_events:tire_events!tire_events_tire_empresa_fk(*)').eq('empresa_id', empresaId).order('created_at', { ascending: false });
  if (query.status) q = q.eq('status', query.status);
  const search = sanitizeSearchFilter(query.q);
  if (search) q = q.or(`fire_number.ilike.%${search}%,brand.ilike.%${search}%,model.ilike.%${search}%,size.ilike.%${search}%`);
  q = applyOperationalScope(q, operationalScope);
  const { data, error } = await q;
  throwDatabaseError(error);
  return data || [];
}

async function createTire(supabase, { empresaId, user, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const payload = { ...buildTirePayload(body), empresa_id: empresaId, created_by: actorId(user) };
  if (payload.current_asset_id) {
    const asset = await requireByEmpresa(supabase, 'fleet_assets', empresaId, payload.current_asset_id, 'asset');
    ensureUnitAccess(operationalScope, asset.unidade_operacional_id);
    payload.unidade_operacional_id = asset.unidade_operacional_id;
  } else {
    payload.unidade_operacional_id = deriveScopedUnit(operationalScope, payload.unidade_operacional_id);
  }
  const { data, error } = await supabase.from('tires').insert(payload).select('*').single();
  throwDatabaseError(error);
  return data;
}

async function installTire(supabase, { empresaId, user, tireId, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const tire = await requireByEmpresa(supabase, 'tires', empresaId, tireId, 'tire');
  const assetId = text(body.asset_id);
  if (!assetId) throw new FleetError(422, 'asset_id obrigatório.', 'missing_asset');
  const asset = await requireByEmpresa(supabase, 'fleet_assets', empresaId, assetId, 'asset');
  ensureUnitAccess(operationalScope, asset.unidade_operacional_id);
  const payload = {
    empresa_id: empresaId,
    tire_id: tire.id,
    asset_id: assetId,
    position_label: text(body.position_label),
    installed_at: text(body.installed_at) || new Date().toISOString(),
    installed_km: finiteNumber(body.installed_km, 'installed_km'),
    created_by: actorId(user),
  };
  if (!payload.position_label) throw new FleetError(422, 'position_label obrigatório.', 'missing_position');
  const { data, error } = await supabase.from('tire_installations').insert(payload).select('*').single();
  throwDatabaseError(error);
  const { error: updateError } = await supabase.from('tires').update({
    status: 'installed',
    current_asset_id: assetId,
    unidade_operacional_id: asset.unidade_operacional_id,
    updated_at: new Date().toISOString(),
  }).eq('id', tireId).eq('empresa_id', empresaId);
  throwDatabaseError(updateError);
  return data;
}

async function removeTireInstallation(supabase, { empresaId, installationId, body = {}, operationalScope = null }) {
  requireEmpresa(empresaId);
  const current = await oneByEmpresa(supabase, 'tire_installations', empresaId, installationId, 'id, empresa_id, tire_id, asset_id, installed_at');
  if (!current) throw new FleetError(404, 'Instalação de pneu não encontrada no tenant.', 'tire_installation_not_found');
  const asset = await requireByEmpresa(supabase, 'fleet_assets', empresaId, current.asset_id, 'asset');
  ensureUnitAccess(operationalScope, asset.unidade_operacional_id);
  const payload = {
    removed_at: text(body.removed_at) || new Date().toISOString(),
    removed_km: finiteNumber(body.removed_km, 'removed_km'),
    removal_reason: text(body.removal_reason),
  };
  const { data, error } = await supabase
    .from('tire_installations')
    .update(payload)
    .eq('id', installationId)
    .eq('empresa_id', empresaId)
    .select('*')
    .maybeSingle();
  throwDatabaseError(error);
  const { error: updateError } = await supabase.from('tires').update({
    status: 'stock',
    current_asset_id: null,
    unidade_operacional_id: asset.unidade_operacional_id,
    updated_at: new Date().toISOString(),
  }).eq('id', current.tire_id).eq('empresa_id', empresaId);
  throwDatabaseError(updateError);
  return data;
}

async function createTireEvent(supabase, { empresaId, user, tireId, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const tire = await requireByEmpresa(supabase, 'tires', empresaId, tireId, 'tire');
  const assetId = text(body.asset_id);
  if (assetId) {
    const asset = await requireByEmpresa(supabase, 'fleet_assets', empresaId, assetId, 'asset');
    ensureUnitAccess(operationalScope, asset.unidade_operacional_id);
  }
  const payload = {
    empresa_id: empresaId,
    tire_id: tire.id,
    asset_id: assetId,
    event_type: enumValue(body.event_type, TIRE_EVENT_TYPES, 'event_type', 'inspection'),
    occurred_at: text(body.occurred_at) || new Date().toISOString(),
    odometer_km: finiteNumber(body.odometer_km, 'odometer_km'),
    cost: finiteNumber(body.cost, 'cost'),
    reason: text(body.reason),
    metadata: metadata(body.metadata),
    created_by: actorId(user),
  };
  const { data, error } = await supabase.from('tire_events').insert(payload).select('*').single();
  throwDatabaseError(error);
  return data;
}

async function listMaintenanceEvents(supabase, { empresaId, query = {}, operationalScope = null }) {
  requireEmpresa(empresaId);
  let q = supabase.from('maintenance_events').select('*').eq('empresa_id', empresaId).order('created_at', { ascending: false });
  if (query.status) q = q.eq('status', query.status);
  if (query.asset_id) q = q.eq('asset_id', query.asset_id);
  const scopedIds = await accessibleAssetIds(supabase, empresaId, operationalScope);
  if (scopedIds !== null) {
    if (!scopedIds.length) return [];
    q = q.in('asset_id', scopedIds);
  }
  const { data, error } = await q;
  throwDatabaseError(error);
  return data || [];
}

async function createMaintenanceEvent(supabase, { empresaId, user, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const payload = { ...buildMaintenancePayload(body), empresa_id: empresaId, created_by: actorId(user) };
  const asset = await requireByEmpresa(supabase, 'fleet_assets', empresaId, payload.asset_id, 'asset');
  ensureUnitAccess(operationalScope, asset.unidade_operacional_id);
  const { data, error } = await supabase.from('maintenance_events').insert(payload).select('*').single();
  throwDatabaseError(error);
  return data;
}

async function updateMaintenanceEvent(supabase, { empresaId, user, id, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const current = await requireByEmpresa(supabase, 'maintenance_events', empresaId, id, 'maintenance');
  const asset = await requireByEmpresa(supabase, 'fleet_assets', empresaId, current.asset_id, 'asset');
  ensureUnitAccess(operationalScope, asset.unidade_operacional_id);
  // Cancelamento continua exigindo fleet.delete (rota /cancel); aqui só fluxo operacional.
  const status = enumValue(body?.status, ['open', 'scheduled', 'completed'], 'status', current.status);
  const payload = { status, updated_by: actorId(user), updated_at: new Date().toISOString() };
  if (body?.scheduled_at !== undefined) payload.scheduled_at = dateText(body.scheduled_at);
  if (status === 'scheduled' && !(payload.scheduled_at || current.scheduled_at)) {
    throw new FleetError(422, 'Informe a data e a hora do agendamento.', 'missing_scheduled_at');
  }
  if (status === 'completed') {
    payload.completed_at = dateText(body?.completed_at) || new Date().toISOString();
  }
  if (body?.notes !== undefined) payload.notes = text(body.notes);
  const { data, error } = await supabase.from('maintenance_events')
    .update(payload).eq('empresa_id', empresaId).eq('id', current.id).select('*').single();
  throwDatabaseError(error);
  return data;
}

async function listDocuments(supabase, { empresaId, assetId = null, operationalScope = null }) {
  requireEmpresa(empresaId);
  let q = supabase.from('asset_documents').select('*').eq('empresa_id', empresaId).order('created_at', { ascending: false });
  if (assetId) q = q.eq('asset_id', assetId);
  const scopedIds = await accessibleAssetIds(supabase, empresaId, operationalScope);
  if (scopedIds !== null) {
    if (!scopedIds.length) return [];
    q = q.in('asset_id', scopedIds);
  }
  const { data, error } = await q;
  throwDatabaseError(error);
  return data || [];
}

async function createAssetDocument(supabase, { empresaId, user, assetId, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const asset = await requireByEmpresa(supabase, 'fleet_assets', empresaId, assetId, 'asset');
  ensureUnitAccess(operationalScope, asset.unidade_operacional_id);
  const payload = { ...buildDocumentPayload(body), empresa_id: empresaId, asset_id: assetId, created_by: actorId(user) };
  if (!payload.storage_path) throw new FleetError(422, 'Arquivo obrigatório.', 'missing_file');
  ensureFleetDocumentStoragePath(payload.storage_path, empresaId, assetId);
  const { data, error } = await supabase.from('asset_documents').insert(payload).select('*').single();
  throwDatabaseError(error);
  return data;
}

async function findExistingDocumentByRequest(supabase, { assetId, createdBy, clientRequestId }) {
  if (!clientRequestId || !createdBy) return null;
  const { data, error } = await supabase
    .from('asset_documents')
    .select('*')
    .eq('asset_id', assetId)
    .eq('created_by', createdBy)
    .eq('client_request_id', clientRequestId)
    .maybeSingle();
  throwDatabaseError(error);
  return data || null;
}

async function uploadAssetDocument(supabase, { empresaId, user, assetId, body, file, operationalScope = null, correlation = null }) {
  requireEmpresa(empresaId);
  if (!file?.buffer) throw new FleetError(422, 'Arquivo obrigatório.', 'missing_file');
  const asset = await requireByEmpresa(supabase, 'fleet_assets', empresaId, assetId, 'asset');
  ensureUnitAccess(operationalScope, asset.unidade_operacional_id);
  const createdBy = actorId(user);
  const clientRequestId = normalizeClientRequestId(body?.client_request_id);
  const existing = await findExistingDocumentByRequest(supabase, { assetId, createdBy, clientRequestId });
  if (existing) return existing;

  const documentId = crypto.randomUUID();
  const storagePath = buildFleetDocumentStoragePath(empresaId, assetId, documentId, file);
  const documentType = text(body?.document_type);
  const contractVersion = documentType === 'outro' ? 2 : 1;
  const nomeDocumento = text(body?.nome_documento);
  const descricao = text(body?.descricao);
  if (!documentType) throw new FleetError(422, 'document_type obrigatório.', 'missing_document_type');
  if (documentType === 'outro' && !nomeDocumento && !descricao) {
    throw new FleetError(422, 'Informe nome ou descrição para documento do tipo outro.', 'missing_document_metadata');
  }

  const upload = await supabase.storage
    .from(FLEET_DOCUMENTS_BUCKET)
    .upload(storagePath, file.buffer, { contentType: file.mimetype, upsert: false });
  if (upload.error) throw databaseError(upload.error);

  const payload = { ...buildDocumentPayload(body), empresa_id: empresaId, asset_id: assetId, created_by: actorId(user) };
  Object.assign(payload, {
    id: documentId,
    storage_path: storagePath,
    nome_arquivo: text(file.originalname) || `${documentId}.${extensionForDocument(file)}`,
    nome_documento: nomeDocumento,
    descricao,
    mime: text(file.mimetype),
    tamanho_bytes: file.size || file.buffer.length,
    file_sha256: sha256Buffer(file.buffer),
    document_contract_version: contractVersion,
    source: text(body?.source) || 'web',
    client_request_id: clientRequestId,
    request_id: text(correlation?.request_id),
    correlation_id: text(correlation?.correlation_id),
  });

  const { data, error } = await supabase.from('asset_documents').insert(payload).select('*').single();
  if (error) {
    await supabase.storage.from(FLEET_DOCUMENTS_BUCKET).remove([storagePath]).catch(() => {});
    if (error.code === '23505') {
      const retry = await findExistingDocumentByRequest(supabase, { assetId, createdBy, clientRequestId });
      if (retry) return retry;
    }
    throwDatabaseError(error);
  }
  return data;
}

async function createAssetDocumentSignedUrl(supabase, { empresaId, assetId, documentId, operationalScope = null }) {
  requireEmpresa(empresaId);
  const asset = await requireByEmpresa(supabase, 'fleet_assets', empresaId, assetId, 'asset');
  ensureUnitAccess(operationalScope, asset.unidade_operacional_id);
  const { data: doc, error } = await supabase
    .from('asset_documents')
    .select('*')
    .eq('id', documentId)
    .eq('asset_id', assetId)
    .eq('empresa_id', empresaId)
    .maybeSingle();
  throwDatabaseError(error);
  if (!doc) throw new FleetError(404, 'Documento de ativo não encontrado.', 'asset_document_not_found');
  if (doc.status === 'cancelled') throw new FleetError(409, 'Documento cancelado não pode ser visualizado.', 'asset_document_cancelled');
  const signed = await supabase.storage
    .from(FLEET_DOCUMENTS_BUCKET)
    .createSignedUrl(doc.storage_path, SIGNED_URL_TTL_SECONDS);
  if (signed.error) throw databaseError(signed.error);
  return {
    id: doc.id,
    url: signed.data?.signedUrl || signed.data?.signedURL,
    mime: doc.mime,
    nome_arquivo: doc.nome_arquivo,
    nome_documento: doc.nome_documento,
    expires_in: SIGNED_URL_TTL_SECONDS,
  };
}

async function listOdometerEvents(supabase, { empresaId, query = {}, operationalScope = null }) {
  requireEmpresa(empresaId);
  let q = supabase.from('odometer_events').select('*').eq('empresa_id', empresaId).order('occurred_at', { ascending: false });
  if (query.asset_id) q = q.eq('asset_id', query.asset_id);
  const scopedIds = await accessibleAssetIds(supabase, empresaId, operationalScope);
  if (scopedIds !== null) {
    if (!scopedIds.length) return [];
    q = q.in('asset_id', scopedIds);
  }
  const { data, error } = await q;
  throwDatabaseError(error);
  return data || [];
}

async function createOdometerEvent(supabase, { empresaId, user, body, operationalScope = null }) {
  requireEmpresa(empresaId);
  const assetId = text(body.asset_id);
  if (!assetId) throw new FleetError(422, 'asset_id obrigatório.', 'missing_asset');
  const asset = await requireByEmpresa(supabase, 'fleet_assets', empresaId, assetId, 'asset');
  ensureUnitAccess(operationalScope, asset.unidade_operacional_id);
  const payload = {
    empresa_id: empresaId,
    asset_id: assetId,
    frete_id: text(body.frete_id),
    event_type: enumValue(body.event_type, ODOMETER_EVENT_TYPES, 'event_type', 'manual'),
    reading_km: finiteNumber(body.reading_km, 'reading_km'),
    occurred_at: text(body.occurred_at) || new Date().toISOString(),
    photo_path: text(body.photo_path),
    source: enumValue(body.source, ['api', 'app', 'web', 'migration', 'correction'], 'source', 'web'),
    recorded_by: actorId(user),
    metadata: metadata(body.metadata),
  };
  if (payload.reading_km === null) throw new FleetError(422, 'reading_km obrigatório.', 'missing_reading');
  const { data, error } = await supabase.from('odometer_events').insert(payload).select('*').single();
  throwDatabaseError(error);
  return data;
}

async function getOverview(supabase, { empresaId, query = {}, operationalScope = null }) {
  requireEmpresa(empresaId);
  const [assets, compositions] = await Promise.all([
    listAssets(supabase, { empresaId, query, operationalScope }),
    listCompositions(supabase, { empresaId, operationalScope }),
  ]);
  const assetIds = broadScope(operationalScope) ? null : assets.map((asset) => asset.id);
  const compositionIds = broadScope(operationalScope) ? null : compositions.map((composition) => composition.id);
  const [driverAssignments, freightAssignments, tires, maintenance, documents, odometers] = await Promise.all([
    listActiveDriverAssignments(supabase, { empresaId, assetIds, compositionIds }),
    listActiveFreightAssignments(supabase, { empresaId, assetIds, compositionIds }),
    listTires(supabase, { empresaId, operationalScope }),
    listMaintenanceEvents(supabase, { empresaId, operationalScope }),
    listDocuments(supabase, { empresaId, operationalScope }),
    listOdometerEvents(supabase, { empresaId, operationalScope }),
  ]);

  const assetsInComposition = new Set((compositions || [])
    .flatMap((composition) => composition.vehicle_composition_members || [])
    .filter((member) => !member.valid_until)
    .map((member) => member.asset_id));
  const activeAssetIds = new Set(assets.filter((asset) => asset.status === 'active').map((asset) => asset.id));
  const assignedAssetIds = new Set(driverAssignments.filter((item) => item.asset_id).map((item) => item.asset_id));
  const assignedCompositionIds = new Set(driverAssignments.filter((item) => item.composition_id).map((item) => item.composition_id));
  const maintenanceOpen = maintenance.filter((item) => item.status === 'open');
  const maintenanceScheduled = maintenance.filter((item) => item.status === 'scheduled');
  const today = new Date();
  const expiredDocuments = documents.filter((doc) => doc.expires_at && new Date(`${doc.expires_at}T00:00:00`) < today);
  const expiringDocuments = documents.filter((doc) => {
    if (!doc.expires_at) return false;
    const diff = new Date(`${doc.expires_at}T00:00:00`).getTime() - today.getTime();
    return diff >= 0 && diff <= 1000 * 60 * 60 * 24 * 30;
  });
  const attention = [];
  const unassignedAssets = assets.filter((asset) => asset.status === 'active' && !assetsInComposition.has(asset.id) && !assignedAssetIds.has(asset.id));
  // "Disponíveis" = ativos prontos para operar: ativos, fora de manutenção
  // aberta e fora de frete ativo. Antes contava só os SEM vínculo, então
  // montar a composição e vincular o motorista zerava o card.
  const maintenanceAssetIds = new Set(maintenanceOpen.map((item) => item.asset_id).filter(Boolean));
  const freightAssetIds = new Set();
  const freightCompositionIds = new Set();
  freightAssignments.forEach((item) => {
    if (item.asset_id) freightAssetIds.add(item.asset_id);
    if (item.composition_id) freightCompositionIds.add(item.composition_id);
  });
  const assetsInFreightComposition = new Set((compositions || [])
    .filter((composition) => freightCompositionIds.has(composition.id))
    .flatMap((composition) => composition.vehicle_composition_members || [])
    .filter((member) => !member.valid_until)
    .map((member) => member.asset_id));
  const availableAssets = assets.filter((asset) => asset.status === 'active'
    && !maintenanceAssetIds.has(asset.id)
    && !freightAssetIds.has(asset.id)
    && !assetsInFreightComposition.has(asset.id));
  const compositionsWithoutDriver = compositions.filter((composition) => composition.status === 'active' && !assignedCompositionIds.has(composition.id));
  if (unassignedAssets.length) attention.push({ code: 'assets_without_assignment', label: 'Ativos sem composição ou motorista', count: unassignedAssets.length });
  if (compositionsWithoutDriver.length) attention.push({ code: 'compositions_without_driver', label: 'Composições sem motorista ativo', count: compositionsWithoutDriver.length });
  if (maintenanceOpen.length) attention.push({ code: 'maintenance_open', label: 'Manutenções abertas', count: maintenanceOpen.length });
  if (maintenanceScheduled.length) attention.push({ code: 'maintenance_scheduled', label: 'Manutenções agendadas', count: maintenanceScheduled.length });
  if (expiredDocuments.length) attention.push({ code: 'documents_expired', label: 'Documentos vencidos', count: expiredDocuments.length });
  if (expiringDocuments.length) attention.push({ code: 'documents_expiring', label: 'Documentos vencendo em até 30 dias', count: expiringDocuments.length });

  return {
    summary: {
      assets_total: assets.length,
      assets_active: activeAssetIds.size,
      assets_available: availableAssets.length,
      compositions_active: compositions.filter((composition) => composition.status === 'active').length,
      tires_installed: tires.filter((tire) => tire.status === 'installed').length,
      tires_stock: tires.filter((tire) => tire.status === 'stock').length,
      maintenance_open: maintenanceOpen.length,
      maintenance_scheduled: maintenanceScheduled.length,
      documents_attention: expiredDocuments.length + expiringDocuments.length,
      active_freight_assignments: freightAssignments.length,
    },
    attention,
    assets,
    compositions,
    driver_assignments: driverAssignments,
    freight_assignments: freightAssignments,
    tires,
    maintenance,
    documents,
    odometers,
  };
}

// Fonte enxuta da Central de Pendências: só as tabelas/colunas que a
// derivação usa. Reusar getOverview buscava pneus+histórico, fretes e
// odômetros inteiros (select *) para descartar antes da resposta — era o
// maior custo de GET /fleet/pendencias. O recorte operacional é o mesmo:
// assets/compositions pela unidade; assignments/manutenção/documentos
// filtrados pelos ativos/composições acessíveis, como no overview.
async function getPendenciasSource(supabase, { empresaId, operationalScope = null }) {
  requireEmpresa(empresaId);
  let assetsQuery = supabase.from('fleet_assets')
    .select('id, plate, internal_identifier, status, created_at, unidade_operacional_id');
  assetsQuery = applyOperationalScope(assetsQuery, operationalScope)
    .eq('empresa_id', empresaId).order('created_at', { ascending: false });
  let compositionsQuery = supabase.from('vehicle_compositions')
    .select('id, code, status, created_at, unidade_operacional_id, vehicle_composition_members:vehicle_composition_members!veh_comp_members_comp_empresa_fk(asset_id, valid_until)')
    .eq('empresa_id', empresaId);
  compositionsQuery = applyOperationalScope(compositionsQuery, operationalScope)
    .order('created_at', { ascending: false });

  const [assetsRes, compositionsRes, assignmentsRes, maintenanceRes, documentsRes] = await Promise.all([
    assetsQuery,
    compositionsQuery,
    supabase.from('driver_vehicle_assignments')
      .select('asset_id, composition_id')
      .eq('empresa_id', empresaId)
      .eq('assignment_status', 'active')
      .is('valid_until', null),
    supabase.from('maintenance_events')
      .select('id, asset_id, status, work_order, supplier, scheduled_at, created_at')
      .eq('empresa_id', empresaId)
      .in('status', ['open', 'scheduled'])
      .order('created_at', { ascending: false }),
    supabase.from('asset_documents')
      .select('id, asset_id, document_type, nome_documento, expires_at')
      .eq('empresa_id', empresaId)
      .not('expires_at', 'is', null)
      .order('created_at', { ascending: false }),
  ]);
  for (const res of [assetsRes, compositionsRes, assignmentsRes, maintenanceRes, documentsRes]) {
    throwDatabaseError(res.error);
  }
  const assets = assetsRes.data || [];
  const compositions = compositionsRes.data || [];
  const assetIds = broadScope(operationalScope) ? null : assets.map((asset) => asset.id);
  const compositionIds = broadScope(operationalScope) ? null : compositions.map((composition) => composition.id);
  const accessibleAssets = assetIds === null ? null : new Set(assetIds);
  return {
    assets,
    compositions,
    driver_assignments: filterByAccessibleTargets(assignmentsRes.data || [], assetIds, compositionIds),
    maintenance: accessibleAssets === null
      ? (maintenanceRes.data || [])
      : (maintenanceRes.data || []).filter((row) => accessibleAssets.has(row.asset_id)),
    documents: accessibleAssets === null
      ? (documentsRes.data || [])
      : (documentsRes.data || []).filter((row) => accessibleAssets.has(row.asset_id)),
  };
}

async function listTargetRows(supabase, table, empresaId, predicate) {
  const { data, error } = await supabase
    .from(table)
    .select('*')
    .eq('empresa_id', empresaId)
    .order('created_at', { ascending: false })
    .limit(200);
  throwDatabaseError(error);
  return (data || []).filter(predicate);
}

async function getAssetDetail(supabase, { empresaId, assetId, operationalScope = null }) {
  requireEmpresa(empresaId);
  const asset = await oneByEmpresa(supabase, 'fleet_assets', empresaId, assetId, '*');
  if (!asset) throw new FleetError(404, 'Ativo não encontrado no tenant.', 'asset_not_found');
  ensureUnitAccess(operationalScope, asset.unidade_operacional_id);
  const { data: memberships, error: membershipError } = await supabase
    .from('vehicle_composition_members')
    .select('*, vehicle_compositions:vehicle_compositions!veh_comp_members_comp_empresa_fk(*)')
    .eq('empresa_id', empresaId)
    .eq('asset_id', assetId)
    .order('created_at', { ascending: false });
  throwDatabaseError(membershipError);
  const compositionIds = [...new Set((memberships || []).map((member) => member.composition_id).filter(Boolean))];
  const [documents, odometers, maintenance, tires, driverAssignments, freightAssignments] = await Promise.all([
    listDocuments(supabase, { empresaId, assetId, operationalScope }),
    listOdometerEvents(supabase, { empresaId, query: { asset_id: assetId }, operationalScope }),
    listMaintenanceEvents(supabase, { empresaId, query: { asset_id: assetId }, operationalScope }),
    listTires(supabase, { empresaId, operationalScope }),
    listTargetRows(supabase, 'driver_vehicle_assignments', empresaId, (row) => row.asset_id === assetId || compositionIds.includes(row.composition_id)),
    listTargetRows(supabase, 'freight_vehicle_assignments', empresaId, (row) => row.asset_id === assetId || compositionIds.includes(row.composition_id)),
  ]);
  return {
    asset,
    composition_memberships: memberships || [],
    current_compositions: (memberships || []).filter((member) => !member.valid_until),
    driver_assignments: driverAssignments,
    freight_assignments: freightAssignments,
    documents,
    odometers,
    maintenance,
    tires: tires.filter((tire) => tire.current_asset_id === assetId),
    legacy_bridge: {
      status: 'not_inferred',
      message: 'Fretes legados sem vínculo Fleet explícito não são inferidos por placa.',
    },
  };
}

async function getCompositionDetail(supabase, { empresaId, compositionId, operationalScope = null }) {
  requireEmpresa(empresaId);
  const composition = await oneByEmpresa(supabase, 'vehicle_compositions', empresaId, compositionId, '*');
  if (!composition) throw new FleetError(404, 'Composição não encontrada no tenant.', 'composition_not_found');
  ensureUnitAccess(operationalScope, composition.unidade_operacional_id);
  const { data: members, error } = await supabase
    .from('vehicle_composition_members')
    .select('*, fleet_assets:fleet_assets!veh_comp_members_asset_empresa_fk(*)')
    .eq('empresa_id', empresaId)
    .eq('composition_id', compositionId)
    .order('position_order', { ascending: true });
  throwDatabaseError(error);
  const [driverAssignments, freightAssignments] = await Promise.all([
    listTargetRows(supabase, 'driver_vehicle_assignments', empresaId, (row) => row.composition_id === compositionId),
    listTargetRows(supabase, 'freight_vehicle_assignments', empresaId, (row) => row.composition_id === compositionId),
  ]);
  return {
    composition,
    members: members || [],
    driver_assignments: driverAssignments,
    freight_assignments: freightAssignments,
    legacy_bridge: {
      status: 'not_inferred',
      message: 'Fretes legados sem vínculo Fleet explícito não são inferidos por placa.',
    },
  };
}

async function driverHandoff(supabase, { empresaId, user, body, operationalScope = null, correlation = null }) {
  requireEmpresa(empresaId);
  const driverId = text(body.driver_id);
  if (!driverId) throw new FleetError(422, 'driver_id obrigatório.', 'missing_driver');
  await requireDriver(supabase, empresaId, driverId);
  const target = targetPayload(body);
  const targetRow = await requireTarget(supabase, empresaId, target);
  ensureUnitAccess(operationalScope, targetRow.unidade_operacional_id);
  const { data, error } = await supabase.rpc('fleet_driver_handoff', {
    p_empresa_id: empresaId,
    p_driver_id: driverId,
    p_asset_id: target.asset_id,
    p_composition_id: target.composition_id,
    p_valid_from: text(body.valid_from) || null,
    p_reason: text(body.reason ?? body.ended_reason),
    p_actor_id: actorId(user),
    p_request_id: text(correlation?.request_id),
    p_correlation_id: text(correlation?.correlation_id),
  });
  throwDatabaseError(error);
  return Array.isArray(data) ? data[0] : data;
}

const AUDIT_SOURCES = [
  ['fleet_assets', 'Ativo', (r) => r.internal_identifier || r.plate || r.id],
  ['vehicle_compositions', 'Composição', (r) => r.code || r.id],
  ['vehicle_composition_members', 'Membro de composição', (r) => r.member_role || r.id],
  ['driver_vehicle_assignments', 'Vínculo de motorista', (r) => r.assignment_status || r.id],
  ['tires', 'Pneu', (r) => r.fire_number || r.id],
  ['tire_installations', 'Instalação de pneu', (r) => r.position_label || r.id],
  ['maintenance_events', 'Manutenção', (r) => r.work_order || r.category || r.id],
  ['asset_documents', 'Documento', (r) => r.document_type || r.id],
  ['odometer_events', 'Odômetro', (r) => `${r.reading_km} km`],
];

async function getFleetAudit(supabase, { empresaId, limit = 200 }) {
  requireEmpresa(empresaId);
  const batches = await Promise.all(AUDIT_SOURCES.map(async ([table, entity, label]) => {
    const { data, error } = await supabase.from(table).select('*').eq('empresa_id', empresaId)
      .order('created_at', { ascending: false }).limit(200);
    throwDatabaseError(error);
    return (data || []).flatMap((row) => {
      const events = [{ id: `${table}:${row.id}:created`, entity, entity_id: row.id, label: label(row),
        action: 'Criado/registrado', occurred_at: row.created_at || row.valid_from || row.occurred_at || null,
        actor_id: row.created_by || row.recorded_by || null }];
      const endedAt = row.valid_until || row.removed_at || null;
      if (endedAt) events.push({ id: `${table}:${row.id}:ended`, entity, entity_id: row.id, label: label(row),
        action: 'Encerrado/removido', occurred_at: endedAt, actor_id: row.updated_by || row.created_by || null });
      if (row.updated_at && row.created_at && row.updated_at !== row.created_at) {
        events.push({ id: `${table}:${row.id}:updated`, entity, entity_id: row.id, label: label(row),
          action: ['archived', 'cancelled'].includes(row.status) ? 'Cancelado/arquivado' : 'Atualizado',
          occurred_at: row.updated_at, actor_id: row.updated_by || null });
      }
      return events;
    });
  }));
  const events = batches.flat().filter((e) => e.occurred_at)
    .sort((a, b) => new Date(b.occurred_at) - new Date(a.occurred_at)).slice(0, Math.min(limit, 500));
  const actorIds = [...new Set(events.map((e) => e.actor_id).filter(Boolean))];
  const names = new Map();
  if (actorIds.length) {
    const { data } = await supabase.from('usuarios').select('id, nome').in('id', actorIds);
    (data || []).forEach((u) => names.set(u.id, u.nome));
  }
  return { events: events.map((e) => ({ ...e, actor_name: names.get(e.actor_id) || (e.actor_id ? 'Usuário registrado' : 'Sistema') })) };
}

async function getFleetReport(supabase, opts) {
  const [overview, audit] = await Promise.all([getOverview(supabase, opts), getFleetAudit(supabase, opts)]);
  return { generated_at: new Date().toISOString(), summary: overview.summary, attention: overview.attention, audit_events: audit.events };
}

async function archiveFleetRecord(supabase, { empresaId, user, table, id, status }) {
  requireEmpresa(empresaId);
  const row = await requireByEmpresa(supabase, table, empresaId, id, 'fleet_record');
  const { data, error } = await supabase.from(table)
    .update({ status, updated_by: actorId(user), updated_at: new Date().toISOString() })
    .eq('empresa_id', empresaId).eq('id', row.id).select('*').single();
  throwDatabaseError(error);
  return data;
}

module.exports = {
  ASSET_TYPES,
  ASSET_STATUS,
  COMPOSITION_STATUS,
  MEMBER_ROLES,
  TIRE_STATUS,
  MAINTENANCE_STATUS,
  FleetError,
  buildAssetPayload,
  buildCompositionPayload,
  buildTirePayload,
  buildMaintenancePayload,
  buildDocumentPayload,
  databaseError,
  targetPayload,
  getOverview,
  getPendenciasSource,
  getAssetDetail,
  listAssets,
  createAsset,
  updateAsset,
  listCompositions,
  getCompositionDetail,
  createComposition,
  addCompositionMember,
  endCompositionMember,
  createDriverAssignment,
  endDriverAssignment,
  driverHandoff,
  createFreightAssignment,
  listTires,
  createTire,
  installTire,
  removeTireInstallation,
  createTireEvent,
  listMaintenanceEvents,
  createMaintenanceEvent,
  updateMaintenanceEvent,
  listDocuments,
  createAssetDocument,
  uploadAssetDocument,
  createAssetDocumentSignedUrl,
  listOdometerEvents,
  createOdometerEvent,
  getFleetAudit,
  getFleetReport,
  archiveFleetRecord,
  FLEET_DOCUMENTS_BUCKET,
  SIGNED_URL_TTL_SECONDS,
};
