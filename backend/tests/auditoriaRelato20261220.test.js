const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
// Via harness fake: require direto do service puxa notificacaoService ->
// config/supabase, que encerra o processo sem SUPABASE_URL no CI.
const {service:svc}=require('./freightCallFakeSupabase');
test('anti-fraude: exclusão manual de motorista é recusada',()=>{
 assert.throws(()=>svc.aplicarFiltrosEscolha([{motorista_id:'m1',capacidade_kg:50000}],{motoristasExcluidosIds:['m1']}),/Exclusão manual/);
});
test('regressões do relato não voltam no código',()=>{
 const raiz=path.join(__dirname,'..','..');
 const ler=(p)=>fs.readFileSync(path.join(raiz,p),'utf8');
 assert.doesNotMatch(ler('painel_web/src/components/ChamadaMotoristas.tsx'),/motoristas_excluidos_ids|Usar .* nesta chamada|Não elegível/);
 assert.match(ler('painel_web/src/pages/GerenciamentoViagens.tsx'),/NovoFretePassos/);
 assert.match(ler('painel_web/src/components/CampoLocalAutocomplete.tsx'),/digitadoRef/);
 assert.doesNotMatch(ler('backend/services/motoristaCadastroEmailService.js'),/enviado em outro e-mail/);
 assert.match(ler('app_android/lib/screens/motorista_codigo_screen.dart'),/TextCapitalization\.none/);
 assert.match(ler('app_android/lib/screens/motorista_codigo_screen.dart'),/Icons\.visibility/);
 assert.doesNotMatch(ler('app_android/lib/screens/configuracoes_screen.dart'),/title: const Text\('Perfil'\)/);
});
