'use strict';
const test=require('node:test'); const assert=require('node:assert/strict');
const fs=require('node:fs'); const path=require('node:path');
const {detectarMime,parseFotoUrl,listarPaginado,executarMigracao}=require('../services/avatarMigracaoLegado');
const {bucketInexistente}=require('../services/avatarStorage');
const HOST='proj.supabase.co';
const jpg=(s='a')=>Buffer.concat([Buffer.from([255,216,255,224]),Buffer.from(s)]);
const png=(s='a')=>Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.from(s)]);
const webp=(s='a')=>Buffer.concat([Buffer.from('RIFFxxxxWEBP'),Buffer.from(s)]);
const urlLegada=(p)=>`https://${HOST}/storage/v1/object/public/comprovantes/avatars/${p}`;
function mock({origem={},destino={},usuarios=[],falhas={}}={}){
 const buckets={comprovantes:new Map(Object.entries(origem)),avatars:new Map(Object.entries(destino))};
 const chamadas={upload:0,update:0,download:0};
 const storage={
  async list(bucket,prefixo,{limit,offset}){
   if(falhas.list&&falhas.list(bucket,prefixo))return{data:null,error:new Error('list fail')};
   const filhos=new Map();
   for(const [p,bytes] of buckets[bucket]){
     let resto=p; if(prefixo){ if(!p.startsWith(prefixo+'/'))continue; resto=p.slice(prefixo.length+1); }
     const [nome,...restoPartes]=resto.split('/');
     if(restoPartes.length===0)filhos.set(nome,{name:nome,id:p,metadata:{size:bytes.length,mimetype:detectarMime(bytes)||'application/octet-stream'}});
     else if(!filhos.has(nome))filhos.set(nome,{name:nome,id:null,metadata:null});
   }
   const todos=[...filhos.values()].sort((a,b)=>a.name.localeCompare(b.name));
   return{data:todos.slice(offset,offset+limit),error:null};
  },
  async download(bucket,p){chamadas.download++;
   if(falhas.download&&falhas.download(bucket,p))return{data:null,error:new Error('download fail')};
   const b=buckets[bucket].get(p); return b?{data:b,error:null}:{data:null,error:new Error('not found')};},
  async upload(bucket,p,bytes,opts){chamadas.upload++;
   if(falhas.upload&&falhas.upload(bucket,p))return{data:null,error:new Error('upload fail')};
   assert.equal(opts.upsert,false);
   if(buckets[bucket].has(p))return{data:null,error:new Error('already exists')};
   buckets[bucket].set(p,Buffer.from(bytes)); return{data:{path:p},error:null};},
  getPublicUrl:(bucket,p)=>`https://${HOST}/storage/v1/object/public/${bucket}/${p}`,
 };
 const db={usuarios:usuarios.map(u=>({...u})),
  async listarUsuarios(){return this.usuarios.map(u=>({...u}));},
  async atualizarFotoUrl({id,fotoUrlAntiga,fotoUrlNova}){chamadas.update++;
   if(falhas.update)return{data:null,error:new Error('update fail')};
   const u=this.usuarios.find(x=>x.id===id&&x.foto_url===fotoUrlAntiga);
   if(!u)return{data:[],error:null}; u.foto_url=fotoUrlNova; return{data:[{id}],error:null};}};
 return{storage,db,buckets,chamadas};
}
const base=()=>mock({origem:{'avatars/u1/profile_1.jpg':jpg()},usuarios:[{id:'u1',foto_url:urlLegada('u1/profile_1.jpg')}]});
// Estes testes usam bytes sintéticos não decodificáveis e exercitam a
// lógica da migração com transformação identidade injetada; a sanitização
// real (Sharp) é provada em avatarImagem.test.js com o padrão de produção.
const identidade=async(bytes)=>({buffer:Buffer.from(bytes),tinhaMetadados:false,orientacaoOriginal:1});
const run=(m,apply=false,extra={})=>executarMigracao({storage:m.storage,db:m.db,apply,hostEsperado:HOST,transformar:identidade,...extra});

test('1 paginação acima de 1000',async()=>{const itens=Array.from({length:2501},(_,i)=>({name:String(i),id:String(i)}));
 const out=await listarPaginado(async({limit,offset})=>({data:itens.slice(offset,offset+limit),error:null}),1000);assert.equal(out.length,2501);});
test('2 páginas vazias e falha de paginação',async()=>{
 assert.deepEqual(await listarPaginado(async()=>({data:[],error:null}),10),[]);
 await assert.rejects(()=>listarPaginado(async({offset})=>offset?{data:null,error:new Error('x')}:{data:Array(10).fill(0).map((_,i)=>({name:String(i),id:String(i)})),error:null},10));
 await assert.rejects(()=>listarPaginado(async()=>({data:[{name:'a',id:'1'},{name:'a',id:'1'}],error:null}),10),/duplicada/);});
test('3 JPEG PNG WebP dry-run seguro sem escrita',async()=>{
 const m=mock({origem:{'avatars/u1/a.jpg':jpg(),'avatars/u2/b.png':png(),'avatars/u3/c.webp':webp()},
  usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')},{id:'u2',foto_url:urlLegada('u2/b.png')},{id:'u3',foto_url:urlLegada('u3/c.webp')}]});
 const r=await run(m);assert.equal(r.resultado,'seguro_para_execucao');assert.equal(r.seriam_copiados,3);
 assert.equal(m.chamadas.upload,0);assert.equal(m.chamadas.update,0);});
test('4 MIME ausente/inválido bloqueia',async()=>{const m=mock({origem:{'avatars/u1/a.jpg':Buffer.from('texto')},usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')}]});
 const r=await run(m,true);assert.equal(r.resultado,'bloqueado');assert.equal(m.chamadas.upload,0);assert.equal(m.chamadas.update,0);});
test('5 extensão incompatível bloqueia',async()=>{const m=mock({origem:{'avatars/u1/a.png':jpg()},usuarios:[{id:'u1',foto_url:urlLegada('u1/a.png')}]});
 assert.equal((await run(m,true)).bloqueios>0,true);assert.equal(m.chamadas.update,0);});
test('6 destino inexistente é copiado e validado antes da URL',async()=>{const m=base();const r=await run(m,true);
 assert.equal(r.resultado,'concluido');assert.ok(m.buckets.avatars.has('u1/profile_1.jpg'));assert.match(m.db.usuarios[0].foto_url,/\/avatars\/u1\//);});
test('7 destino existente idêntico pula cópia',async()=>{const m=mock({origem:{'avatars/u1/a.jpg':jpg()},destino:{'u1/a.jpg':jpg()},usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')}]});
 const r=await run(m,true);assert.equal(r.ja_existentes_validados,1);assert.equal(m.chamadas.upload,0);assert.equal(r.atualizadas,1);});
test('8 destino existente diferente é conflito sem sobrescrever',async()=>{const m=mock({origem:{'avatars/u1/a.jpg':jpg('a')},destino:{'u1/a.jpg':jpg('b')},usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')}]});
 const r=await run(m,true);assert.equal(r.conflitos,1);assert.equal(m.chamadas.upload,0);assert.equal(m.chamadas.update,0);});
test('9-13 URLs query fragmento encoded externa inválida',()=>{
 assert.equal(parseFotoUrl(urlLegada('u1/a.jpg')+'?x=1',HOST).pathDestino,'u1/a.jpg');
 assert.equal(parseFotoUrl(urlLegada('u1/a.jpg')+'#f',HOST).pathDestino,'u1/a.jpg');
 assert.equal(parseFotoUrl(urlLegada('u%201/a%20b.jpg'),HOST).pathDestino,'u 1/a b.jpg');
 assert.equal(parseFotoUrl('https://exemplo.com/foto.jpg',HOST).tipo,'externa');
 assert.equal(parseFotoUrl('não-url',HOST).tipo,'invalida');
 assert.equal(parseFotoUrl(urlLegada('u1/a.jpg').replace(HOST,'outro.supabase.co'),HOST).tipo,'invalida');});
test('14 arquivo solto e pasta vazia reportados e bloqueiam',async()=>{
 const m=mock({origem:{'avatars/solto.jpg':jpg()},usuarios:[]});
 // pasta vazia não existe em mock por path; solto basta p/ exceção
 const r=await run(m);assert.equal(r.arquivos_soltos,1);assert.equal(r.resultado,'bloqueado');});
test('15 referência sem arquivo bloqueia',async()=>{const m=mock({usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')}]});
 const r=await run(m,true);assert.equal(r.referencias_sem_objeto,1);assert.equal(m.chamadas.update,0);});
test('16 arquivo sem referência é copiado e reportado',async()=>{const m=mock({origem:{'avatars/u1/a.jpg':jpg()}});
 const r=await run(m,true);assert.equal(r.objetos_sem_referencia,1);assert.equal(r.copiados,1);});
test('17 falha download não atualiza',async()=>{const m=base();m.storage.download=async()=>({data:null,error:new Error('x')});
 const r=await run(m,true);assert.ok(r.excecoes.falha_download);assert.equal(m.chamadas.update,0);});
test('18 falha upload não atualiza',async()=>{const m=mock({origem:{'avatars/u1/a.jpg':jpg()},usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')}],falhas:{upload:()=>true}});
 const r=await run(m,true);assert.ok(r.excecoes.falha_upload);assert.equal(m.chamadas.update,0);});
test('19 falha update preserva origem e destino p/ retomada',async()=>{const m=mock({origem:{'avatars/u1/a.jpg':jpg()},usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')}],falhas:{update:true}});
 const r=await run(m,true);assert.ok(r.excecoes.falha_atualizacao_foto_url);assert.ok(m.buckets.comprovantes.has('avatars/u1/a.jpg'));assert.ok(m.buckets.avatars.has('u1/a.jpg'));});
test('20 concorrência: URL alterada não é sobrescrita',async()=>{const m=base();
 const orig=m.db.atualizarFotoUrl.bind(m.db);m.db.atualizarFotoUrl=async(a)=>{m.db.usuarios[0].foto_url='https://exemplo.com/nova.jpg';return orig(a);};
 const r=await run(m,true);assert.equal(r.conflitos,1);assert.equal(m.db.usuarios[0].foto_url,'https://exemplo.com/nova.jpg');});
test('21 retomada após interrupção reconcilia destino idêntico',async()=>{
 const m=mock({origem:{'avatars/u1/a.jpg':jpg()},destino:{'u1/a.jpg':jpg()},usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')}]});
 const r=await run(m,true);assert.equal(r.resultado,'concluido');assert.equal(m.chamadas.upload,0);});
test('22 execução repetida sem duplicação/sobrescrita',async()=>{const m=base();await run(m,true);const uploads=m.chamadas.upload;
 const r=await run(m,true);assert.equal(r.resultado,'concluido');assert.equal(m.chamadas.upload,uploads);assert.equal(r.referencias_ja_migradas,1);});
test('23 fallback só bucket ausente evidenciado',()=>{
 assert.equal(bucketInexistente({status:404,message:'Object not found'}),false);
 assert.equal(bucketInexistente({statusCode:'404',message:'Bucket not found'}),true);
 assert.equal(bucketInexistente(new Error('permission denied')),false);});
test('24 nenhuma alteração em comprovantes e migration não toca flip',async()=>{const m=base();const antes=new Map(m.buckets.comprovantes);await run(m,true);
 assert.deepEqual(m.buckets.comprovantes,antes);
 const sql=fs.readFileSync(path.join(__dirname,'..','migrations','151_bucket_avatars_publico.sql'),'utf8');
 assert.doesNotMatch(sql,/UPDATE storage\.buckets/i);assert.doesNotMatch(sql,/CREATE POLICY/i);assert.match(sql,/DO NOTHING/);});
test('25 dry-run nenhuma escrita mesmo com destino idêntico',async()=>{
 const m=mock({origem:{'avatars/u1/a.jpg':jpg()},destino:{'u1/a.jpg':jpg()},usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')}]});
 const r=await run(m,false);assert.equal(r.seriam_atualizadas,1);assert.equal(m.chamadas.upload+m.chamadas.update,0);});
test('precheck migration151 ausente bloqueia antes de copiar',async()=>{const m=base();
 const r=await run(m,true,{precheck:async()=>({ok:false,motivo:'migration151_nao_aplicada'})});
 assert.equal(r.resultado,'bloqueado');assert.equal(m.chamadas.upload,0);});
test('falha listagem destino bloqueia',async()=>{const m=mock({origem:{'avatars/u1/a.jpg':jpg()},usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')}],falhas:{list:(b)=>b==='avatars'}});
 const r=await run(m,true);assert.equal(r.resultado,'bloqueado');assert.equal(m.chamadas.update,0);});
test('adversarial: subpasta e URL storage divergente bloqueiam sem escrever',async()=>{
 const m=mock({origem:{'avatars/u1/a.jpg':jpg(),'avatars/u2/sub/b.jpg':jpg()},
  usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')},{id:'u9',foto_url:`https://${HOST}/storage/v1/object/sign/comprovantes/avatars/u9/a.jpg`}]});
 const r=await run(m,true);assert.equal(r.resultado,'bloqueado');assert.equal(m.chamadas.upload,0);assert.equal(m.chamadas.update,0);});
test('adversarial: objeto >10MiB bloqueia no dry-run',async()=>{
 const grande=Buffer.concat([jpg(),Buffer.alloc(10485760)]);
 const m=mock({origem:{'avatars/u1/a.jpg':grande},usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')}]});
 const r=await run(m);assert.equal(r.resultado,'bloqueado');});
test('adversarial: placeholder ignorado sem bloquear',async()=>{
 const m=mock({origem:{'avatars/u1/a.jpg':jpg(),'avatars/u1/.emptyFolderPlaceholder':Buffer.alloc(0)},
  usuarios:[{id:'u1',foto_url:urlLegada('u1/a.jpg')}]});
 const r=await run(m);assert.equal(r.resultado,'seguro_para_execucao');assert.equal(r.excecoes.placeholder_ignorado,1);});
