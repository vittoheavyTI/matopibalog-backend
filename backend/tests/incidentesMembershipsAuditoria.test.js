'use strict';
const test=require('node:test'); const assert=require('node:assert/strict');
const fs=require('node:fs'); const path=require('node:path');
const raiz=path.join(__dirname,'..','..'); const ler=r=>fs.readFileSync(path.join(raiz,r),'utf8');
test('membership: papel validado e erros conhecidos não viram 500',()=>{
 const c=ler('backend/controllers/operacionalController.js');
 assert.match(c,/PAPEIS_MEMBERSHIP = \['operador', 'gestor', 'admin'\]/);
 assert.match(c,/papel_invalido/); assert.match(c,/code === '23505'.*409/s);
 assert.match(c,/code === '23503'.*422/s); assert.match(c,/code === '23514'.*400/s);
 const ui=ler('painel_web/src/pages/Operacional.tsx');
 assert.match(ui,/aria-label="Papel do acesso"/); assert.doesNotMatch(ui,/placeholder="Papel"/);
 assert.match(ui,/api\.get\('\/admin\/usuarios', params\)/);
});
test('auditoria integrações: leitura tolerante e degradação sem 5xx',()=>{
 const r=ler('backend/routes/integracoes.js');
 assert.match(r,/empresa_integracoes_api_auditoria'\)\s*\n\s*\.select\('\*'\)/);
 assert.match(r,/indisponivel: true/); assert.match(r,/migration 128/);
});
test('ativar escopo: admins sem membership viram 409 explicado, sem 500',()=>{
 const c=ler('backend/controllers/operacionalController.js');
 assert.match(c,/admins_without_operational_membership:\(\\d\+\)/);
 assert.match(c,/codigo: 'admins_sem_escopo'/);
 assert.match(c,/passo 5 \(Pessoas e escopos\)/);
});
