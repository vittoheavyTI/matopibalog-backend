'use strict';
const crypto = require('node:crypto');
const { sanitizarAvatar } = require('./avatarImagem');
// Cópia legada NÃO é mais byte a byte: os bytes publicados no destino são
// os sanitizados pelo Sharp (orientação EXIF aplicada, metadados/GPS
// removidos); a origem fica intacta. O critério de destino-idêntico é o
// SHA-256 dos bytes TRANSFORMADOS — destino pré-existente divergente
// (inclusive cópia antiga byte a byte com EXIF) é conflito reportado,
// nunca sobrescrita (upsert:false mantido).
const BUCKET_ORIGEM='comprovantes', BUCKET_DESTINO='avatars', PREFIXO='avatars';
const MIME_EXT={'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp'};
function detectarMime(b){ if(!b||b.length<3)return null; const x=Buffer.from(b);
 if(x[0]===0xff&&x[1]===0xd8&&x[2]===0xff)return'image/jpeg';
 if(x.length>=8&&x.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return'image/png';
 if(x.length>=12&&x.toString('ascii',0,4)==='RIFF'&&x.toString('ascii',8,12)==='WEBP')return'image/webp'; return null; }
function sha256(b){return crypto.createHash('sha256').update(Buffer.from(b)).digest('hex');}
function segmentoSeguro(s){return typeof s==='string'&&s.length>0&&s!=='.'&&s!=='..'&&!/[\\/\0-\x1f\x7f#?%]/.test(s);}
function parseFotoUrl(fotoUrl,hostEsperado){
 if(typeof fotoUrl!=='string'||!fotoUrl) return {tipo:'invalida',motivo:'url_ausente'};
 let u; try{u=new URL(fotoUrl);}catch{return{tipo:'invalida',motivo:'url_invalida'};}
 if(!['http:','https:'].includes(u.protocol))return{tipo:'invalida',motivo:'protocolo_invalido'};
 const partes=u.pathname.split('/').filter(Boolean);
 let dec; try{dec=partes.map(p=>decodeURIComponent(p));}catch{return{tipo:'invalida',motivo:'encoding_invalido'};}
 const base=['storage','v1','object','public'];
 const ehStorage=base.every((v,i)=>dec[i]===v);
 if(!ehStorage){ if(hostEsperado&&u.host===hostEsperado&&dec[0]==='storage')return{tipo:'invalida',motivo:'url_storage_divergente'}; return {tipo:'externa'}; }
 const bucket=dec[4];
 if(bucket===BUCKET_DESTINO){
   if(dec.length!==7||!segmentoSeguro(dec[5])||!segmentoSeguro(dec[6]))return{tipo:'invalida',motivo:'path_destino_invalido'};
   if(hostEsperado&&u.host!==hostEsperado)return{tipo:'invalida',motivo:'host_divergente'};
   return{tipo:'destino',uid:dec[5],pathDestino:`${dec[5]}/${dec[6]}`};
 }
 if(bucket!==BUCKET_ORIGEM||dec[5]!==PREFIXO){ if(hostEsperado&&u.host===hostEsperado)return{tipo:'invalida',motivo:'url_storage_divergente'}; return {tipo:'externa'}; }
 if(hostEsperado&&u.host!==hostEsperado)return{tipo:'invalida',motivo:'host_divergente'};
 if(dec.length!==8||!segmentoSeguro(dec[6])||!segmentoSeguro(dec[7]))return{tipo:'invalida',motivo:'path_legado_invalido'};
 return{tipo:'legada',uid:dec[6],pathOrigem:`avatars/${dec[6]}/${dec[7]}`,pathDestino:`${dec[6]}/${dec[7]}`};
}
async function listarPaginado(listFn,pageSize=1000){
 if(!Number.isInteger(pageSize)||pageSize<1)throw new Error('pageSize inválido');
 const out=[],vistos=new Set(); let offset=0;
 for(;;){ const {data,error}=await listFn({limit:pageSize,offset});
  if(error)throw new Error(error.message||'falha_listagem');
  if(!Array.isArray(data))throw new Error('listagem_invalida');
  for(const item of data){const chave=item.id?`id:${item.id}`:`nome:${item.name}`;
   if(vistos.has(chave))throw new Error('paginacao_duplicada'); vistos.add(chave); out.push(item);}
  if(data.length<pageSize)break; offset+=pageSize; }
 return out;
}
async function bytesDe(data){ if(!data)return null; if(data instanceof Uint8Array)return Buffer.from(data);
 if(Buffer.isBuffer(data))return data; if(typeof data.arrayBuffer==='function')return Buffer.from(await data.arrayBuffer());
 if(data instanceof ArrayBuffer)return Buffer.from(data); return null; }
async function inventario(storage,bucket,prefixo,pageSize,rel,ehDestino){
 const raiz=await listarPaginado(o=>storage.list(bucket,prefixo,o),pageSize);
 const objetos=new Map(); let pastas=0;
 for(const item of raiz){
  if(item.id){ if(item.name==='.emptyFolderPlaceholder'){rel.excecoes.placeholder_ignorado=(rel.excecoes.placeholder_ignorado||0)+1;continue;} if(ehDestino){rel.excecoes.destino_arquivo_solto=(rel.excecoes.destino_arquivo_solto||0)+1;rel.bloqueios++;}else{rel.arquivos_soltos++;rel.excecoes.arquivo_solto=(rel.excecoes.arquivo_solto||0)+1;} continue; }
  if(!segmentoSeguro(item.name)){rel.excecoes.pasta_invalida=(rel.excecoes.pasta_invalida||0)+1;rel.bloqueios++;continue;}
  pastas++;
  const filhos=await listarPaginado(o=>storage.list(bucket,ehDestino?item.name:`${prefixo}/${item.name}`,o),pageSize);
  let arquivos=0;
  for(const f of filhos){
   if(!f.id){rel.excecoes.subpasta_inesperada=(rel.excecoes.subpasta_inesperada||0)+1;rel.bloqueios++;continue;}
   if(f.name==='.emptyFolderPlaceholder'){rel.excecoes.placeholder_ignorado=(rel.excecoes.placeholder_ignorado||0)+1;continue;} if(!segmentoSeguro(f.name)){rel.excecoes.arquivo_invalido=(rel.excecoes.arquivo_invalido||0)+1;rel.bloqueios++;continue;}
   arquivos++; const destino=`${item.name}/${f.name}`;
   if(objetos.has(destino))throw new Error('objeto_duplicado');
   objetos.set(destino,{pathOrigem:ehDestino?destino:`avatars/${destino}`,pathDestino:destino,metadata:f.metadata||{}});
  }
  if(arquivos===0&&!ehDestino)rel.pastas_vazias++;
 }
 return {objetos,pastas};
}
function novoRelatorio(apply){return{modo:apply?'apply':'dry-run',origem:{bucket:BUCKET_ORIGEM,prefixo:PREFIXO},destino:{bucket:BUCKET_DESTINO},
 pastas:0,pastas_vazias:0,objetos:0,referencias:0,referencias_legadas:0,referencias_ja_migradas:0,referencias_externas:0,
 arquivos_soltos:0,seriam_copiados:0,copiados:0,ja_existentes_validados:0,seriam_atualizadas:0,atualizadas:0,
 objetos_sem_referencia:0,referencias_sem_objeto:0,arquivos_invalidos:0,conflitos:0,
 metadados_removidos:0,orientacao_aplicada:0,bytes_origem_total:0,bytes_destino_total:0,
 excecoes:{},bloqueios:0,resultado:'bloqueado'};}
async function executarMigracao({storage,db,apply=false,pageSize=1000,hostEsperado=null,precheck=null,transformar=sanitizarAvatar}){
 const rel=novoRelatorio(apply); const critico=(tipo)=>{rel.excecoes[tipo]=(rel.excecoes[tipo]||0)+1;rel.bloqueios++;};
 if(precheck){let p;try{p=await precheck();}catch(e){critico('precheck_falhou');return rel;} if(p&&p.ok===false){critico(p.motivo||'precheck_falhou');return rel;}}
 let invOrigem,invDestino;
 try{invOrigem=await inventario(storage,BUCKET_ORIGEM,PREFIXO,pageSize,rel,false);}
 catch(e){critico('falha_listagem_origem');return rel;}
 rel.pastas=invOrigem.pastas; rel.objetos=invOrigem.objetos.size;
 try{invDestino=await inventario(storage,BUCKET_DESTINO,'',pageSize,rel,true);}
 catch(e){critico('destino_indisponivel_ou_migration151_ausente');return rel;}
 let usuarios;
 try{usuarios=await db.listarUsuarios();}catch(e){critico('falha_listagem_referencias');return rel;}
 rel.referencias=usuarios.length;
 const refsPorDestino=new Map(); const refsLegadas=[];
 for(const u of usuarios){
  if(!u.foto_url)continue;
  const p=parseFotoUrl(u.foto_url,hostEsperado);
  if(p.tipo==='externa'){rel.referencias_externas++;continue;}
  if(p.tipo==='invalida'){rel.arquivos_invalidos++;critico(p.motivo||'url_invalida');continue;}
  // Referência apontando para objeto de OUTRO usuário: migrar
  // perpetuaria foto alheia no perfil. Bloqueia p/ decisão manual,
  // nunca copia nem reaponta em silêncio.
  if((p.tipo==='destino'||p.tipo==='legada')&&p.uid!==String(u.id)){rel.arquivos_invalidos++;critico('referencia_uid_divergente');continue;}
  if(p.tipo==='destino'){rel.referencias_ja_migradas++;
    if(!invDestino.objetos.has(p.pathDestino)){rel.referencias_sem_objeto++;critico('referencia_destino_sem_objeto');}
    continue;}
  rel.referencias_legadas++; refsLegadas.push({...u,...p});
  if(!refsPorDestino.has(p.pathDestino))refsPorDestino.set(p.pathDestino,[]);
  refsPorDestino.get(p.pathDestino).push(u);
  if(!invOrigem.objetos.has(p.pathDestino)){rel.referencias_sem_objeto++;critico('referencia_sem_objeto');}
 }
 rel.objetos_sem_referencia=[...invOrigem.objetos.keys()].filter(k=>!refsPorDestino.has(k)).length;
 if(rel.arquivos_soltos>0)rel.bloqueios+=rel.arquivos_soltos;
 const validados=new Set(); const pendentes=[];
 for(const obj of invOrigem.objetos.values()){
  let bytes;
  try{const r=await storage.download(BUCKET_ORIGEM,obj.pathOrigem); if(r.error)throw r.error; bytes=await bytesDe(r.data); if(!bytes)throw new Error('download_invalido');}
  catch(e){critico('falha_download');continue;}
  const mime=detectarMime(bytes); const ext=obj.pathDestino.slice(obj.pathDestino.lastIndexOf('.')).toLowerCase();
  const mimeMeta=obj.metadata.mimetype||obj.metadata.contentType||null;
  const mimeMetaNorm=mimeMeta==='image/jpg'?'image/jpeg':mimeMeta;
  if(!mime||MIME_EXT[mime]!==ext&&!(mime==='image/jpeg'&&ext==='.jpeg')||(mimeMetaNorm&&mimeMetaNorm!==mime)
     ||bytes.length>10485760||(obj.metadata.size!=null&&Number(obj.metadata.size)!==bytes.length)){
    rel.arquivos_invalidos++;critico('mime_ou_extensao_invalida');continue;}
  obj.mime=mime;obj.hashOrigem=sha256(bytes);obj.tamanhoOrigem=bytes.length;
  let transformado;
  try{transformado=await transformar(bytes,mime);
   if(!transformado||!Buffer.isBuffer(transformado.buffer)||detectarMime(transformado.buffer)!==mime)throw new Error('transformacao_invalida');
  }catch(e){rel.arquivos_invalidos++;critico('imagem_nao_sanitizavel');continue;}
  obj.hashDestino=sha256(transformado.buffer);obj.tamanhoDestino=transformado.buffer.length;
  if(transformado.tinhaMetadados)rel.metadados_removidos++;
  if(transformado.orientacaoOriginal&&transformado.orientacaoOriginal!==1)rel.orientacao_aplicada++;
  rel.bytes_origem_total+=obj.tamanhoOrigem;rel.bytes_destino_total+=obj.tamanhoDestino;
  const existente=invDestino.objetos.get(obj.pathDestino);
  if(existente){
   try{const r=await storage.download(BUCKET_DESTINO,obj.pathDestino); if(r.error)throw r.error;
     const dbts=await bytesDe(r.data); if(!dbts)throw new Error('download_destino_invalido');
     const mimeDest=existente.metadata.mimetype||existente.metadata.contentType||null; const mimeDestNorm=mimeDest==='image/jpg'?'image/jpeg':mimeDest;
     if(dbts.length===obj.tamanhoDestino&&sha256(dbts)===obj.hashDestino&&detectarMime(dbts)===mime&&(!mimeDestNorm||mimeDestNorm===mime)){rel.ja_existentes_validados++;validados.add(obj.pathDestino);}
     else{rel.conflitos++;critico('destino_existente_diferente');}
   }catch(e){critico('falha_validacao_destino');}
   continue;
  }
  if(!apply){rel.seriam_copiados++;validados.add(obj.pathDestino);continue;}
  pendentes.push(obj);
 }
 // Apply não escreve nada se o inventário/validação já nasceu bloqueado.
 const bloqueadoInicial=rel.bloqueios>0;
 if(apply&&!bloqueadoInicial){
  for(const obj of pendentes){
   let bytesPublicar;
   try{const r=await storage.download(BUCKET_ORIGEM,obj.pathOrigem); if(r.error)throw r.error;
     const bytes=await bytesDe(r.data);
     if(!bytes||bytes.length!==obj.tamanhoOrigem||sha256(bytes)!==obj.hashOrigem)throw new Error('origem_mudou');
     const transformado=await transformar(bytes,obj.mime);
     if(!transformado||!Buffer.isBuffer(transformado.buffer)||transformado.buffer.length!==obj.tamanhoDestino||sha256(transformado.buffer)!==obj.hashDestino)throw new Error('transformacao_divergente');
     bytesPublicar=transformado.buffer;
   }catch(e){critico('falha_download_pre_upload');continue;}
   try{const r=await storage.upload(BUCKET_DESTINO,obj.pathDestino,bytesPublicar,{contentType:obj.mime,upsert:false});
    if(r.error)throw r.error;}catch(e){critico('falha_upload');continue;}
   try{const r=await storage.download(BUCKET_DESTINO,obj.pathDestino); if(r.error)throw r.error;
    const dbts=await bytesDe(r.data);
    if(!dbts||dbts.length!==obj.tamanhoDestino||sha256(dbts)!==obj.hashDestino||detectarMime(dbts)!==obj.mime)throw new Error('destino_divergente');
    rel.copiados++;validados.add(obj.pathDestino);
   }catch(e){critico('falha_validacao_pos_upload');}
  }
 }
 for(const ref of refsLegadas){
  if(apply&&bloqueadoInicial)continue;
  if(!validados.has(ref.pathDestino))continue;
  if(!apply){rel.seriam_atualizadas++;continue;}
  try{const novaUrl=storage.getPublicUrl(BUCKET_DESTINO,ref.pathDestino);const r=await db.atualizarFotoUrl({id:ref.id,fotoUrlAntiga:ref.foto_url,fotoUrlNova:novaUrl});
   if(r.error)throw r.error;
   if(!Array.isArray(r.data)||r.data.length!==1){rel.conflitos++;critico('atualizacao_concorrente_ou_ausente');continue;}
   rel.atualizadas++;
  }catch(e){critico('falha_atualizacao_foto_url');}
 }
 if(apply&&rel.bloqueios===0){
  try{const rel2=novoRelatorio(true);const inv2=await inventario(storage,BUCKET_ORIGEM,PREFIXO,pageSize,rel2,false);
   for(const k of inv2.objetos.keys())if(!invOrigem.objetos.has(k))critico('objeto_novo_durante_migracao');
   const usuarios2=await db.listarUsuarios();
   for(const u of usuarios2){if(u.foto_url&&parseFotoUrl(u.foto_url,hostEsperado).tipo==='legada')critico('referencia_legada_restante');}
  }catch(e){critico('falha_reconciliacao_final');}
 }
 if(rel.bloqueios===0)rel.resultado=apply?'concluido':'seguro_para_execucao';
 else rel.resultado=apply&&(rel.copiados>0||rel.atualizadas>0)?'concluido_com_excecoes':'bloqueado';
 return rel;
}
module.exports={BUCKET_ORIGEM,BUCKET_DESTINO,detectarMime,parseFotoUrl,listarPaginado,executarMigracao,sha256};
