'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('envelope: builder PostgREST é thenable sem .catch — nunca encadear', () => {
  const src = read('controllers/fretesController.js');
  assert.doesNotMatch(src, /maybeSingle\(\)\s*\n\s*\.catch\(/);
});

test('tickets: /meus existe antes de /:id e id inválido vira 404, não 500', () => {
  const src = read('routes/tickets.js');
  const meus = src.indexOf("router.get('/meus'");
  const porId = src.indexOf("router.get('/:id'");
  assert.ok(meus > -1 && porId > -1 && meus < porId);
  assert.match(src, /req\.meusChamados = true/);
  assert.match(src, /\[0-9a-f\]\{8\}-\[0-9a-f\]\{4\}/);
});

const Module = require('node:module');

// Regressão 2026-12-17 03:50: após remover o .catch do builder, o
// relatório continuou 500 porque pedia colunas inexistentes no schema
// real (despesas/abastecimentos/vales usam `data`, não `created_at`;
// frete_epod usa comprovado_em/recebido_por). O mock abaixo reproduz o
// PostgREST de verdade nos dois pontos que os mocks antigos mascaravam:
// builder thenable SEM .catch e erro {data,error} para coluna ausente.
test('relatorio-fechamento: selects batem com schema real e builder sem .catch', async () => {
  const schema = {
    fretes: new Set(['id','empresa_id','motorista_id','unidade_operacional_id','status','data','origem','destino','km_inicial','km_final','modalidade_calculo','toneladas','valor_tonelada_km','valor_km','valor_tonelada','valor_frete','quem_recebeu','foto_odometro_inicial_path','foto_odometro_final_path']),
    motoristas: new Set(['id','placa_veiculo','percentual_comissao','paga_comissao']),
    despesas: new Set(['id','descricao','tipo','valor','status','quem_pagou','data']),
    abastecimentos: new Set(['id','posto','litros','arla_litros','arla_valor','valor_total','status','quem_pagou','data']),
    vales: new Set(['id','descricao','valor','status','quem_pagou','data']),
    frete_documentos: new Set(['id','tipo','status','created_at']),
    frete_epod: new Set(['id','status','comprovado_em','recebido_por','created_at']),
    frete_envelopes_digitais: new Set(['id','envelope_type','schema_version','status','sealed_at','envelope_hash','reason']),
  };
  const linhas = {
    despesas: [{ id:'d1', descricao:'Pedágio', tipo:'pedagio', valor:100, status:'aprovado', quem_pagou:'proprietario', data:'2026-12-17' }],
    abastecimentos: [{ id:'a1', posto:'Posto', litros:100, arla_litros:0, arla_valor:0, valor_total:600, status:'aprovado', quem_pagou:'proprietario', data:'2026-12-17' }],
    vales: [{ id:'v1', descricao:'Vale', valor:50, status:'aprovado', quem_pagou:'proprietario', data:'2026-12-17' }],
    frete_documentos: [{ id:'doc1', tipo:'cte', status:'ativo', created_at:'2026-12-17' }],
    motoristas: [{ id:'m1', paga_comissao:true }],
  };
  const frete = { id:'f1', empresa_id:'e1', motorista_id:'m1', unidade_operacional_id:null, status:'finalizado', data:'2026-12-17', origem:'A', destino:'B', km_inicial:0, km_final:100, modalidade_calculo:'fixo', valor_frete:1000, quem_recebeu:'proprietario' };
  const validarSelect = (tabela, select) => {
    // colunas de topo (fora de parênteses)
    let nivel = 0; let atual = ''; const topo = [];
    for (const ch of select) {
      if (ch === '(') nivel++;
      if (ch === ')') nivel--;
      if (ch === ',' && nivel === 0) { topo.push(atual); atual = ''; } else atual += ch;
    }
    topo.push(atual);
    for (const tokenBruto of topo) {
      const token = tokenBruto.trim();
      if (!token || token === '*') continue;
      const embed = token.match(/^(\w+)(?:!left)?\((.*)\)$/s);
      if (embed) {
        assert.equal(embed[1], 'motoristas');
        for (const inner of embed[2].split(',').map((x) => x.trim())) {
          if (inner.startsWith('usuarios(') || inner.startsWith('empresas')) continue;
          assert.ok(schema.motoristas.has(inner), `coluna motoristas.${inner} inexistente`);
        }
        continue;
      }
      assert.ok(schema[tabela]?.has(token), `coluna ${tabela}.${token} inexistente no schema real`);
    }
  };
  const builder = (tabela) => {
    let select = '*';
    const resultado = () => {
      try { validarSelect(tabela, select); } catch (e) {
        return { data:null, error:{ code:'42703', message:e.message } };
      }
      if (tabela === 'fretes') return { data:{ ...frete, motoristas:{ placa_veiculo:'ABC1D23', percentual_comissao:10, usuarios:{ nome:'Motorista Teste' }, empresas:{ tipo:'transportadora' } } }, error:null };
      if (tabela === 'frete_epod') return { data:{ id:'ep1', status:'registrado', comprovado_em:'2026-12-17T01:00:00Z', recebido_por:'Recebedor Teste', created_at:'2026-12-17' }, error:null };
      if (tabela === 'frete_envelopes_digitais') return { data:null, error:null };
      return { data:linhas[tabela] || [], error:null };
    };
    const b = {
      select(s) { select = s; return b; },
      eq() { return b; },
      in() { return b; },
      single() { return b; },
      maybeSingle() { return b; },
      then(resolve, reject) { return Promise.resolve(resultado()).then(resolve, reject); },
      // sem .catch/.finally: igual ao builder real do PostgREST
    };
    assert.equal(typeof b.catch, 'undefined');
    return b;
  };
  const supabaseMock = { from: builder };
  const controllerPath = require.resolve('../controllers/fretesController');
  const originalLoad = Module._load;
  delete require.cache[controllerPath];
  let controller;
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      if (request === '../services/notificacaoService') return {};
      if (request === '../middlewares/requirePermission') return { requirePermission: () => (req,res,next)=>next(), ensureEffective: async () => ({ permissions:{} }) };
      return originalLoad.call(this, request, parent, isMain);
    };
    controller = require(controllerPath);
  } finally { Module._load = originalLoad; }

  let statusRes = 0; let bodyRes = null;
  const req = { params:{ id:'f1' }, empresa_id:'e1', user:{ uid:'u1', role:'admin', tipo:'admin', is_super_admin:true } };
  const res = { status(s) { statusRes = s; return { json(b) { bodyRes = b; } }; } };
  await controller.getRelatorioFechamento(req, res);
  assert.equal(statusRes, 200, JSON.stringify(bodyRes));
  assert.equal(bodyRes.epod.entregue_em, '2026-12-17T01:00:00Z');
  assert.equal(bodyRes.epod.recebedor_nome, 'Recebedor Teste');
  assert.equal(bodyRes.lancamentos.despesas.length, 1);
});
