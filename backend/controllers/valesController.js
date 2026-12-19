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
const { resolverTipoConta, podePegarVale, temAdministradorAtivo } = require('../utils/tipoConta');

const papelDe = (req) => (req.user && req.user.is_super_admin === true ? 'super_admin' : (req.user && req.user.role) || 'usuario');

exports.getAll = async (req, res) => {
  const { motorista_id, frete_id, data_inicio, data_fim } = req.query;
  const isAdmin = req.user.role === 'admin';
  try {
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

    let query = supabase.from('vales').select('*, motoristas(usuarios(nome))');
    if (idsPermitidos !== null) {
      query = query.in('motorista_id', idsPermitidos.length ? idsPermitidos : ['']);
    }
    if (isAdmin && motorista_id) {
      query = query.eq('motorista_id', motorista_id);
    }
    if (frete_id) query = query.eq('frete_id', frete_id);
    // Período do relatório: sem isto, Centro/Histórico somavam vales de
    // qualquer data (divergência de validação 2026-12-17).
    if (data_inicio) query = query.gte('data', data_inicio);
    if (data_fim) query = query.lte('data', data_fim);

    const { data, error } = await query.order('data', { ascending: false });
    if (error) throw error;
    res.status(200).json(await assinarLinhas(supabase, await filtrarLancamentosNoEscopo(supabase, data, escopoLanc.scope)));
  } catch (error) {
    console.error('Erro ao listar vales:', error);
    res.status(500).json({ message: 'Erro ao listar vales.' });
  }
};

exports.create = async (req, res) => {
  const { valor, quem_pagou, descricao, posto, litros, frete_id, motorista_id, client_request_id } = req.body;
  const motorista_id_final = req.user.role === 'admin' ? (motorista_id || req.user.uid) : req.user.uid;

  // E1.6A: descrição obrigatória só para cliente NOVO (X-Client-Platform); legado passa.
  const descCheck = workflow.exigeCampoContexto(req, descricao, 'descrição');
  if (!descCheck.ok) return res.status(400).json({ message: descCheck.message });

  // Idempotência: reenvio da mesma tentativa (mesmo client_request_id) após
  // timeout não cancelado devolve o vale já criado, sem duplicar. Checado ANTES
  // do upload (quando houver) para não gerar arquivo órfão. Campo opcional.
  const clientRequestId = client_request_id || null;
  if (clientRequestId) {
    const { data: existente, error: dupError } = await supabase
      .from('vales')
      .select('*, motoristas(usuarios(nome))')
      .eq('motorista_id', motorista_id_final)
      .eq('client_request_id', clientRequestId)
      .maybeSingle();
    if (!dupError && existente && motoristaNoTenant({ isSuperAdmin: req.user.is_super_admin === true, empresaAtor: req.empresa_id, empresaMotorista: existente.empresa_id })) {
      return res.status(201).json({ ...(await assinarLinhas(supabase, existente)), idempotent: true });
    }
  }

  // Trava antifraude: todo lançamento exige viagem aberta (vincula automaticamente se houver só uma)
  const freteResolvido = await resolverFreteParaLancamento(frete_id, motorista_id_final);
  if (!freteResolvido.ok) return res.status(freteResolvido.http).json({ message: freteResolvido.message });

  const file = req.file;

  // Foto opcional
  let pathComprovante = null; // fase 1 bucket privado: grava path, leitura assina
  if (file) {
    try {
      const fileName = `${motorista_id_final}/vales/${Date.now()}-${path.basename(file.originalname)}`;
      const { error: uploadError } = await supabase.storage.from('comprovantes').upload(fileName, file.buffer, { contentType: file.mimetype });
      if (uploadError) throw uploadError;
      pathComprovante = fileName;
    } catch (err) {
      console.error('Upload failed:', err);
    }
  }

  try {
    const { data: userData } = await supabase.from('usuarios').select('status, empresa_id, empresas!usuarios_empresa_id_fkey(tipo)').eq('id', motorista_id_final).single();
    if (!userData || userData.status === 'bloqueado') return res.status(403).json({ message: 'Motorista bloqueado. Entre em contato com o administrador.' });
    if (!motoristaNoTenant({ isSuperAdmin: req.user.is_super_admin === true, empresaAtor: req.empresa_id, empresaMotorista: userData.empresa_id })) {
      return res.status(403).json({ message: 'Motorista não pertence a esta empresa.' });
    }

    // Vale só para vinculado e autônomo COM administrador. Autônomo puro
    // não pega vale (a opção nem aparece no app; aqui é a trava do backend,
    // vale também para lançamento vindo do painel/super admin).
    if (userData.empresas?.tipo === 'autonomo') {
      const temAdmin = await temAdministradorAtivo(supabase, userData.empresa_id);
      const tipoConta = resolverTipoConta({ empresaTipo: 'autonomo', temAdministrador: temAdmin === true });
      if (!podePegarVale(tipoConta)) {
        return res.status(403).json({
          code: 'vale_autonomo_sem_administrador',
          message: 'Autônomo sem administrador não utiliza vale. O vale é possível para motorista vinculado e para autônomo com administrador.',
        });
      }
    }

    const { data, error } = await supabase
      .from('vales')
      .insert({
        motorista_id: motorista_id_final, empresa_id: userData.empresa_id, frete_id: freteResolvido.freteId, valor: parseFloat(valor),
        quem_pagou, descricao, posto, litros: litros ? parseFloat(litros) : 0,
        foto_url: pathComprovante,
        status: (req.user.role === 'admin' || userData.empresas?.tipo === 'autonomo') ? 'aprovado' : 'pendente',
        created_by: req.user.uid,
        client_request_id: clientRequestId
      })
      .select().single();

    if (error) {
      console.error('[valesController:create] Erro ao inserir vale:', error);
      throw error;
    }
    workflow.registrarCriacao({ entityType: 'vale', row: data, actorId: req.user.uid, actorRole: papelDe(req), source: workflow.detectarOrigem(req) }).catch(() => {});
    notificacaoService.notificarLancamentoCriado({ ...data, unidade_operacional_id: freteResolvido.unidadeOperacionalId || null }, 'vale').catch(() => {});
    // Lancamento criado pelo painel (admin): avisa tambem o motorista, que o
    // fluxo padrao (launch.approve / nasce aprovado) nao alcancava.
    if (req.user.role === 'admin') {
      notificacaoService.notificarLancamentoParaMotorista(data, 'vale').catch(() => {});
    }
    res.status(201).json(await assinarLinhas(supabase, data));
  } catch (error) {
    // Corrida concorrente: outro request com o mesmo client_request_id inseriu
    // primeiro (violação do índice único parcial → Postgres 23505). Devolve o
    // registro existente como reuso idempotente em vez de erro.
    if (clientRequestId && (error?.code === '23505' || String(error?.message || '').includes('23505'))) {
      const { data: existente } = await supabase
        .from('vales')
        .select('*, motoristas(usuarios(nome))')
        .eq('motorista_id', motorista_id_final)
        .eq('client_request_id', clientRequestId)
        .maybeSingle();
      if (existente && motoristaNoTenant({ isSuperAdmin: req.user.is_super_admin === true, empresaAtor: req.empresa_id, empresaMotorista: existente.empresa_id })) return res.status(201).json({ ...(await assinarLinhas(supabase, existente)), idempotent: true });
    }
    res.status(500).json({ message: 'Erro ao registrar vale.' });
  }
};

exports.getById = async (req, res) => {
  const { id } = req.params;
  try {
    const { data, error } = await supabase.from('vales').select('*, motoristas(usuarios(nome))').eq('id', id).single();
    if (error || !data) {
      return res.status(404).json({ message: 'Vale não encontrado.' });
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
    res.status(500).json({ message: 'Erro ao buscar vale.' });
  }
};

exports.update = async (req, res) => {
  const { id } = req.params;

  // Onda 1: SÓ transições audit-safe (aprovado/rejeitado/cancelado) → máquina de estados.
  // Status legados (ex.: 'finalizado' no fechamento; 'pendente' em undo) seguem direto.
  const TRANSICOES_AUDIT = new Set(['aprovado', 'rejeitado', 'cancelado']);
  if (req.body && req.body.status !== undefined && TRANSICOES_AUDIT.has(String(req.body.status))) {
    return executarTransicao(req, res, 'vale', String(req.body.status));
  }

  const { valor, descricao, posto, litros, status, obs_resolucao } = req.body;

  try {
    const { data: checkData, error: checkError } = await supabase.from('vales').select('motorista_id, empresa_id, frete_id, status').eq('id', id).single();
    if (checkError || !checkData) {
      return res.status(404).json({ message: 'Vale não encontrado.' });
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

    const guarda = validarPatchLancamento({ role: req.user.role, isSuperAdmin, statusAtual: checkData.status, body: req.body, camposNumericos: { valor: 'positivo', litros: 'nao-negativo' } });
    if (!guarda.ok) return res.status(guarda.status).json({ message: guarda.message });

    const updateData = { updated_at: new Date().toISOString() };
    if (valor !== undefined) updateData.valor = parseFloat(valor);
    if (descricao !== undefined) updateData.descricao = descricao;
    if (status !== undefined) updateData.status = status; // legado: finalizado/pendente
    if (obs_resolucao !== undefined) {
      updateData.obs_resolucao = obs_resolucao;
      updateData.resolvido_por = req.user.uid;
      updateData.resolvido_em = new Date().toISOString();
    }
    if (posto !== undefined) updateData.posto = posto;
    if (litros !== undefined) updateData.litros = parseFloat(litros);

    const { data, error } = await supabase
      .from('vales')
      .update(updateData)
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;
    try {
      bus.publish(workflow.construirEventoLancamento({
        type: 'launch.updated', empresaId: checkData.empresa_id, entityType: 'vale',
        entityId: id, freteId: checkData.frete_id ?? null, version: data?.version ?? null,
      }));
    } catch (_) { /* best-effort */ }
    res.status(200).json(await assinarLinhas(supabase, data));
  } catch (error) {
    console.error('[valesController.update] falha', {
      id: req.params.id,
      status: req.body && req.body.status,
      tem_obs: req.body && req.body.obs_resolucao !== undefined,
      user_id: req.user && req.user.uid,
      empresa_id: req.empresa_id,
      erro: (error && error.message) || String(error),
    });
    res.status(500).json({ message: 'Erro ao atualizar vale.' });
  }
};
