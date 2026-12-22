import 'package:flutter/material.dart';
import '../utils/email_formatter.dart';
import '../services/api_service.dart';
import 'confirmacao_otp_screen.dart';
import '../utils/senha.dart';

/// Entrada do motorista vinculado pelo código da empresa.
/// A empresa cadastra o motorista antes e envia o código (MATO-XXXXXX);
/// aqui ele confirma a empresa, informa e-mail + CPF do cadastro e define
/// a própria senha, sem criar conta duplicada.
class MotoristaCodigoScreen extends StatefulWidget {
  const MotoristaCodigoScreen({super.key});

  @override
  State<MotoristaCodigoScreen> createState() => _MotoristaCodigoScreenState();
}

class _MotoristaCodigoScreenState extends State<MotoristaCodigoScreen> {
  final _codigoCtrl = TextEditingController();
  final _emailCtrl = TextEditingController();
  final _cpfCtrl = TextEditingController();
  final _senhaCtrl = TextEditingController();
  final _confirmarCtrl = TextEditingController();
  int _etapa = 0; // 0 código, 1 dados, 2 pronto
  String _empresaNome = '';
  String _erro = '';
  bool _carregando = false;
  bool _showPass = false;
  bool _showConfirmPass = false;

  @override
  void dispose() {
    _codigoCtrl.dispose();
    _emailCtrl.dispose();
    _cpfCtrl.dispose();
    _senhaCtrl.dispose();
    _confirmarCtrl.dispose();
    super.dispose();
  }

  String get _codigo => _codigoCtrl.text.toUpperCase().replaceAll(RegExp(r'\s'), '');

  Future<void> _validarCodigo() async {
    setState(() {
      _erro = '';
      _carregando = true;
    });
    final r = await ApiService.validarCodigoMotorista(_codigo);
    if (!mounted) return;
    setState(() => _carregando = false);
    if (r['_error'] == true) {
      setState(() => _erro = r['message']?.toString() ?? 'Não foi possível validar o código.');
      return;
    }
    setState(() {
      _empresaNome = r['empresa_nome']?.toString() ?? '';
      _etapa = 1;
    });
  }

  Future<void> _concluir() async {
    if (!senhaValida(_senhaCtrl.text)) {
      setState(() => _erro = 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.');
      return;
    }
    if (_senhaCtrl.text != _confirmarCtrl.text) {
      setState(() => _erro = 'As senhas não conferem.');
      return;
    }
    setState(() {
      _erro = '';
      _carregando = true;
    });
    final r = await ApiService.reivindicarMotorista(
      codigoConvite: _codigo,
      email: _emailCtrl.text.trim().toLowerCase(),
      cpf: _cpfCtrl.text,
      senha: _senhaCtrl.text,
    );
    if (!mounted) return;
    setState(() => _carregando = false);
    if (r['_error'] == true) {
      if (r['code'] == 'email_nao_confirmado') {
        final ok = await Navigator.push<bool>(context, MaterialPageRoute(
          builder: (_) => ConfirmacaoOtpScreen(email: _emailCtrl.text.trim().toLowerCase()),
        ));
        if (!mounted) return;
        if (ok == true) {
          setState(() => _erro = 'E-mail confirmado. Toque em Ativar meu acesso.');
          return;
        }
      }
      setState(() => _erro = r['message']?.toString() ?? 'Não foi possível concluir o vínculo.');
      return;
    }
    setState(() => _etapa = 2);
  }

  InputDecoration _decoracao(String rotulo, String dica, {Widget? suffixIcon}) => InputDecoration(
        labelText: rotulo,
        hintText: dica,
        border: const OutlineInputBorder(),
        suffixIcon: suffixIcon,
      );
  Widget _olhinho(bool visivel, VoidCallback alternar) => IconButton(icon: Icon(visivel ? Icons.visibility_off : Icons.visibility), onPressed: alternar);

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Sou motorista')),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Icon(Icons.local_shipping, size: 48),
            const SizedBox(height: 16),
            Text(
              _etapa == 0
                  ? 'Digite o código da empresa que você recebeu por e-mail. Depois confirme seu e-mail com o código de 6 números.'
                  : _etapa == 1
                      ? 'Empresa: $_empresaNome. Informe os dados do cadastro que a empresa fez e defina sua senha.'
                      : 'Vínculo concluído! Seu acesso à empresa $_empresaNome está ativo.',
              textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 16),
            ),
            const SizedBox(height: 24),
            if (_erro.isNotEmpty) ...[
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.surfaceContainerHighest,
                  border: Border.all(color: Colors.red.shade200),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Text(_erro, style: TextStyle(color: Colors.red.shade700)),
              ),
              const SizedBox(height: 16),
            ],
            if (_etapa == 0) ...[
              TextField(
                controller: _codigoCtrl,
                textCapitalization: TextCapitalization.characters,
                autocorrect: false,
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold, letterSpacing: 2),
                decoration: _decoracao('Código da empresa', 'MATO-XXXXXX'),
              ),
              const SizedBox(height: 16),
              SizedBox(
                height: 50,
                child: ElevatedButton(
                  onPressed: _carregando ? null : _validarCodigo,
                  child: Text(_carregando ? 'Validando...' : 'Continuar'),
                ),
              ),
            ],
            if (_etapa == 1) ...[
              TextField(
                controller: _emailCtrl,
                keyboardType: TextInputType.emailAddress,
                textCapitalization: TextCapitalization.none,
                autocorrect: false,
                enableSuggestions: false,
                inputFormatters: [emailMinusculasFormatter],
                decoration: _decoracao('E-mail cadastrado pela empresa', 'seu@email.com'),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _cpfCtrl,
                keyboardType: TextInputType.number,
                decoration: _decoracao('CPF', '000.000.000-00'),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _senhaCtrl,
                obscureText: !_showPass,
                decoration: _decoracao('Defina sua senha', 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.', suffixIcon: _olhinho(_showPass, () => setState(() => _showPass = !_showPass))),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _confirmarCtrl,
                obscureText: !_showConfirmPass,
                decoration: _decoracao('Confirme a senha', 'Repita a senha', suffixIcon: _olhinho(_showConfirmPass, () => setState(() => _showConfirmPass = !_showConfirmPass))),
              ),
              const SizedBox(height: 16),
              SizedBox(
                height: 50,
                child: ElevatedButton(
                  onPressed: _carregando ? null : _concluir,
                  child: Text(_carregando ? 'Concluindo...' : 'Ativar meu acesso'),
                ),
              ),
              TextButton(
                onPressed: () async {
                  final email = _emailCtrl.text.trim().toLowerCase();
                  if (!email.contains('@')) {
                    setState(() => _erro = 'Informe o e-mail cadastrado pela empresa.');
                    return;
                  }
                  await ApiService.enviarCodigoConfirmacao(email);
                  if (!mounted) return;
                  await Navigator.push<bool>(context, MaterialPageRoute(
                    builder: (_) => ConfirmacaoOtpScreen(email: email),
                  ));
                },
                child: const Text('Confirmar e-mail com código de 6 números'),
              ),
              TextButton(
                onPressed: () => setState(() {
                  _etapa = 0;
                  _erro = '';
                }),
                child: const Text('Usar outro código'),
              ),
            ],
            if (_etapa == 2) ...[
              const Icon(Icons.check_circle, size: 56, color: Colors.green),
              const SizedBox(height: 16),
              SizedBox(
                height: 50,
                child: ElevatedButton(
                  onPressed: () => Navigator.pop(context),
                  child: const Text('Ir para o login'),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
