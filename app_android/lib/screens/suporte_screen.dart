import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../services/suporte_service.dart';
import '../theme/app_tokens.dart';
import 'assistente_ia_screen.dart';

/// Suporte Técnico no app: réplica do fluxo do painel (§43/§44) — lista de
/// "meus chamados", botão Solicitar Suporte, chamado técnico sem gestor e
/// solicitação de permissão com gestor/autorização por e-mail. Sem menu
/// duplicado e sem botão redundante de permissão fora da abertura.
class SuporteScreen extends StatefulWidget {
  const SuporteScreen({super.key, this.carregarChamados});

  /// Injetável para teste; em produção usa a API real.
  final Future<List<Map<String, dynamic>>> Function()? carregarChamados;

  @override
  State<SuporteScreen> createState() => _SuporteScreenState();
}

class _SuporteScreenState extends State<SuporteScreen> {
  late Future<List<Map<String, dynamic>>> _futuro;

  @override
  void initState() {
    super.initState();
    _recarregar();
  }

  void _recarregar() {
    _futuro = (widget.carregarChamados ?? SuporteService.meusChamados)();
  }

  Future<void> _solicitar() async {
    final abriu = await Navigator.of(context).push<bool>(
      MaterialPageRoute(builder: (_) => const _SolicitarSuporteScreen()),
    );
    if (abriu == true && mounted) setState(_recarregar);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Suporte Técnico')),
      body: RefreshIndicator(
        onRefresh: () async => setState(_recarregar),
        child: FutureBuilder<List<Map<String, dynamic>>>(
          future: _futuro,
          builder: (context, snap) {
            if (snap.connectionState == ConnectionState.waiting) {
              return const Center(child: CircularProgressIndicator());
            }
            if (snap.hasError) {
              return _Mensagem(
                icone: Icons.cloud_off_outlined,
                texto: '${snap.error}',
                acao: 'Tentar de novo',
                onAcao: () => setState(_recarregar),
              );
            }
            final chamados = snap.data ?? const [];
            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
              children: [
                // Assistente por voz (estrutura IA 2026-12-15): botão grande
                // também dentro de Ajuda e suporte, sem remover nada do
                // fluxo de chamados. Gate fechado = tela honesta de
                // "em preparação", sem microfone e sem gravação.
                SizedBox(
                  height: 64,
                  child: ElevatedButton.icon(
                    onPressed: () => Navigator.of(context).push(
                      MaterialPageRoute(
                        builder: (_) => const AssistenteIaScreen(),
                      ),
                    ),
                    icon: const Icon(Icons.mic_none_outlined, size: 30),
                    label: const Text(
                      'Falar com o assistente',
                      style: TextStyle(fontSize: 20),
                    ),
                  ),
                ),
                const SizedBox(height: 20),
                const Text(
                  'Meus chamados',
                  style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 4),
                const Text(
                  'Acompanhe respostas e prazos. O suporte nunca pede sua senha.',
                ),
                const SizedBox(height: 16),
                if (chamados.isEmpty)
                  const _Mensagem(
                    icone: Icons.support_agent_outlined,
                    texto: 'Nenhum chamado ainda. Precisa de ajuda? '
                        'Toque em Solicitar Suporte.',
                  )
                else
                  for (final chamado in chamados)
                    _CartaoChamado(
                      chamado: chamado,
                      onTap: () async {
                        await Navigator.of(context).push(
                          MaterialPageRoute(
                            builder: (_) => _DetalheChamadoScreen(
                              id: '${chamado['id']}',
                            ),
                          ),
                        );
                        if (mounted) setState(_recarregar);
                      },
                    ),
              ],
            );
          },
        ),
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _solicitar,
        icon: const Icon(Icons.support_agent),
        label: const Text('Solicitar Suporte'),
      ),
    );
  }
}

class _CartaoChamado extends StatelessWidget {
  const _CartaoChamado({required this.chamado, required this.onTap});
  final Map<String, dynamic> chamado;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final sla = chamado['sla'] is Map ? chamado['sla'] as Map : const {};
    final prazo = sla['pausado'] == true
        ? 'SLA pausado'
        : SuporteRotulos.prazoDias(sla['restante_min']);
    final aguardandoVoce = chamado['status'] == 'aguardando_cliente';
    return Card(
      margin: const EdgeInsets.only(bottom: 12),
      child: ListTile(
        minTileHeight: 64,
        onTap: onTap,
        leading: Icon(
          aguardandoVoce
              ? Icons.mark_chat_unread_outlined
              : Icons.confirmation_number_outlined,
          color: aguardandoVoce ? AppTokens.erro : AppTokens.primario,
        ),
        title: Text(
          '${chamado['codigo'] ?? ''} · ${chamado['assunto'] ?? ''}',
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(fontWeight: FontWeight.w600),
        ),
        subtitle: Text(
          [
            SuporteRotulos.statusDe(chamado['status']),
            if ('${chamado['responsavel_nome'] ?? ''}'.isNotEmpty)
              'com ${chamado['responsavel_nome']}',
            if (prazo.isNotEmpty) prazo,
          ].join(' · '),
        ),
        trailing: const Icon(Icons.chevron_right),
      ),
    );
  }
}

class _Mensagem extends StatelessWidget {
  const _Mensagem({
    required this.icone,
    required this.texto,
    this.acao,
    this.onAcao,
  });
  final IconData icone;
  final String texto;
  final String? acao;
  final VoidCallback? onAcao;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 32, horizontal: 16),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icone, size: 44, color: AppTokens.textoSecundario),
          const SizedBox(height: 12),
          Text(texto, textAlign: TextAlign.center),
          if (acao != null) ...[
            const SizedBox(height: 12),
            OutlinedButton(onPressed: onAcao, child: Text(acao!)),
          ],
        ],
      ),
    );
  }
}

class _SolicitarSuporteScreen extends StatefulWidget {
  const _SolicitarSuporteScreen();

  @override
  State<_SolicitarSuporteScreen> createState() =>
      _SolicitarSuporteScreenState();
}

class _SolicitarSuporteScreenState extends State<_SolicitarSuporteScreen> {
  final _form = GlobalKey<FormState>();
  final _assunto = TextEditingController();
  final _descricao = TextEditingController();
  final _permissao = TextEditingController();
  final _justificativa = TextEditingController();
  String _tipo = 'problema';
  String _categoria = 'outro';
  String _urgencia = 'normal';
  String? _gestorId;
  List<Map<String, dynamic>> _gestores = const [];
  bool _carregandoGestores = false;
  bool _enviando = false;
  final List<({String caminho, String nome})> _anexos = [];

  bool get _permissaoTipo => _tipo == 'acesso';

  @override
  void dispose() {
    _assunto.dispose();
    _descricao.dispose();
    _permissao.dispose();
    _justificativa.dispose();
    super.dispose();
  }

  Future<void> _trocarTipo(String tipo) async {
    setState(() => _tipo = tipo);
    if (tipo != 'acesso' || _gestores.isNotEmpty) return;
    setState(() => _carregandoGestores = true);
    try {
      final gestores = await SuporteService.gestores();
      if (mounted) setState(() => _gestores = gestores);
    } catch (e) {
      if (mounted) _avisar('$e');
    } finally {
      if (mounted) setState(() => _carregandoGestores = false);
    }
  }

  void _avisar(String texto) {
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(texto)));
  }

  Future<void> _anexar() async {
    final resultado = await FilePicker.platform.pickFiles(
      allowMultiple: true,
      type: FileType.custom,
      allowedExtensions: const [
        'png', 'jpg', 'jpeg', 'webp', 'pdf', 'txt', 'doc', 'docx', 'xls',
        'xlsx',
      ],
    );
    if (resultado == null || !mounted) return;
    setState(() {
      for (final arquivo in resultado.files) {
        if (arquivo.path == null || _anexos.length >= 5) continue;
        if (arquivo.size > 10 * 1024 * 1024) {
          _avisar('"${arquivo.name}" passa de 10 MB e não foi anexado.');
          continue;
        }
        _anexos.add((caminho: arquivo.path!, nome: arquivo.name));
      }
    });
  }

  Future<void> _enviar() async {
    if (!(_form.currentState?.validate() ?? false)) return;
    if (_permissaoTipo && _gestorId == null) {
      _avisar('Escolha o gestor que autoriza a permissão.');
      return;
    }
    setState(() => _enviando = true);
    try {
      final chamado = await SuporteService.abrir(
        montarAberturaSuporte(
          tipo: _tipo,
          categoria: _categoria,
          urgencia: _urgencia,
          assunto: _assunto.text,
          descricao: _descricao.text,
          permissaoSolicitada: _permissao.text,
          gestorId: _gestorId,
          justificativa: _justificativa.text,
        ),
        anexos: _anexos,
      );
      if (!mounted) return;
      _avisar(
        _permissaoTipo
            ? 'Chamado ${chamado['codigo'] ?? ''} aberto. O gestor recebeu '
                'e-mail para autorizar; o prazo fica pausado aguardando.'
            : 'Chamado ${chamado['codigo'] ?? ''} aberto. Você acompanha '
                'em Meus chamados e recebe aviso nas respostas.',
      );
      Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) _avisar('$e');
    } finally {
      if (mounted) setState(() => _enviando = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Solicitar Suporte')),
      body: Form(
        key: _form,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const Text(
              'O que você precisa?',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 8),
            SegmentedButton<String>(
              segments: const [
                ButtonSegment(
                  value: 'problema',
                  icon: Icon(Icons.build_outlined),
                  label: Text('Problema'),
                ),
                ButtonSegment(
                  value: 'duvida',
                  icon: Icon(Icons.help_outline),
                  label: Text('Dúvida'),
                ),
                ButtonSegment(
                  value: 'acesso',
                  icon: Icon(Icons.lock_open_outlined),
                  label: Text('Permissão'),
                ),
              ],
              selected: {_tipo},
              onSelectionChanged: (s) => _trocarTipo(s.first),
            ),
            const SizedBox(height: 8),
            Text(
              _permissaoTipo
                  ? 'O gestor escolhido recebe e-mail com os detalhes e '
                      'autoriza ou recusa. Sem a autorização, a permissão '
                      'não é liberada.'
                  : 'Chamado técnico vai direto para o suporte, sem '
                      'precisar de aprovação do gestor.',
            ),
            const SizedBox(height: 16),
            if (!_permissaoTipo)
              DropdownButtonFormField<String>(
                initialValue: _categoria,
                decoration: const InputDecoration(labelText: 'Categoria'),
                items: [
                  for (final e in SuporteRotulos.categorias.entries)
                    if (e.key != 'acesso')
                      DropdownMenuItem(value: e.key, child: Text(e.value)),
                ],
                onChanged: (v) => setState(() => _categoria = v ?? 'outro'),
              ),
            const SizedBox(height: 12),
            DropdownButtonFormField<String>(
              initialValue: _urgencia,
              decoration: const InputDecoration(
                labelText: 'Urgência',
                helperText: 'Alta só quando o trabalho está parado.',
              ),
              items: const [
                DropdownMenuItem(value: 'baixa', child: Text('Baixa')),
                DropdownMenuItem(value: 'normal', child: Text('Normal')),
                DropdownMenuItem(
                  value: 'alta',
                  child: Text('Alta — trabalho parado'),
                ),
              ],
              onChanged: (v) => setState(() => _urgencia = v ?? 'normal'),
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: _assunto,
              textCapitalization: TextCapitalization.sentences,
              decoration: const InputDecoration(
                labelText: 'Assunto',
                hintText: 'Ex.: não consigo finalizar a viagem',
              ),
              validator: (v) =>
                  (v ?? '').trim().isEmpty ? 'Informe o assunto.' : null,
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: _descricao,
              minLines: 4,
              maxLines: 8,
              textCapitalization: TextCapitalization.sentences,
              decoration: const InputDecoration(
                labelText: 'Descreva o que aconteceu',
                alignLabelWithHint: true,
                helperText: 'Nunca envie senha ou código de acesso.',
              ),
              validator: (v) => (v ?? '').trim().length < 10
                  ? 'Descreva com pelo menos 10 caracteres.'
                  : null,
            ),
            if (_permissaoTipo) ...[
              const SizedBox(height: 12),
              TextFormField(
                controller: _permissao,
                decoration: const InputDecoration(
                  labelText: 'Permissão solicitada',
                  hintText: 'Ex.: ver financeiro da empresa',
                ),
                validator: (v) => _permissaoTipo && (v ?? '').trim().isEmpty
                    ? 'Informe a permissão solicitada.'
                    : null,
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _justificativa,
                minLines: 2,
                maxLines: 4,
                decoration: const InputDecoration(
                  labelText: 'Justificativa',
                  alignLabelWithHint: true,
                ),
                validator: (v) =>
                    _permissaoTipo && (v ?? '').trim().length < 5
                        ? 'Justifique a solicitação.'
                        : null,
              ),
              const SizedBox(height: 12),
              if (_carregandoGestores)
                const LinearProgressIndicator()
              else
                DropdownButtonFormField<String>(
                  initialValue: _gestorId,
                  decoration: const InputDecoration(
                    labelText: 'Gestor que autoriza',
                  ),
                  items: [
                    for (final g in _gestores)
                      DropdownMenuItem(
                        value: '${g['id']}',
                        child: Text('${g['nome'] ?? g['email'] ?? ''}'),
                      ),
                  ],
                  onChanged: (v) => setState(() => _gestorId = v),
                ),
            ],
            const SizedBox(height: 16),
            OutlinedButton.icon(
              onPressed: _anexos.length >= 5 ? null : _anexar,
              icon: const Icon(Icons.attach_file),
              label: Text(
                _anexos.isEmpty
                    ? 'Anexar foto ou documento'
                    : 'Anexos (${_anexos.length}/5)',
              ),
            ),
            for (final anexo in _anexos)
              ListTile(
                dense: true,
                leading: const Icon(Icons.description_outlined),
                title: Text(anexo.nome, overflow: TextOverflow.ellipsis),
                trailing: IconButton(
                  tooltip: 'Remover anexo',
                  icon: const Icon(Icons.close),
                  onPressed: () => setState(() => _anexos.remove(anexo)),
                ),
              ),
            const SizedBox(height: 20),
            ElevatedButton.icon(
              onPressed: _enviando ? null : _enviar,
              icon: _enviando
                  ? const SizedBox(
                      width: 20,
                      height: 20,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.send_outlined),
              label: Text(_enviando ? 'Enviando…' : 'Enviar chamado'),
            ),
          ],
        ),
      ),
    );
  }
}

class _DetalheChamadoScreen extends StatefulWidget {
  const _DetalheChamadoScreen({required this.id});
  final String id;

  @override
  State<_DetalheChamadoScreen> createState() => _DetalheChamadoScreenState();
}

class _DetalheChamadoScreenState extends State<_DetalheChamadoScreen> {
  late Future<Map<String, dynamic>> _futuro;
  final _resposta = TextEditingController();
  bool _enviando = false;

  @override
  void initState() {
    super.initState();
    _futuro = SuporteService.detalhe(widget.id);
  }

  @override
  void dispose() {
    _resposta.dispose();
    super.dispose();
  }

  void _recarregar() {
    setState(() => _futuro = SuporteService.detalhe(widget.id));
  }

  Future<void> _responder() async {
    final texto = _resposta.text.trim();
    if (texto.isEmpty) return;
    setState(() => _enviando = true);
    try {
      await SuporteService.responder(widget.id, texto);
      _resposta.clear();
      if (mounted) _recarregar();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('$e')));
      }
    } finally {
      if (mounted) setState(() => _enviando = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Chamado')),
      body: FutureBuilder<Map<String, dynamic>>(
        future: _futuro,
        builder: (context, snap) {
          if (snap.connectionState == ConnectionState.waiting) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snap.hasError) {
            return _Mensagem(
              icone: Icons.cloud_off_outlined,
              texto: '${snap.error}',
              acao: 'Tentar de novo',
              onAcao: _recarregar,
            );
          }
          final chamado = snap.data ?? const {};
          final mensagens = [
            for (final m in (chamado['mensagens'] as List? ?? const []))
              if (m is Map<String, dynamic>) m,
          ];
          final anexos = [
            for (final a in (chamado['anexos'] as List? ?? const []))
              if (a is Map<String, dynamic>) a,
          ];
          final encerrado =
              ['resolvido', 'fechado'].contains(chamado['status']);
          final sla = chamado['sla'] is Map ? chamado['sla'] as Map : const {};
          return Column(
            children: [
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    Text(
                      '${chamado['codigo'] ?? ''} · ${chamado['assunto'] ?? ''}',
                      style: const TextStyle(
                        fontSize: 19,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        Chip(
                          label: Text(
                            SuporteRotulos.statusDe(chamado['status']),
                          ),
                        ),
                        if ('${chamado['responsavel']?['nome'] ?? ''}'
                            .isNotEmpty)
                          Chip(
                            avatar: const Icon(Icons.person_outline, size: 18),
                            label: Text('${chamado['responsavel']['nome']}'),
                          ),
                        if (sla['pausado'] == true)
                          const Chip(label: Text('SLA pausado'))
                        else if (SuporteRotulos.prazoDias(sla['restante_min'])
                            .isNotEmpty)
                          Chip(
                            label: Text(
                              SuporteRotulos.prazoDias(sla['restante_min']),
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Card(
                      child: Padding(
                        padding: const EdgeInsets.all(14),
                        child: Text('${chamado['descricao'] ?? ''}'),
                      ),
                    ),
                    if (anexos.isNotEmpty) ...[
                      const SizedBox(height: 12),
                      const Text(
                        'Anexos',
                        style: TextStyle(fontWeight: FontWeight.bold),
                      ),
                      for (final anexo in anexos)
                        ListTile(
                          dense: true,
                          leading: const Icon(Icons.attach_file),
                          title: Text(
                            '${anexo['nome'] ?? ''}',
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                    ],
                    const SizedBox(height: 16),
                    const Text(
                      'Conversa',
                      style:
                          TextStyle(fontSize: 17, fontWeight: FontWeight.bold),
                    ),
                    const SizedBox(height: 8),
                    if (mensagens.isEmpty)
                      const Text(
                        'Ainda sem respostas. Você recebe aviso quando o '
                        'suporte responder.',
                      )
                    else
                      for (final mensagem in mensagens)
                        Card(
                          margin: const EdgeInsets.only(bottom: 10),
                          child: Padding(
                            padding: const EdgeInsets.all(14),
                            child: Text('${mensagem['corpo'] ?? ''}'),
                          ),
                        ),
                    if (encerrado) ...[
                      const SizedBox(height: 8),
                      OutlinedButton.icon(
                        onPressed: () async {
                          try {
                            await SuporteService.reabrir(widget.id);
                            if (mounted) _recarregar();
                          } catch (e) {
                            if (mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(content: Text('$e')),
                              );
                            }
                          }
                        },
                        icon: const Icon(Icons.replay_outlined),
                        label: const Text('Reabrir chamado'),
                      ),
                    ],
                  ],
                ),
              ),
              if (!encerrado)
                SafeArea(
                  top: false,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Expanded(
                          child: TextField(
                            controller: _resposta,
                            minLines: 1,
                            maxLines: 4,
                            textCapitalization: TextCapitalization.sentences,
                            decoration: const InputDecoration(
                              hintText: 'Responder ao suporte…',
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        IconButton.filled(
                          tooltip: 'Enviar resposta',
                          onPressed: _enviando ? null : _responder,
                          icon: const Icon(Icons.send),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}
