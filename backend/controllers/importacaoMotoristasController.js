'use strict';
const crypto=require('crypto');
const { senhaValida, MENSAGEM_SENHA } = require('../utils/senha');
const supabase=require('../config/supabase');
const planoLimiteService=require('../services/planoLimiteService');
const notificacaoService=require('../services/notificacaoService');
const imp=require('../services/importacaoMotoristas');
const {enviarEmailCadastroMotorista}=require('../services/motoristaCadastroEmailService');
const {compensarIdentidade}=require('../services/compensacaoCadastro');
const DOCS=['cnh','rg_cpf','comprovante_residencia','toxicologico','mopp','rntrc','foto','dados_bancarios'];
const mensagemErroLinha=imp.mensagemErroLinha;
async function existentes(empresaId){
 const [{data:usuarios},{data:mots}]=await Promise.all([
  supabase.from('usuarios').select('email').eq('empresa_id',empresaId),
  supabase.from('motoristas').select('cpf').eq('empresa_id',empresaId)]);
 return {emails:new Set((usuarios||[]).map(x=>String(x.email||'').toLowerCase())),cpfs:new Set((mots||[]).map(x=>String(x.cpf||'').replace(/\D/g,'')))};
}
function decodificar(body){
 const b64=String(body?.arquivo_base64||'');if(!b64)throw new Error('Selecione um arquivo.');
 const buffer=Buffer.from(b64,'base64');if(buffer.length>5*1024*1024)throw new Error('Arquivo maior que 5 MB.');
 return buffer;
}
exports.previa=async(req,res)=>{
 try{const buffer=decodificar(req.body);const rows=imp.parseArquivo({nome:req.body.arquivo_nome,buffer});
  const hi=imp.detectarCabecalho(rows),headers=rows[hi];
  const mapeamento=Array.isArray(req.body.mapeamento)&&req.body.mapeamento.length===headers.length?req.body.mapeamento:imp.sugerirMapeamento(headers);
  const linhas=imp.validarLinhas(imp.linhasMapeadas(rows,mapeamento),await existentes(req.empresa_id));
  const plano=await planoLimiteService.avaliarLimiteMotoristas(supabase,req.empresa_id).catch(()=>null);
  return res.json({campos:imp.CAMPOS,documentos:DOCS,cabecalhos:headers,mapeamento,linhas,
   resumo:{total:linhas.length,validas:linhas.filter(x=>x.valida).length,comErro:linhas.filter(x=>!x.valida).length},
   plano:plano?{limite:plano.limite,totalAtual:plano.totalAtual,ilimitado:plano.ilimitado,vagasDisponiveis:plano.vagasDisponiveis??null,planoAtual:plano.planoAtual}:null,
   arquivo_hash:crypto.createHash('sha256').update(buffer).digest('hex')});
 }catch(e){return res.status(400).json({message:e.message||'Não foi possível ler o arquivo.'});}
};
exports.confirmar=async(req,res)=>{
 const loteKey=String(req.body?.lote_key||'');const opcoes=req.body?.opcoes||{};
 const linhasEntrada=Array.isArray(req.body?.linhas)?req.body.linhas:[];
 if(!loteKey||loteKey.length>100)return res.status(400).json({message:'Chave do lote inválida.'});
 if(!opcoes.senha_inicial||!senhaValida(opcoes.senha_inicial))return res.status(400).json({message:MENSAGEM_SENHA});
 if(!linhasEntrada.length||linhasEntrada.length>500)return res.status(400).json({message:'Selecione de 1 a 500 motoristas.'});
 const {data:anterior}=await supabase.from('importacao_motoristas_lotes').select('resultado').eq('empresa_id',req.empresa_id).eq('lote_key',loteKey).maybeSingle();
 if(anterior?.resultado)return res.json({...anterior.resultado,idempotente:true});
 if(anterior)return res.status(409).json({message:'Este lote já está em processamento ou foi interrompido. Reabra a importação para conferir os motoristas já criados antes de tentar de novo.',codigo:'lote_em_processamento'});
 if(opcoes.paga_comissao!==false&&!(Number(opcoes.percentual_comissao??12)>0&&Number(opcoes.percentual_comissao??12)<=100))return res.status(400).json({message:'Informe comissão do lote entre 1% e 100% ou desligue “Paga comissão”.'});
 const validadas=imp.validarLinhas(linhasEntrada.map(x=>x.dados||x),await existentes(req.empresa_id));
 validadas.forEach((x,i)=>{const original=Number(linhasEntrada[i]?.linha);if(Number.isInteger(original)&&original>0)x.linha=original;});
 const validas=validadas.filter(x=>x.valida);
 const plano=await planoLimiteService.avaliarLimiteMotoristas(supabase,req.empresa_id).catch(()=>null);
 if(!plano)return res.status(503).json({message:'Não foi possível conferir a capacidade do plano. Tente novamente em instantes.'});
 if(!plano.ilimitado&&plano.vagasDisponiveis!=null&&validas.length>plano.vagasDisponiveis)
  return res.status(409).json({message:`O lote tem ${validas.length} motoristas válidos, mas restam ${plano.vagasDisponiveis} vaga(s) na capacidade contratada. Desmarque linhas ou aumente a capacidade.`,limiteMotoristasAtingido:true,...plano});
 const documentosApp={};for(const d of DOCS)documentosApp[d]=opcoes.documentos?.[d]==='dispensado'?'dispensado':'exigir';
 const {data:lote,error:loteErr}=await supabase.from('importacao_motoristas_lotes').insert({
  empresa_id:req.empresa_id,lote_key:loteKey,arquivo_nome:req.body.arquivo_nome||null,arquivo_hash:req.body.arquivo_hash||null,
  opcoes:{...opcoes,senha_inicial:undefined,documentos:documentosApp},criado_por:req.user.uid}).select('id').single();
 if(loteErr)return res.status(503).json({message:'Importação aguardando migration 122. Tente novamente em instantes.',codigo:'migration_122_pendente'});
 const resultados=validadas.map(x=>({linha:x.linha,nome:x.dados.nome||'',status:x.valida?'pendente':'erro',erros:x.erros}));
 const {data:empresa}=await supabase.from('empresas').select('tipo').eq('id',req.empresa_id).single();
 for(let i=0;i<validadas.length;i++){const x=validadas[i];if(!x.valida)continue;const d=x.dados;let uid=null;
  try{
   const {data:auth,error:authErr}=await supabase.auth.admin.createUser({email:d.email,password:String(opcoes.senha_inicial),email_confirm:false});
   if(authErr)throw new Error(authErr.message?.toLowerCase().includes('already')?'E-mail já cadastrado.':'Falha ao criar acesso.');
   uid=auth.user.id;
   const endereco=[d.endereco,d.numero].filter(Boolean).join(', ');
   const {error:userErr}=await supabase.from('usuarios').insert({id:uid,nome:d.nome,email:d.email,tipo:'motorista',status:'ativo',empresa_id:req.empresa_id,senha_temporaria:true,telefone:d.telefone||null,celular:d.telefone||null,cep:d.cep||null,endereco:endereco||null,complemento:d.complemento||null,bairro:d.bairro||null,cidade:d.cidade||null,uf:d.uf||null});
   if(userErr)throw userErr;
   try{const {assignTemplateByTipo}=require('../services/permissions/permissionProvisioning');const r=await assignTemplateByTipo(supabase,uid,req.empresa_id,'motorista');if(!r?.ok)console.error(`[importacaoMotoristas] assignment de template não concluído (não-fatal, resolver usa baseline): ${r?.reason||'desconhecido'} (motorista=${uid})`);}catch(e){console.error('[importacaoMotoristas] erro no assignment de template (não-fatal):',e?.message||e);}
   const paga=empresa?.tipo==='autonomo'?false:(typeof d.paga_comissao==='boolean'?d.paga_comissao:(opcoes.paga_comissao!==false));
   const percentual=Number.isFinite(d.percentual_comissao)?d.percentual_comissao:Number(opcoes.percentual_comissao??12);
   if(paga&&!(percentual>0))throw new Error('Informe comissão maior que 0% ou desligue “Paga comissão”.');
   const ficha={};for(const k of ['rg','data_nascimento','nome_mae','nome_pai','estado_civil','escolaridade','pis_nit','cnh_numero','cnh_categoria','cnh_validade','cnh_ear','toxicologico_validade','mopp_validade','rntrc','gerenciadora_risco','gerenciadora_validade','vinculo','data_admissao','contato_emergencia_nome','contato_emergencia_telefone','banco','agencia','conta','tipo_conta','chave_pix','observacoes_cadastro'])if(d[k]!==undefined&&d[k]!=='')ficha[k]=d[k];
   const {error:motErr}=await supabase.from('motoristas').insert({id:uid,empresa_id:req.empresa_id,cpf:d.cpf||null,placa_veiculo:d.placa_veiculo||'',percentual_comissao:percentual,paga_comissao:paga,pode_finalizar_viagem:typeof d.pode_finalizar_viagem==='boolean'?d.pode_finalizar_viagem:opcoes.pode_finalizar_viagem===true,status_cadastro:'aprovado',documentos_app:documentosApp,importacao_lote_id:lote.id,dados_importacao:d,...ficha});
   if(motErr)throw motErr;
   const emailCadastro=await enviarEmailCadastroMotorista(supabase,{empresaId:req.empresa_id,nome:d.nome,email:d.email,cpf:d.cpf,placaVeiculo:d.placa_veiculo,telefone:d.telefone,cidade:d.cidade}).catch(()=>({enviado:false,motivo:'erro_envio',confirmacao_enviada:false}));
   resultados[i]={linha:x.linha,nome:d.nome,status:'criado',uid,erros:[],email_cadastro:emailCadastro};
  }catch(e){resultados[i]={linha:x.linha,nome:d.nome,status:'erro',erros:[mensagemErroLinha(e)],...(e&&e.code==='23505'?{code:'cpf_duplicado'}:{})};
   if(uid){const comp=await compensarIdentidade(supabase,{contexto:'importacaoMotoristas',uid,tabelas:['motoristas','usuarios']});
    if(!comp.completa){resultados[i].compensacao_incompleta=true;resultados[i].recuperacao=comp.falhas.map(f=>({etapa:f.etapa,id:f.id}));if(comp.protocolo)resultados[i].protocolo_compensacao=comp.protocolo;}}}
 }
 const resultado={lote_id:lote.id,criados:resultados.filter(x=>x.status==='criado').length,erros:resultados.filter(x=>x.status==='erro').length,resultados};
 // B4: persistir o resultado é o que preserva os ids de recuperação p/ o
 // retry idempotente; falha transitória não pode perder isso em silêncio.
 // Retry curto (update idempotente do mesmo payload) e, se ainda falhar,
 // log explícito com lote + ids de recuperação + flag na resposta.
 let resultadoErr=null;
 for(let tentativa=1;tentativa<=3;tentativa++){
  try{const r=await supabase.from('importacao_motoristas_lotes').update({resultado}).eq('id',lote.id);resultadoErr=r?.error||null;}
  catch(e){resultadoErr=e;}
  if(!resultadoErr)break;
  if(tentativa<3)await new Promise(r=>setTimeout(r,100*tentativa));
 }
 if(resultadoErr){resultado.resultado_persistido=false;
  const recuperacao=resultados.filter(x=>x.recuperacao).map(x=>({linha:x.linha,protocolo_compensacao:x.protocolo_compensacao||null,recuperacao:x.recuperacao}));
  console.error(`[importacaoMotoristas] resultado do lote não persistido lote_id=${lote.id}:`,resultadoErr.message||resultadoErr,`recuperacao=${JSON.stringify(recuperacao)}`,'— preservar para recuperação');}
 try{await notificacaoService.criarParaUsuario(req.user.uid,{empresa_id:req.empresa_id,tipo:'importacao_motoristas_concluida',titulo:'Importação de motoristas concluída',mensagem:`${resultado.criados} criado(s) e ${resultado.erros} com erro para corrigir.`,entidade_tipo:'importacao_motoristas',entidade_id:lote.id,metadata:{link:'/motoristas'}});}catch(_){}
 return res.status(resultado.erros?207:201).json(resultado);
};
