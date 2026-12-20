// Mapa embutido da Mesa de Frete — decisão (2026-12-20):
// OpenStreetMap embutido (iframe oficial de exportação), SEM chave e SEM
// custo, com atribuição visível. Google Maps embutido exigiria chave de
// API + conta de faturamento (gate do dono) e MapLibre + tiles próprios
// exigiria hospedar tiles/estilo (infra nova). O iframe do OSM cobre o
// uso da Mesa (conferir origem/pontos, arrastar e dar zoom) e a troca
// futura de provedor fica isolada neste arquivo.
//
// Quem controla: o super-admin, em Configurações → Sistema → Mapa da
// Mesa (`mapa_mesa` na config global da plataforma). A escolha replica
// para todos os clientes via GET /configuracoes/public (cache de 60 s),
// sem deploy. Valores fora do contrato caem no padrão seguro (OSM).

import type { Coordenadas } from './localizacaoColada';

export type MapaMesaConfig = { provedor: 'osm' | 'desligado' };

export const MAPA_MESA_PADRAO: MapaMesaConfig = { provedor: 'osm' };

export function normalizarMapaMesa(valor: unknown): MapaMesaConfig {
  const provedor = (valor as { provedor?: unknown } | null)?.provedor;
  return provedor === 'desligado' ? { provedor: 'desligado' } : { ...MAPA_MESA_PADRAO };
}

/**
 * URL do mapa embutido enquadrando todos os pontos (com margem). O embed
 * do OSM aceita um marcador — vai no primeiro ponto; os demais aparecem
 * enquadrados e listados ao lado do mapa com link próprio.
 */
export function urlMapaEmbutido(pontos: Coordenadas[]): string | null {
  const validos = (pontos || []).filter(
    (p) => Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude),
  );
  if (!validos.length) return null;
  const lats = validos.map((p) => p.latitude);
  const lngs = validos.map((p) => p.longitude);
  // Margem proporcional à extensão, com piso para ponto único não virar
  // zoom de rua ilegível (~2 km) nem teto que esconda a fazenda.
  const margemLat = Math.max(0.02, (Math.max(...lats) - Math.min(...lats)) * 0.25);
  const margemLng = Math.max(0.02, (Math.max(...lngs) - Math.min(...lngs)) * 0.25);
  const bbox = [
    Math.max(-180, Math.min(...lngs) - margemLng),
    Math.max(-90, Math.min(...lats) - margemLat),
    Math.min(180, Math.max(...lngs) + margemLng),
    Math.min(90, Math.max(...lats) + margemLat),
  ].map((n) => n.toFixed(6)).join(',');
  const marcador = `${validos[0].latitude},${validos[0].longitude}`;
  return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${marcador}`;
}

export function urlAbrirMapa(ponto: Coordenadas): string {
  return `https://www.openstreetmap.org/?mlat=${ponto.latitude}&mlon=${ponto.longitude}#map=15/${ponto.latitude}/${ponto.longitude}`;
}
