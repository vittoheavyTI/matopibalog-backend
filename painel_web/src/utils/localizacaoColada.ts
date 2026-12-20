// Extração de latitude/longitude de localização colada pelo operador na
// Mesa de Frete: compartilhamento do WhatsApp, link completo do Google
// Maps, URI geo:, coordenadas soltas (ponto ou vírgula decimal pt-BR) e
// graus/minutos/segundos. Tudo no navegador, sem chave nem custo.
//
// Limite honesto: link curto (maps.app.goo.gl / goo.gl/maps) não carrega
// as coordenadas no texto e só resolve seguindo o redirecionamento do
// Google — não fazemos isso (sem proxy/SSRF). Nesse caso o operador abre
// o link e cola o endereço completo ou as coordenadas.

export type Coordenadas = { latitude: number; longitude: number };

function valida(latitude: number, longitude: number): Coordenadas | null {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  // 0,0 é placeholder (Golfo da Guiné), nunca uma fazenda no Brasil.
  if (latitude === 0 && longitude === 0) return null;
  return {
    latitude: Math.round(latitude * 1e7) / 1e7,
    longitude: Math.round(longitude * 1e7) / 1e7,
  };
}

/** Número com ponto ou vírgula decimal ("-12.1234" / "-12,1234"). */
function numero(texto: string): number {
  return Number(texto.replace(',', '.'));
}

const PAR = '(-?\\d{1,3}(?:[.,]\\d+)?)\\s*[,;]\\s*(-?\\d{1,3}(?:[.,]\\d+)?)';

/** Link curto do Google Maps: sem coordenadas no texto, não resolve aqui. */
export function ehLinkCurtoMaps(texto: string): boolean {
  return /(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\//i.test(texto || '');
}

function deDms(texto: string): Coordenadas | null {
  // 12°07'24.2"S 45°07'24.2"W (também aceita º, ′, ″ e S/O/W/N/E)
  const re = /(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['′]\s*([\d.,]+)\s*["″]?\s*([NSns])\D+?(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['′]\s*([\d.,]+)\s*["″]?\s*([EWOewo])/;
  const m = texto.match(re);
  if (!m) return null;
  const lat = (Number(m[1]) + Number(m[2]) / 60 + numero(m[3]) / 3600)
    * (/s/i.test(m[4]) ? -1 : 1);
  const lng = (Number(m[5]) + Number(m[6]) / 60 + numero(m[7]) / 3600)
    * (/[wo]/i.test(m[8]) ? -1 : 1);
  return valida(lat, lng);
}

/**
 * Extrai as coordenadas do texto colado, ou null quando não há par
 * reconhecível. Ordem importa: no link do Google Maps o pino exato
 * (!3d!4d) vence o centro da tela (@lat,lng,zoom).
 */
export function extrairCoordenadas(textoBruto: string): Coordenadas | null {
  const texto = String(textoBruto || '').trim();
  if (!texto || ehLinkCurtoMaps(texto)) return null;

  // 1) Pino exato do Google Maps: .../data=...!3d-12.1234!4d-45.1234
  let m = texto.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (m) return valida(Number(m[1]), Number(m[2]));

  // 2) Parâmetros de link: ?q= / &query= / destination= / center= / ll=
  //    (WhatsApp compartilha como https://maps.google.com/?q=lat,lng)
  m = texto.match(new RegExp(`[?&](?:q|query|destination|center|ll|sll)=${PAR}`, 'i'));
  if (m) return valida(numero(m[1]), numero(m[2]));

  // 3) URI geo:lat,lng
  m = texto.match(new RegExp(`geo:${PAR}`, 'i'));
  if (m) return valida(numero(m[1]), numero(m[2]));

  // 4) Centro da tela do Google Maps: /@lat,lng,17z
  m = texto.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,\d+(?:\.\d+)?z)?/);
  if (m) return valida(Number(m[1]), Number(m[2]));

  // 5) Graus/minutos/segundos
  const dms = deDms(texto);
  if (dms) return dms;

  // 6) Rotulado: "Lat: -12,1234 Lng: -45,1234" / "latitude ... longitude ..."
  m = texto.match(/lat(?:itude)?\s*[:=]?\s*(-?\d{1,3}(?:[.,]\d+)?)\D{0,20}?l(?:ng|on|ongitude)\s*[:=]?\s*(-?\d{1,3}(?:[.,]\d+)?)/i);
  if (m) return valida(numero(m[1]), numero(m[2]));

  // 7) Coordenadas soltas com vírgula decimal pt-BR: "-12,1234, -45,1234"
  //    ou separadas por espaço: "-12,1234 -45,1234". Exige decimais nos
  //    dois números para não confundir com texto qualquer com números.
  m = texto.match(/(-?\d{1,3},\d{3,})\s*[,;]?\s+(-?\d{1,3},\d{3,})/)
    || texto.match(/(-?\d{1,3},\d{3,})\s*[,;]\s*(-?\d{1,3},\d{3,})/);
  if (m) return valida(numero(m[1]), numero(m[2]));

  // 8) Coordenadas soltas com ponto decimal: "-12.1234, -45.1234"
  m = texto.match(new RegExp(`^[^\\d-]*${PAR}[^\\d]*$`))
    || texto.match(/(-?\d{1,3}\.\d{3,})\s*[,;]\s*(-?\d{1,3}\.\d{3,})/);
  if (m) return valida(numero(m[1]), numero(m[2]));

  return null;
}

export function formatarCoordenadas(c: Coordenadas): string {
  return `${c.latitude.toFixed(6).replace('.', ',')}, ${c.longitude.toFixed(6).replace('.', ',')}`;
}
