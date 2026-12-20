// Mapa vivo das estradas — contrato tolerante com o backend.
//
// Endpoint esperado (ainda pode não existir; a UI trata a ausência sem
// inventar dado):
//   GET /estradas/rotas?origem=<texto>&destino=<texto>
//       [&origem_latitude=<n>&origem_longitude=<n>]
// Resposta esperada (todas as chaves opcionais, nomes em pt-BR ou en):
//   {
//     rotas: [{
//       id, nome|resumo|summary,
//       distancia_km|distance_km, tempo_min|duracao_min|duration_minutes,
//       velocidade_media_kmh|average_speed_kmh,
//       condicoes: [{ tipo, descricao, trecho, severidade }],
//       alertas:    [{ tipo, descricao|mensagem, trecho, severidade }],
//     }],
//     alertas: [...],            // alertas gerais do trajeto
//     fonte|source, atualizado_em|updated_at
//   }
// Também aceita o envelope { data: {...} } e uma lista pura de rotas.
// Tipos de condição conhecidos: asfalto, terra, buraco, ponte, atoleiro,
// fiscalizacao, parada, dormida (desconhecido vira rótulo legível, nunca some).

export type CondicaoEstrada = {
  tipo: string;
  rotulo: string;
  descricao: string | null;
  trecho: string | null;
  severidade: 'baixa' | 'media' | 'alta' | 'critica' | null;
};

export type RotaAlternativaEstrada = {
  id: string;
  nome: string;
  distanciaKm: number | null;
  tempoMin: number | null;
  velocidadeMediaKmh: number | null;
  velocidadeCalculada: boolean;
  condicoes: CondicaoEstrada[];
  alertas: CondicaoEstrada[];
  geometria: { latitude: number; longitude: number }[];
};

export type MapaVivoEstradas = {
  rotas: RotaAlternativaEstrada[];
  alertasGerais: CondicaoEstrada[];
  fonte: string | null;
  atualizadoEm: string | null;
};

const ROTULOS: Record<string, string> = {
  asfalto: 'Asfalto',
  terra: 'Estrada de terra',
  buraco: 'Buracos',
  buracos: 'Buracos',
  ponte: 'Ponte',
  atoleiro: 'Atoleiro',
  fiscalizacao: 'Fiscalização',
  parada: 'Parada',
  dormida: 'Dormida',
  pedagio: 'Pedágio',
  obra: 'Obra na pista',
  obras: 'Obra na pista',
  interditada: 'Via interditada',
  interdição: 'Via interditada',
  chuva: 'Chuva',
  neblina: 'Neblina',
  acidente: 'Acidente',
  congestionamento: 'Congestionamento',
  balanca: 'Balança',
  posto: 'Posto de combustível',
  restaurante: 'Restaurante',
};

const semAcento = (v: string) =>
  v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function rotuloCondicao(tipo: unknown): string {
  const bruto = String(tipo ?? '').trim();
  if (!bruto) return 'Condição da estrada';
  const chave = semAcento(bruto).replace(/[\s-]+/g, '_');
  if (ROTULOS[chave]) return ROTULOS[chave];
  const legivel = bruto.replace(/[_-]+/g, ' ').trim();
  return legivel.charAt(0).toUpperCase() + legivel.slice(1);
}

function numeroPositivo(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function textoOuNull(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s : null;
}

function severidade(v: unknown): CondicaoEstrada['severidade'] {
  const s = semAcento(String(v ?? ''));
  if (['critica', 'critical', 'grave'].includes(s)) return 'critica';
  if (['alta', 'high', 'severa'].includes(s)) return 'alta';
  if (['media', 'medium', 'moderada'].includes(s)) return 'media';
  if (['baixa', 'low', 'leve', 'info', 'informativa'].includes(s)) return 'baixa';
  return null;
}

export const ROTULO_SEVERIDADE: Record<NonNullable<CondicaoEstrada['severidade']>, string> = {
  baixa: 'atenção baixa',
  media: 'atenção média',
  alta: 'atenção alta',
  critica: 'crítico',
};

function normalizarCondicao(raw: unknown): CondicaoEstrada | null {
  if (typeof raw === 'string') {
    const tipo = raw.trim();
    return tipo
      ? { tipo: semAcento(tipo), rotulo: rotuloCondicao(tipo), descricao: null, trecho: null, severidade: null }
      : null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const tipoBruto = textoOuNull(c.tipo ?? c.type ?? c.categoria ?? c.category) ?? '';
  const descricao = textoOuNull(c.descricao ?? c.description ?? c.mensagem ?? c.message ?? c.detalhe);
  if (!tipoBruto && !descricao) return null;
  return {
    tipo: semAcento(tipoBruto || 'condicao'),
    rotulo: rotuloCondicao(tipoBruto || descricao),
    descricao,
    trecho: textoOuNull(c.trecho ?? c.segment ?? c.local ?? c.location ?? c.km),
    severidade: severidade(c.severidade ?? c.severity ?? c.nivel ?? c.level),
  };
}

function normalizarLista(raw: unknown): CondicaoEstrada[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizarCondicao).filter((c): c is CondicaoEstrada => c !== null);
}

function normalizarRota(raw: unknown, indice: number): RotaAlternativaEstrada | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const distanciaKm = numeroPositivo(r.distancia_km ?? r.distance_km ?? r.distancia ?? r.distance);
  const tempoMin = numeroPositivo(
    r.tempo_min ?? r.duracao_min ?? r.duration_minutes ?? r.tempo_minutos ?? r.duration_min,
  );
  const velocidadeInformada = numeroPositivo(
    r.velocidade_media_kmh ?? r.average_speed_kmh ?? r.velocidade_kmh ?? r.speed_kmh,
  );
  // Sem velocidade do backend, a média sai de distância ÷ tempo (conta
  // honesta, marcada como calculada na tela) — nunca um número inventado.
  const velocidadeCalculada = velocidadeInformada === null && distanciaKm !== null && tempoMin !== null;
  const velocidadeMediaKmh = velocidadeInformada
    ?? (velocidadeCalculada ? Math.round((distanciaKm! / (tempoMin! / 60)) * 10) / 10 : null);
  const condicoes = normalizarLista(r.condicoes ?? r.conditions ?? r.trechos_condicao);
  const alertas = normalizarLista(r.alertas ?? r.alerts ?? r.avisos ?? r.warnings);
  const nome = textoOuNull(r.nome ?? r.name ?? r.resumo ?? r.summary ?? r.descricao ?? r.description)
    ?? `Rota ${indice + 1}`;
  const geometria = (Array.isArray(r.geometria) ? r.geometria : [])
    .map((p: any) => ({ latitude: Number(p?.latitude), longitude: Number(p?.longitude) }))
    .filter((p: any) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
  if (distanciaKm === null && tempoMin === null && !condicoes.length && !alertas.length && geometria.length < 2) return null;
  return {
    id: String(r.id ?? r.rota_id ?? `rota-${indice + 1}`),
    nome,
    distanciaKm,
    tempoMin,
    velocidadeMediaKmh,
    velocidadeCalculada,
    condicoes,
    alertas,
    geometria,
  };
}

// Retorna null quando o payload não traz nenhuma rota/alerta aproveitável
// (estado vazio honesto na tela, sem fingir que a estrada está livre).
export function normalizarMapaVivoEstradas(payload: unknown): MapaVivoEstradas | null {
  if (!payload || typeof payload !== 'object') return null;
  const raiz = (Array.isArray(payload)
    ? { rotas: payload }
    : ((payload as Record<string, unknown>).data && typeof (payload as Record<string, unknown>).data === 'object'
      ? ((payload as Record<string, unknown>).data as Record<string, unknown>)
      : (payload as Record<string, unknown>)));
  const rotasBrutas = raiz.rotas ?? raiz.routes ?? raiz.alternativas ?? raiz.alternatives;
  const rotas = Array.isArray(rotasBrutas)
    ? rotasBrutas.map(normalizarRota).filter((r): r is RotaAlternativaEstrada => r !== null)
    : [];
  const alertasGerais = normalizarLista(raiz.alertas ?? raiz.alerts ?? raiz.avisos);
  // Condições soltas na raiz (sem rota) viram uma rota única de referência.
  const condicoesRaiz = normalizarLista(raiz.condicoes ?? raiz.conditions);
  if (!rotas.length && condicoesRaiz.length) {
    rotas.push({
      id: 'rota-unica', nome: 'Trajeto informado', distanciaKm: null, tempoMin: null,
      velocidadeMediaKmh: null, velocidadeCalculada: false, condicoes: condicoesRaiz, alertas: [], geometria: [],
    });
  }
  if (!rotas.length && !alertasGerais.length) return null;
  return {
    rotas,
    alertasGerais,
    fonte: textoOuNull(raiz.fonte ?? raiz.source ?? raiz.provedor ?? raiz.provider),
    atualizadoEm: textoOuNull(raiz.atualizado_em ?? raiz.updated_at ?? raiz.gerado_em),
  };
}

// 404/405/501 = endpoint ainda não existe no backend (ausência conhecida,
// não erro do operador). O restante é falha de consulta, com tentar de novo.
export function ehAusenciaMapaVivo(erro: unknown): boolean {
  const status = (erro as { response?: { status?: number } } | null)?.response?.status;
  return status === 404 || status === 405 || status === 501;
}

const fmtNumero = (v: number) =>
  v.toLocaleString('pt-BR', { maximumFractionDigits: 1 });

export const formatarDistanciaEstrada = (km: number | null) =>
  km === null ? 'Indisponível' : `${fmtNumero(km)} km`;

export const formatarTempoEstrada = (min: number | null) => {
  if (min === null) return 'Indisponível';
  const total = Math.round(min);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}min` : `${m}min`;
};

export const formatarVelocidadeEstrada = (kmh: number | null) =>
  kmh === null ? 'Indisponível' : `${fmtNumero(kmh)} km/h`;
