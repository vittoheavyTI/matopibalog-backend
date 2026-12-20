'use strict';

// SMS fallback de rastreabilidade — protocolo compacto PREPARADO, sem
// gateway contratado e sem envio ativo. Ver docs/rastreabilidade-sms.md
// para arquitetura, permissoes e por que o envio sob demanda nao e
// viavel hoje sem custo/gateway. Codigo proprio, sem terceiros/GPL.
//
// Formato (1 SMS, ASCII): ML1;<frete8>;<latE5>;<lonE5>;<accM>;<bat>;<epochMin>;<chk>
//  - frete8: 8 primeiros hex do id do frete (correlacao, nao autorizacao)
//  - latE5/lonE5: coordenada * 1e5, inteiro com sinal (~1 m de resolucao)
//  - accM: precisao em metros (0-9999, vazio = desconhecida)
//  - bat: bateria 0-100 (vazio = desconhecida)
//  - epochMin: minutos desde epoch UTC da captura
//  - chk: soma dos codigos dos campos anteriores mod 97, 2 digitos
//    (detecta erro de transmissao; NAO e autenticacao — a ingestao
//    futura exige segredo por aparelho/HMAC no gateway, ver doc).

const PREFIXO = 'ML1';

function checksum(corpo) {
  let soma = 0;
  for (let i = 0; i < corpo.length; i += 1) soma += corpo.charCodeAt(i);
  return String(soma % 97).padStart(2, '0');
}

function codificarSmsPosicao({ freteId, latitude, longitude, accuracyM, bateriaPct, capturedAt }) {
  const frete8 = String(freteId || '').replace(/-/g, '').slice(0, 8).toLowerCase();
  const lat = Number(latitude);
  const lon = Number(longitude);
  const captura = new Date(capturedAt || '');
  if (!/^[0-9a-f]{8}$/.test(frete8)) throw new Error('freteId invalido para SMS.');
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw new Error('latitude invalida para SMS.');
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) throw new Error('longitude invalida para SMS.');
  if (Number.isNaN(captura.getTime())) throw new Error('capturedAt invalido para SMS.');
  const acc = Number.isFinite(Number(accuracyM)) && accuracyM != null
    ? String(Math.min(9999, Math.max(0, Math.round(Number(accuracyM))))) : '';
  const bat = Number.isFinite(Number(bateriaPct)) && bateriaPct != null
    ? String(Math.min(100, Math.max(0, Math.round(Number(bateriaPct))))) : '';
  const corpo = [
    PREFIXO, frete8,
    String(Math.round(lat * 1e5)), String(Math.round(lon * 1e5)),
    acc, bat, String(Math.floor(captura.getTime() / 60000)),
  ].join(';');
  return `${corpo};${checksum(corpo)}`;
}

function decodificarSmsPosicao(texto) {
  const partes = String(texto || '').trim().split(';');
  if (partes.length !== 8 || partes[0] !== PREFIXO) return null;
  const corpo = partes.slice(0, 7).join(';');
  if (checksum(corpo) !== partes[7]) return null;
  const [, frete8, latE5, lonE5, acc, bat, epochMin] = partes;
  if (!/^[0-9a-f]{8}$/.test(frete8)) return null;
  const latitude = Number(latE5) / 1e5;
  const longitude = Number(lonE5) / 1e5;
  const minutos = Number(epochMin);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null;
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;
  if (!Number.isInteger(minutos) || minutos <= 0) return null;
  return {
    frete_prefixo: frete8,
    latitude,
    longitude,
    accuracy_m: acc === '' ? null : Number(acc),
    bateria_pct: bat === '' ? null : Number(bat),
    captured_at: new Date(minutos * 60000).toISOString(),
    source: 'sms_fallback',
  };
}

module.exports = { codificarSmsPosicao, decodificarSmsPosicao };
