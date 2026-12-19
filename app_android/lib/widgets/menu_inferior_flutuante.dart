import 'package:flutter/material.dart';
import '../theme/app_tokens.dart';

/// Destinos de primeiro nível do app do motorista.
///
/// Padrão familiar (Lei de Jakob): menu inferior flutuante no modelo
/// consagrado, 3 a 5 destinos com ícone + rótulo de texto, ação principal
/// destacada no centro e badge só para pendência que exige ação.
/// Destinos além dos cinco ficam na página "Mais" da própria barra
/// (selecionável como qualquer aba), nunca espremidos nem em barra lateral.
enum DestinoApp { inicio, historico, minhaViagem, avisos, suporte, mais }

class MenuInferiorFlutuante extends StatelessWidget {
  const MenuInferiorFlutuante({
    super.key,
    required this.destinoAtual,
    required this.onDestino,
    required this.onAcaoCentral,
    this.pendencias = 0,
    this.avisosNaoLidos = 0,
  });

  /// Destino selecionado; `null` quando nenhum item da barra está ativo
  /// (ex.: Avisos ou Suporte abertos a partir do sino ou do Mais).
  final DestinoApp? destinoAtual;
  final ValueChanged<DestinoApp> onDestino;

  /// Ação principal central ("Novo"): abre as opções de lançamento.
  final VoidCallback onAcaoCentral;

  /// Chamados aguardando o usuário (badge no Mais, onde vive o suporte).
  final int pendencias;

  /// Avisos não lidos: badge no "Mais" (Avisos vive no sino e no Mais,
  /// sem perder o sinal de pendência na barra).
  final int avisosNaoLidos;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
        child: Material(
          color: AppTokens.superficieEscura,
          elevation: 8,
          shadowColor: Colors.black.withValues(alpha: 0.35),
          borderRadius: BorderRadius.circular(AppTokens.raioMenu),
          child: SizedBox(
            height: AppTokens.alturaMenu,
            child: Row(
              children: [
                _ItemMenu(
                  icone: Icons.home_outlined,
                  iconeAtivo: Icons.home,
                  rotulo: 'Início',
                  ativo: destinoAtual == DestinoApp.inicio,
                  onTap: () => onDestino(DestinoApp.inicio),
                ),
                _ItemMenu(
                  icone: Icons.history,
                  iconeAtivo: Icons.history,
                  rotulo: 'Histórico',
                  ativo: destinoAtual == DestinoApp.historico,
                  onTap: () => onDestino(DestinoApp.historico),
                ),
                _AcaoCentral(onTap: onAcaoCentral),
                _ItemMenu(
                  icone: Icons.local_shipping_outlined,
                  iconeAtivo: Icons.local_shipping,
                  rotulo: 'Minha viagem',
                  ativo: destinoAtual == DestinoApp.minhaViagem,
                  onTap: () => onDestino(DestinoApp.minhaViagem),
                ),
                _ItemMenu(
                  icone: Icons.menu,
                  iconeAtivo: Icons.menu,
                  rotulo: 'Mais',
                  badge: avisosNaoLidos + pendencias,
                  badgeRotulo: 'avisos não lidos',
                  ativo: destinoAtual == DestinoApp.mais,
                  onTap: () => onDestino(DestinoApp.mais),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _ItemMenu extends StatelessWidget {
  const _ItemMenu({
    required this.icone,
    required this.iconeAtivo,
    required this.rotulo,
    required this.ativo,
    required this.onTap,
    this.badge = 0,
    this.badgeRotulo = 'aguardando você',
  });

  final IconData icone;
  final IconData iconeAtivo;
  final String rotulo;
  final bool ativo;
  final VoidCallback onTap;
  final int badge;
  final String badgeRotulo;

  @override
  Widget build(BuildContext context) {
    final cor = ativo ? Colors.white : Colors.white.withValues(alpha: 0.72);
    return Expanded(
      child: Semantics(
        button: true,
        selected: ativo,
        label: badge > 0 ? '$rotulo, $badge $badgeRotulo' : rotulo,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(AppTokens.raioMenu),
          child: ConstrainedBox(
            constraints:
                const BoxConstraints(minHeight: AppTokens.alvoMinimo),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 14, vertical: 3),
                  decoration: BoxDecoration(
                    color: ativo
                        ? AppTokens.primario
                        : Colors.transparent,
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Badge(
                    isLabelVisible: badge > 0,
                    backgroundColor: AppTokens.erro,
                    textColor: Colors.white,
                    label: Text(
                      badge > 99 ? '99+' : '$badge',
                      style: const TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                    child: Icon(ativo ? iconeAtivo : icone,
                        size: 24, color: cor),
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  rotulo,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: ativo ? FontWeight.bold : FontWeight.w500,
                    color: cor,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _AcaoCentral extends StatelessWidget {
  const _AcaoCentral({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Semantics(
        button: true,
        label: 'Novo lançamento',
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(AppTokens.raioMenu),
          child: ConstrainedBox(
            constraints:
                const BoxConstraints(minHeight: AppTokens.alvoMinimo),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Container(
                  width: 40,
                  height: 40,
                  decoration: const BoxDecoration(
                    color: AppTokens.foco,
                    shape: BoxShape.circle,
                  ),
                  child: const Icon(Icons.add, size: 26, color: Colors.white),
                ),
                const SizedBox(height: 2),
                const Text(
                  'Novo',
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.bold,
                    color: Colors.white,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
