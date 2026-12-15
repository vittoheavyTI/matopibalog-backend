import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../providers/auth_provider.dart';
import '../providers/finance_provider.dart';
import '../utils/regime_motorista.dart';
import 'detalhe_viagem_screen.dart';
import 'dispatch_ofertas_screen.dart';

/// Minha viagem: viagem/frete em andamento (documentos, comprovante e
/// finalizar vivem no detalhe) e ofertas da próxima. Localização é
/// automática durante a viagem — sem botão de enviar.
class MinhaViagemScreen extends StatelessWidget {
  const MinhaViagemScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final finance = context.watch<FinanceProvider>();
    final regime = context.watch<AuthProvider>().regime;
    final palavra = regime.palavra;
    final ativa = finance.freteAtivo;
    return Scaffold(
      appBar: AppBar(title: Text('Minha ${palavra.toLowerCase()}')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (ativa != null)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      '${ativa['origem'] ?? '-'} \u2192 ${ativa['destino'] ?? '-'}',
                      style: const TextStyle(
                          fontSize: 17, fontWeight: FontWeight.bold),
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'Localização automática durante a viagem — basta '
                      'internet no aparelho, sem você enviar nada.',
                    ),
                    const SizedBox(height: 12),
                    ElevatedButton(
                      onPressed: () => Navigator.of(context).push(
                        MaterialPageRoute(
                          builder: (_) => DetalheViagemScreen(frete: ativa),
                        ),
                      ),
                      child: Text(
                          'Abrir a ${palavra.toLowerCase()}: documentos e comprovante'),
                    ),
                  ],
                ),
              ),
            )
          else
            Card(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text(
                  'Sem ${palavra.toLowerCase()} em andamento agora.',
                  textAlign: TextAlign.center,
                ),
              ),
            ),
          const SizedBox(height: 16),
          Card(
            child: ListTile(
              leading: const Icon(Icons.local_shipping_outlined),
              title: Text('Ofertas de ${palavra.toLowerCase()}'),
              subtitle:
                  Text('${regime.palavraPlural} esperando motorista'),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(
                    builder: (_) => const DispatchOfertasScreen()),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
