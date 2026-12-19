const supabase = require('../config/supabase');
const path = require('path');
const notificacaoService = require('../services/notificacaoService');
const { resolverFreteParaLancamento } = require('../services/freteService');
const workflow = require('../services/lancamentoWorkflow');
const bus = require('../services/realtimeBus');
const { executarTransicao } = require('./lancamentoAcoesController');
const { motoristaNoTenant, validarPatchLancamento } = require('../services/lancamentoGuard');
const { resolverEscopoLancamentos, filtrarLancamentosNoEscopo, negarLancamentoForaDoEscopo } = require('../services/lancamentoEscopo');
const { assinarLinhas } = require('../services/comprovanteAssinado');

// Papel do ator para a auditoria de lançamentos (super-admin explícito).
const papelDe = (req) => (req.user && req.user.is_super_admin === true ? 'super_admin' : (req.user && req.user.role) || 'usuario');

exports.getAll = async (req, res) => {
  const { tipo, data_inicio, data_fim, frete_id, motorista_id } = req.query;
  const isAdmin = req.user.role === 'admin';

  try {
    // Isolamento multi-tenant — mesmo padrão de abastecimentos/vales
    const isSuperAdmin = req.user.is_super_admin === true;
    const empresaAlvo = isSuperAdmin
      ? (req.query.empresa_id || null)
      : req.empresa_id;

    // Escopo de unidade (Frente B) e ids dos motoristas da empresa são
    // independentes: em paralelo, sem mudar semântica nem precedência de erro
    // (403 de escopo continua antes de erro da consulta de ids).
    const idsPromise = (!isAdmin)
      ? Promise.resolve({ data: [{ id: req.user.uid }], error: null })
      : (empresaAlvo
        ? supabase.from('usuarios').select('id').eq('empresa_id', empresaAlvo).eq('tipo', 'motorista')
        : Promise.resolve(null));
    const [escopoLanc, idsResult] = await Promise.all([
      resolverEscopoLancamentos(req, { empresaId: empresaAlvo, supabase }),
      idsPromise,
    ]);
    if (escopoLanc.erro) return res.status(escopoLanc.erro.status).json({ message: escopoLanc.erro.message });
    let idsPermitidos = null;
    if (idsResult) {
      if (idsResult.error) throw idsResult.error;
      idsPermitidos = idsResult.data.map(u => u.id);
    }

    let query = supabase.from('despesas').select('*, motoristas(usuarios(nome))');
    if (idsPermitidos !== null) {
      query = query.in('motorista_id', idsPermitidos.length ? idsPermitidos : ['']);
    }
    if (isAdmin && motorista_id) {
      query = query.eq('motorista_id', motorista_id);
    }

    if (tipo) query = query.eq('tipo', tipo);
    if (frete_id) query = query.eq('frete_id', frete_id);
    if (data_inicio) query = query.gte('data', data_inicio);
    if (data_fim) query = query.lte('data', data_fim);

    const { data, error } = await query.order('data', { ascending: false });
    if (error) throw error;
    res.status(200).json(await assinarLinhas(supabase, await filtrarLancamentosNoEscopo(supabase, data, escopoLanc.scope)));
  } catch (error) {
    res.status(500).json({ message: 'Erro ao listar despesas.' });
  }
};

exports.create = async (req, res) => {
  const { tipo, descricao, valor, quem_pagou, frete_id, client_request_id } = req.body;

  // Admin pode lançar para qualquer motorista; motorista usa seu próprio uid
  const motorista_id = req.user.role === 'admin'
    ? (req.body.motorista_id || req.user.uid)
    : req.user.uid;

  // Idempotência: se o app reenviar a MESMA tentativa (mesmo client_request_id)
  // após um timeout que não cancelou o request original, devolvemos o
  // lançamento já criado em vez de duplicar. A checagem é feita ANTES do upload
  // do comprovante para não gerar arquivo órfão no Storage. Campo opcional:
  // sem ele, o fluxo segue idêntico ao anterior (painel/APK antigo).
  const clientRequestId = client_request_id || null;
  if (clientRequestId) {
    const { data: existente, error: dupError } = await supabase
      .from('despesas')
      .select('*, motoristas(usuarios(nome))')
      .eq('motorista_id', motorista_id)
      .eq('client_request_id', clientRequestId)
      .maybeSingle();
    if (!dupError && existente && motoristaNoTenant({ isSuperAdmin: req.user.is_super_admin === true, empresaAtor: req.empresa_id, empresaMotorista: existente.empresa_id })) {
      return res.status(201).json({ ...(await assinarLinhas(supabase, existente)), idempotent: true });
    }
  }

  // Trava antifraude: todo lançamento exige viagem aberta (vincula automaticamente se houver só uma)
  const freteResolvido = await resolverFreteParaLancamento(frete_id, motorista_id);
  if (!freteResolvido.ok) return res.status(freteResolvido.http).json({ message: freteResolvido.message });

  const file = req.file;

  // Upload do comprovante (opcional)
  let pathComprovante = null; // fase 1 bucket privado: grava path, leitura assina
  if (file) {
    try {
      const fileName = `${motorista_id}/despesas/${Date.now()}-${path.basename(file.originalname)}`;
      const { error: uploadError } = await supabase.storage
        .from('comprovantes')
        .upload(fileName, file.buffer, { contentType: file.mimetype, upsert: true });
      if (uploadError) {
        // Upload falhou: NÃO fabricar URL morta. Loga contexto e segue com foto_url = null.
        console.error('[despesasController] Falha no upload do comprovante', {
          controller: 'despesas',
          motorista_id,
          fileName,
          mimetype: file.mimetype,
          size: file.size,
          erro: uploadError.message || String(uploadError),
        });
      } else {
        pathComprovante = fileName;
      }
    } catch (uploadError) {
      // Exceção inesperada — não interrompe o lançamento; foto_url permanece null.
      console.error('[despesasController] Exceção no upload do comprovante', {
        controller: 'despesas',
        motorista_id,
        erro: uploadError.message || String(uploadError),
      });
    }
  }

  try {
    // Validar status do motorista e obter tipo da empresa
    const { data: userData, error: userError } = await supabase
      .from('usuarios')
      .select('status, empresa_id, empresas!usuarios_empresa_id_fkey(tipo)')
      .eq('id', motorista_id)
      .single();

    if (userError || !userData) {
      return res.status(404).json({ message: 'Motorista não encontrado.' });
    }

    if (!userData || userData.status === 'bloqueado') {
      return res.status(403).json({ message: 'Motorista bloqueado. Entre em contato com o administrador.' });
    }
    if (!motoristaNoTenant({ isSuperAdmin: req.user.is_super_admin === true, empresaAtor: req.empresa_id, empresaMotorista: userData.empresa_id })) {
      return res.status(403).json({ message: 'Motorista não pertence a esta empresa.' });
    }

    // Autônomo é dono dos próprios dados — lançamentos nascem aprovados
    const isAutonomo = userData.empresas?.tipo === 'autonomo';
    const statusLancamento = (req.user.role === 'admin' || isAutonomo) ? 'aprovado' : 'pendente';

    // Gravar no banco
    const { data, error } = await supabase
      .from('despesas')
      .insert({
        motorista_id,
        empresa_id: userData.empresa_id,
        frete_id: freteResolvido.freteId,
        tipo: tipo || 'geral',
        descricao,
        valor: parseFloat(valor),
        quem_pagou,
        foto_url: pathComprovante,
        status: statusLancamento,
        created_by: req.user.uid,
        client_request_id: clientRequestId,
        sincronizado: true
      })
      .select()
      .single();

    if (error) throw error;
    // Auditoria append-only da criação + evento realtime (best-effort).
    workflow.registrarCriacao({ entityType: 'despesa', row: data, actorId: req.user.uid, actorRole: papelDe(req), source: workflow.detectarOrigem(req) }).catch(() => {});
    notificacaoService.notificarLancamentoCriado({ ...data, unidade_operacional_id: freteResolvido.unidadeOperacionalId || null }, 'despesa').catch(() => {});
    // Lancamento criado pelo painel (admin): avisa tambem o motorista, que o
    // fluxo padrao (launch.approve / nasce aprovado) nao alcancava.
    if (req.user.role === 'admin') {
      notificacaoService.notificarLancamentoParaMotorista(data, 'despesa').catch(() => {});
    }
    res.status(201).json(await assinarLinhas(supabase, data));
  } catch (error) {
    // Corrida concorrente: outro request com o mesmo client_request_id inseriu
    // primeiro (violação do índice único parcial → Postgres 23505). Devolve o
    // registro existente como reuso idempotente em vez de erro.
    if (clientRequestId && (error?.code === '23505' || String(error?.message || '').includes('23505'))) {
      const { data: existente } = await supabase
        .from('despesas')
        .select('*, motoristas(usuarios(nome))')
        .eq('motorista_id', motorista_id)
        .eq('client_request_id', clientRequestId)
        .maybeSingle();
      if (existente && motoristaNoTenant({ isSuperAdmin: req.user.is_super_admin === true, empresaAtor: req.empresa_id, empresaMotorista: existente.empresa_id })) return res.status(201).json({ ...(await assinarLinhas(supabase, existente)), idempotent: true });
    }
    console.error('Erro ao registrar despesa:', error);
    res.status(500).json({ message: 'Erro ao registrar despesa.' });
  }
};

exports.getById = async (req, res) => {
  const { id } = req.params;
  try {
    const { data, error } = await supabase
      .from('despesas')
      .select('*, motoristas(usuarios(nome))')
      .eq('id', id)
      .single();

    if (error || !data) {
      return res.status(404).json({ message: 'Despesa não encontrada.' });
    }

    // Isolamento por tenant: super-admin acessa tudo; admin só a própria
    // empresa; motorista só os próprios lançamentos.
    const isSuperAdmin = req.user.is_super_admin === true;
    if (!isSuperAdmin) {
      if (req.user.role === 'admin') {
        if (data.empresa_id !== req.empresa_id) {
          return res.status(403).json({ message: 'Acesso negado.' });
        }
      } else if (data.motorista_id !== req.user.uid) {
        return res.status(403).json({ message: 'Acesso negado.' });
      }
    }

    const negadoEscopo = await negarLancamentoForaDoEscopo(supabase, req, data);
    if (negadoEscopo) return res.status(negadoEscopo.status).json({ message: negadoEscopo.message });
    res.status(200).json(await assinarLinhas(supabase, data));
  } catch (error) {
    res.status(500).json({ message: 'Erro ao buscar despesa.' });
  }
};

exports.update = async (req, res) => {
  const { id } = req.params;

  // Onda 1: SÓ as transições audit-safe (aprovado/rejeitado/cancelado) vão para a
  // máquina de estados (RPC + auditoria + evento + CAS). Outros status legados
  // (ex.: 'finalizado' no fechamento do frete; 'pendente' em undo administrativo)
  // seguem o caminho direto abaixo, preservando o comportamento atual.
  const TRANSICOES_AUDIT = new Set(['aprovado', 'rejeitado', 'cancelado']);
  if (req.body && req.body.status !== undefined && TRANSICOES_AUDIT.has(String(req.body.status))) {
    return executarTransicao(req, res, 'despesa', String(req.body.status));
  }

  const { descricao, valor, tipo, status, obs_resolucao } = req.body;

  try {
    const { data: checkData, error: checkError } = await supabase
      .from('despesas')
      .select('motorista_id, empresa_id, frete_id, status')
      .eq('id', id)
      .single();

    if (checkError || !checkData) {
      return res.status(404).json({ message: 'Despesa não encontrada.' });
    }

    // Isolamento por tenant: super-admin acessa tudo; admin só a própria
    // empresa; motorista só os próprios lançamentos.
    const isSuperAdmin = req.user.is_super_admin === true;
    if (!isSuperAdmin) {
      if (req.user.role === 'admin') {
        if (checkData.empresa_id !== req.empresa_id) {
          return res.status(403).json({ message: 'Acesso negado.' });
        }
      } else if (checkData.motorista_id !== req.user.uid) {
        return res.status(403).json({ message: 'Acesso negado.' });
      }
    }

    const negadoEscopoUpdate = await negarLancamentoForaDoEscopo(supabase, req, checkData);
    if (negadoEscopoUpdate) return res.status(negadoEscopoUpdate.status).json({ message: negadoEscopoUpdate.message });

    const guarda = validarPatchLancamento({ role: req.user.role, isSuperAdmin, statusAtual: checkData.status, body: req.body, camposNumericos: { valor: 'positivo' } });
    if (!guarda.ok) return res.status(guarda.status).json({ message: guarda.message });

    // Apenas campos explicitamente permitidos (status NÃO entra aqui — ver acima)
    const updateData = { updated_at: new Date().toISOString() };
    if (descricao !== undefined) updateData.descricao = descricao;
    if (valor !== undefined) updateData.valor = parseFloat(valor);
    if (tipo !== undefined) updateData.tipo = tipo;
    if (status !== undefined) updateData.status = status; // legado: finalizado/pendente
    if (obs_resolucao !== undefined) {
      updateData.obs_resolucao = obs_resolucao;
      updateData.resolvido_por = req.user.uid;
      updateData.resolvido_em = new Date().toISOString();
    }

    const { data, error } = await supabase
      .from('despesas')
      .update(updateData)
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;
    // Evento realtime de edição de campo (o cliente refaz o fetch canônico).
    try {
      bus.publish(workflow.construirEventoLancamento({
        type: 'launch.updated', empresaId: checkData.empresa_id, entityType: 'despesa',
        entityId: id, freteId: checkData.frete_id ?? null, version: data?.version ?? null,
      }));
    } catch (_) { /* best-effort */ }
    res.status(200).json(await assinarLinhas(supabase, data));
  } catch (error) {
    console.error('[despesasController.update] falha', {
      id: req.params.id,
      status: req.body && req.body.status,
      tem_obs: req.body && req.body.obs_resolucao !== undefined,
      user_id: req.user && req.user.uid,
      empresa_id: req.empresa_id,
      erro: (error && error.message) || String(error),
    });
    res.status(500).json({ message: 'Erro ao atualizar despesa.' });
  }
};
