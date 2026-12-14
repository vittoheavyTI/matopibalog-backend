const test = require('node:test');
const assert = require('node:assert/strict');
const {
  categoriaNotificacao, resolverEscopoFiltro, filtrarNotificacoes,
  agruparNotificacoes, contarGruposNaoLidos,
} = require('../services/notificacaoEscopo');

test('categoria: operacional de cliente x plataforma/escalonado/SLA', () => {
  assert.equal(categoriaNotificacao({ tipo: 'frete_criado', empresa_id: 'e1' }), 'operacional');
  assert.equal(categoriaNotificacao({ tipo: 'lancamento_criado', empresa_id: 'e1' }), 'operacional');
  assert.equal(categoriaNotificacao({ tipo: 'inadimplencia', empresa_id: 'e1' }), 'operacional');
  assert.equal(categoriaNotificacao({ tipo: 'sistema', metadata: { modulo: 'observabilidade' } }), 'plataforma');
  assert.equal(categoriaNotificacao({ tipo: 'frete_criado', empresa_id: 'e1', metadata: { escalado: true } }), 'plataforma');
  assert.equal(categoriaNotificacao({ tipo: 'pendencia_sla', empresa_id: 'e1', metadata: { sla_estourado: true } }), 'plataforma');
  assert.equal(categoriaNotificacao({ tipo: 'nova_empresa', empresa_id: 'e1' }), 'plataforma');
  assert.equal(categoriaNotificacao({ tipo: 'frete_criado', empresa_id: 'e1', metadata: { escopo: 'plataforma' } }), 'plataforma');
});

test('escopo padrão: super vê plataforma, impersonado/cliente vê empresa, inválido é null', () => {
  assert.equal(resolverEscopoFiltro({ isSuperAdmin: true }), 'plataforma');
  assert.equal(resolverEscopoFiltro({ isSuperAdmin: true, impersonando: true }), 'empresa');
  assert.equal(resolverEscopoFiltro({ isSuperAdmin: false }), 'empresa');
  assert.equal(resolverEscopoFiltro({ isSuperAdmin: true, escopoInformado: 'todos' }), 'todos');
  assert.equal(resolverEscopoFiltro({ escopoInformado: 'global' }), null);
});

test('filtros: escopo, tipo e busca sem acento', () => {
  const lista = [
    { id: '1', tipo: 'frete_criado', titulo: 'Novo frete', mensagem: 'São Paulo', empresa_id: 'e1' },
    { id: '2', tipo: 'sistema', titulo: 'Incidente alta', mensagem: 'erro', metadata: { modulo: 'observabilidade' } },
  ];
  assert.deepEqual(filtrarNotificacoes(lista, { escopo: 'plataforma' }).map((n) => n.id), ['2']);
  assert.deepEqual(filtrarNotificacoes(lista, { escopo: 'operacional' }).map((n) => n.id), ['1']);
  assert.deepEqual(filtrarNotificacoes(lista, { escopo: 'todos', q: 'sao paulo' }).map((n) => n.id), ['1']);
  assert.deepEqual(filtrarNotificacoes(lista, { escopo: 'todos', tipo: 'sistema' }).map((n) => n.id), ['2']);
});

test('agrupamento: mesmo evento p/ vários admins vira 1; distintos não fundem', () => {
  const base = {
    empresa_id: 'e1', tipo: 'frete_criado', titulo: 'Novo frete criado',
    mensagem: 'Frete de A para B foi criado.', referencia_tipo: 'frete', referencia_id: 'f1',
  };
  const lista = [
    { ...base, id: 'a', usuario_id: 'admin-1', lida: true, created_at: '2026-12-14T10:00:00Z' },
    { ...base, id: 'b', usuario_id: 'admin-2', lida: false, created_at: '2026-12-14T10:00:01Z' },
    { ...base, id: 'c', referencia_id: 'f2', lida: false, created_at: '2026-12-14T11:00:00Z' },
  ];
  const grupos = agruparNotificacoes(lista);
  assert.equal(grupos.length, 2);
  const g1 = grupos.find((g) => g.referencia_id === 'f1');
  assert.equal(g1.agrupadas, 2);
  assert.equal(g1.nao_lidas_agrupadas, 1);
  assert.equal(g1.lida, false);
  assert.equal(g1.categoria, 'operacional');
  assert.equal(contarGruposNaoLidos(lista), 2);
});
