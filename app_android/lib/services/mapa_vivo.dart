import 'package:flutter/material.dart';

/// Mapa vivo das estradas agro: tipos de relato que o motorista registra
/// com um toque durante a viagem (POST /mapa-vivo/relatos). Os códigos
/// são o contrato com o backend (migration 135) — não renomear.
class TipoRelatoEstrada {
  final String codigo;
  final String rotulo;
  final IconData icone;

  const TipoRelatoEstrada(this.codigo, this.rotulo, this.icone);
}

const List<TipoRelatoEstrada> tiposRelatoEstrada = [
  TipoRelatoEstrada('asfalto_bom', 'Asfalto bom', Icons.thumb_up_outlined),
  TipoRelatoEstrada('asfalto_ruim', 'Asfalto ruim', Icons.thumb_down_outlined),
  TipoRelatoEstrada('terra_boa', 'Terra boa', Icons.terrain_outlined),
  TipoRelatoEstrada('terra_ruim', 'Terra ruim', Icons.warning_amber_outlined),
  TipoRelatoEstrada('buraco', 'Buraco', Icons.circle_outlined),
  TipoRelatoEstrada('ponte', 'Ponte', Icons.water_outlined),
  TipoRelatoEstrada('atoleiro', 'Atoleiro', Icons.waves_outlined),
  TipoRelatoEstrada('fiscalizacao', 'Fiscalização', Icons.local_police_outlined),
  TipoRelatoEstrada('parada', 'Parada', Icons.local_parking_outlined),
  TipoRelatoEstrada('dormida', 'Dormida', Icons.bed_outlined),
];

/// Corpo do POST /mapa-vivo/relatos (puro/testável). Sem empresa, cliente
/// ou valor: o mapa é coletivo e só carrega a condição da estrada.
Map<String, dynamic> montarRelatoEstradaBody({
  required String tipo,
  required double latitude,
  required double longitude,
  String? freteId,
}) =>
    {
      'tipo': tipo,
      'latitude': latitude,
      'longitude': longitude,
      if (freteId != null && freteId.isNotEmpty) 'frete_id': freteId,
    };
