'use strict';
const zlib=require('zlib');
const CAMPOS=[
['nome','Nome completo',['nome','nome completo','motorista','condutor','colaborador','funcionario','nome do motorista']],
['cpf','CPF',['cpf','documento cpf','cpf motorista']],
['email','E-mail de acesso',['email','e mail','email acesso','correio eletronico']],
['telefone','Celular / WhatsApp',['telefone','celular','whatsapp','fone','contato','telefone celular']],
['rg','RG',['rg','identidade','registro geral']],
['data_nascimento','Data de nascimento',['data nascimento','nascimento','dt nascimento','aniversario']],
['nome_mae','Nome da mãe',['nome mae','mae','filiacao mae']],
['nome_pai','Nome do pai',['nome pai','pai','filiacao pai']],
['estado_civil','Estado civil',['estado civil']],
['escolaridade','Escolaridade',['escolaridade','grau instrucao','instrucao']],
['pis_nit','PIS/NIT',['pis','nit','pis nit','pis pasep']],
['cep','CEP',['cep']],
['endereco','Endereço',['endereco','logradouro','rua','endereco residencial']],
['numero','Número',['numero endereco','numero residencia','nro','num']],
['complemento','Complemento',['complemento']],
['bairro','Bairro',['bairro']],
['cidade','Cidade',['cidade','municipio']],
['uf','UF',['uf','estado','sigla estado']],
['placa_veiculo','Placa do veículo',['placa','placa veiculo','placa caminhao','placa cavalo']],
['cnh_numero','Número da CNH',['cnh','numero cnh','registro cnh','habilitacao','numero habilitacao']],
['cnh_categoria','Categoria da CNH',['categoria cnh','categoria','cat cnh','categoria habilitacao']],
['cnh_validade','Validade da CNH',['validade cnh','vencimento cnh','cnh validade','validade habilitacao']],
['cnh_ear','EAR na CNH',['ear','atividade remunerada','exerce atividade remunerada']],
['toxicologico_validade','Validade do toxicológico',['toxicologico','validade toxicologico','vencimento toxicologico','exame toxicologico']],
['mopp_validade','Validade do MOPP',['mopp','validade mopp','vencimento mopp']],
['rntrc','RNTRC / ANTT',['rntrc','antt','registro antt','numero rntrc']],
['gerenciadora_risco','Gerenciadora de risco',['gerenciadora risco','gerenciadora','buonny','apisul','opentech']],
['gerenciadora_validade','Validade na gerenciadora',['validade gerenciadora','liberacao gerenciadora','vencimento gerenciadora']],
['vinculo','Vínculo',['vinculo','tipo vinculo','contratacao','regime','clt agregado terceiro']],
['data_admissao','Data de admissão',['admissao','data admissao','inicio','data inicio']],
['contato_emergencia_nome','Contato de emergência',['contato emergencia','emergencia nome','nome emergencia','referencia']],
['contato_emergencia_telefone','Telefone de emergência',['telefone emergencia','emergencia telefone','fone emergencia']],
['banco','Banco',['banco','nome banco','codigo banco']],
['agencia','Agência',['agencia']],
['conta','Conta',['conta','numero conta','conta corrente','conta salario']],
['tipo_conta','Tipo de conta',['tipo conta']],
['chave_pix','Chave Pix',['pix','chave pix']],
['percentual_comissao','Comissão (%)',['comissao','percentual comissao','comissao percentual','porcentagem comissao']],
['paga_comissao','Paga comissão',['paga comissao','tem comissao','recebe comissao']],
['pode_finalizar_viagem','Pode finalizar pelo app',['finalizar app','pode finalizar','finaliza viagem app']],
['observacoes_cadastro','Observações',['observacoes','obs','observacao']],
].map(([key,label,sinonimos])=>({key,label,sinonimos}));
const norm=s=>String(s??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const xmlDecode=s=>String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi,(_,e)=>e[0]==='#'?String.fromCodePoint(parseInt(e.slice(e[1]==='x'?2:1),e[1]==='x'?16:10)):{amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}[e.toLowerCase()]);
const stripTags=s=>xmlDecode(String(s).replace(/<[^>]+>/g,' ')).replace(/\s+/g,' ').trim();
function unzip(buf){
 const eocd=buf.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06])); if(eocd<0)throw new Error('Arquivo Office inválido.');
 const count=buf.readUInt16LE(eocd+10); let off=buf.readUInt32LE(eocd+16); const out={};
 for(let i=0;i<count;i++){ if(buf.readUInt32LE(off)!==0x02014b50)break; const method=buf.readUInt16LE(off+10),size=buf.readUInt32LE(off+20),nl=buf.readUInt16LE(off+28),el=buf.readUInt16LE(off+30),cl=buf.readUInt16LE(off+32),lo=buf.readUInt32LE(off+42); const name=buf.toString('utf8',off+46,off+46+nl); const lnl=buf.readUInt16LE(lo+26),lel=buf.readUInt16LE(lo+28),start=lo+30+lnl+lel; const data=buf.subarray(start,start+size); out[name]=method===0?Buffer.from(data):zlib.inflateRawSync(data); off+=46+nl+el+cl; }
 return out;
}
function parseCsv(text){
 const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/).filter(x=>x.trim()); if(!lines.length)return[];
 const delim=[';','\t',',','|'].sort((a,b)=>lines.slice(0,5).join('').split(b).length-lines.slice(0,5).join('').split(a).length)[0];
 return lines.map(line=>{const cells=[];let cur='',q=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'){if(q&&line[i+1]==='"'){cur+='"';i++;}else q=!q;}else if(c===delim&&!q){cells.push(cur.trim());cur='';}else cur+=c;}cells.push(cur.trim());return cells;});
}
function parseXlsx(buf){const z=unzip(buf);const shared=[];const ss=z['xl/sharedStrings.xml']?.toString('utf8')||'';for(const m of ss.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g))shared.push(stripTags(m[1]));
 const sheetName=Object.keys(z).filter(x=>/^xl\/worksheets\/sheet\d+\.xml$/.test(x)).sort()[0];if(!sheetName)throw new Error('Planilha sem aba legível.');
 const xml=z[sheetName].toString('utf8');const rows=[];
 for(const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)){const row=[];for(const cm of rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)){const ref=(cm[1].match(/\br="([A-Z]+)/)||[])[1]||'';let col=0;for(const ch of ref)col=col*26+ch.charCodeAt(0)-64;col--;const t=(cm[1].match(/\bt="([^"]+)"/)||[])[1];const v=(cm[2].match(/<v>([\s\S]*?)<\/v>/)||[])[1];let val=t==='s'?shared[Number(v)]||'':t==='inlineStr'?stripTags(cm[2]):xmlDecode(v||'');row[col]=val;}rows.push(row.map(x=>x??''));}
 return rows;
}
function parseDocx(buf){const z=unzip(buf);const xml=z['word/document.xml']?.toString('utf8');if(!xml)throw new Error('Documento Word inválido.');
 const tables=[...xml.matchAll(/<w:tbl\b[^>]*>([\s\S]*?)<\/w:tbl>/g)];
 if(tables.length){let best=[];for(const t of tables){const rows=[...t[1].matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)].map(r=>[...r[1].matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)].map(c=>stripTags(c[1])));if(rows.length>best.length)best=rows;}return best;}
 const paras=[...xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)].map(p=>stripTags(p[1])).filter(Boolean);return linhasTexto(paras);
}
function linhasTexto(lines){
 const split=lines.map(l=>l.split(/\t|;|\s{2,}|\|/).map(x=>x.trim()).filter(Boolean));
 if(split.some(r=>r.length>2))return split;
 // fichas "Campo: valor" separadas por linha em branco/nome repetido
 const blocks=[];let cur={};const flush=()=>{if(Object.keys(cur).length)blocks.push(cur);cur={};};
 for(const l of lines){const m=l.match(/^([^:]{2,45}):\s*(.*)$/);if(m){const k=norm(m[1]);if(cur[k]!==undefined)flush();cur[k]=m[2];}else if(!l.trim())flush();}
 flush();if(blocks.length){const heads=[...new Set(blocks.flatMap(Object.keys))];return [heads,...blocks.map(b=>heads.map(h=>b[h]||''))];}
 return split;
}
function parsePdf(buf){
 const raw=buf.toString('latin1');const texts=[];
 for(const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)){let data=Buffer.from(m[1],'latin1');try{data=zlib.inflateSync(data);}catch(_){}const s=data.toString('latin1');
  for(const tm of s.matchAll(/\((?:\\.|[^\\)])*\)\s*Tj|\[(?:[^\]])*\]\s*TJ/g)){const parts=[...tm[0].matchAll(/\((?:\\.|[^\\)])*\)/g)].map(x=>x[0].slice(1,-1).replace(/\\([nrt()\\])/g,(_,c)=>({n:'\n',r:'',t:'\t'}[c]||c)).replace(/\\([0-7]{1,3})/g,(_,o)=>String.fromCharCode(parseInt(o,8))));texts.push(parts.join(''));}
 }
 const lines=texts.join('\n').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
 if(!lines.length)throw new Error('PDF sem texto legível. Use PDF gerado pelo sistema/planilha, não foto escaneada.');
 return linhasTexto(lines);
}
function parseXml(text){
 // repeated record elements with child fields
 const tags=[...text.matchAll(/<([A-Za-z_][\w.-]*)\b[^>]*>/g)].map(m=>m[1]);
 const counts={};tags.forEach(t=>counts[t]=(counts[t]||0)+1);
 const candidates=Object.entries(counts).filter(([,n])=>n>=1).sort((a,b)=>b[1]-a[1]).map(([t])=>t);
 for(const tag of candidates){const blocks=[...text.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`,'g'))].map(m=>m[1]).filter(b=>/<[A-Za-z_]/.test(b));if(blocks.length<1)continue;
  const recs=blocks.map(b=>{const o={};for(const m of b.matchAll(/<([A-Za-z_][\w.-]*)\b[^>]*>([^<]*)<\/\1>/g))o[m[1]]=xmlDecode(m[2]).trim();return o;}).filter(o=>Object.keys(o).length>=2);
  if(recs.length){const heads=[...new Set(recs.flatMap(Object.keys))];return [heads,...recs.map(r=>heads.map(h=>r[h]||''))];}}
 throw new Error('XML sem registros de motoristas reconhecíveis.');
}
function parseArquivo({nome,buffer}){
 const ext=String(nome||'').split('.').pop().toLowerCase();let rows;
 if(['xlsx','xlsm'].includes(ext))rows=parseXlsx(buffer);
 else if(ext==='docx')rows=parseDocx(buffer);
 else if(ext==='pdf')rows=parsePdf(buffer);
 else if(ext==='xml')rows=parseXml(buffer.toString('utf8'));
 else if(['csv','tsv','txt'].includes(ext))rows=parseCsv(buffer.toString('utf8'));
 else if(ext==='xls'||ext==='doc')throw new Error('Formato antigo .xls/.doc não é lido com segurança. Salve como .xlsx/.docx, CSV, XML ou PDF.');
 else throw new Error('Formato não suportado. Use Excel (.xlsx), CSV, XML, Word (.docx) ou PDF com texto.');
 rows=rows.map(r=>r.map(v=>String(v??'').trim())).filter(r=>r.some(Boolean));
 if(rows.length<2)throw new Error('Não encontrei cabeçalho e linhas de motoristas no arquivo.');
 if(rows.length>501)throw new Error('Importe no máximo 500 motoristas por lote.');
 return rows;
}
function sugerirMapeamento(headers){
 const usados=new Set();return headers.map(h=>{const n=norm(h);let best=null,score=0;
  for(const c of CAMPOS){if(usados.has(c.key))continue;for(const s of c.sinonimos){const ns=norm(s);let sc=n===ns?100:n.includes(ns)||ns.includes(n)?75:0;const toks=ns.split(' ');if(!sc&&toks.every(t=>n.split(' ').includes(t)))sc=60;if(sc>score){score=sc;best=c.key;}}}
  if(best&&score>=60)usados.add(best);return score>=60?best:'';});
}
function detectarCabecalho(rows){let best=0,bestScore=-1;rows.slice(0,10).forEach((r,i)=>{const score=sugerirMapeamento(r).filter(Boolean).length;if(score>bestScore){bestScore=score;best=i;}});return best;}
const bool=v=>/^(sim|s|true|1|yes|ativo)$/i.test(String(v).trim())?true:/^(nao|não|n|false|0|no)$/i.test(String(v).trim())?false:v;
function dataIso(v){const s=String(v||'').trim();if(!s)return '';if(/^\d{4}-\d{2}-\d{2}/.test(s))return s.slice(0,10);const m=s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);if(m)return `${m[3].length===2?'20'+m[3]:m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`;const n=Number(s.replace(',','.'));if(n>20000&&n<80000)return new Date(Date.UTC(1899,11,30)+n*864e5).toISOString().slice(0,10);return s;}
function cpfValido(cpf){const d=String(cpf).replace(/\D/g,'');if(d.length!==11||/^(\d)\1+$/.test(d))return false;for(const t of [9,10]){let sum=0;for(let i=0;i<t;i++)sum+=Number(d[i])*(t+1-i);if(((sum*10)%11)%10!==Number(d[t]))return false;}return true;}
function normalizar(d){
 const o={...d};o.nome=String(o.nome||'').trim();o.email=String(o.email||'').trim().toLowerCase();o.cpf=String(o.cpf||'').replace(/\D/g,'');
 for(const k of ['data_nascimento','cnh_validade','toxicologico_validade','mopp_validade','gerenciadora_validade','data_admissao'])if(o[k])o[k]=dataIso(o[k]);
 for(const k of ['cnh_ear','paga_comissao','pode_finalizar_viagem'])if(o[k]!==undefined&&o[k]!=='')o[k]=bool(o[k]);
 if(o.percentual_comissao!==undefined&&o.percentual_comissao!=='')o.percentual_comissao=Number(String(o.percentual_comissao).replace('%','').replace(',','.'));
 if(o.placa_veiculo)o.placa_veiculo=String(o.placa_veiculo).toUpperCase().replace(/[^A-Z0-9]/g,'');
 if(o.uf)o.uf=String(o.uf).toUpperCase().slice(0,2);
 return o;
}
function validarLinhas(linhas,existentes={emails:new Set(),cpfs:new Set()}){
 const emails=new Set(),cpfs=new Set();
 return linhas.map((raw,i)=>{const dados=normalizar(raw);const erros=[];
  if(!dados.nome)erros.push('Nome é obrigatório.');
  if(!dados.email)erros.push('E-mail de acesso é obrigatório para criar o usuário do app.');
  else if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dados.email))erros.push('E-mail inválido.');
  if(dados.cpf&&!cpfValido(dados.cpf))erros.push('CPF inválido.');
  if(dados.email&&(emails.has(dados.email)||existentes.emails.has(dados.email)))erros.push('E-mail duplicado no lote ou já cadastrado.');
  if(dados.cpf&&(cpfs.has(dados.cpf)||existentes.cpfs.has(dados.cpf)))erros.push('CPF duplicado no lote ou já cadastrado.');
  if(dados.percentual_comissao!==undefined&&dados.percentual_comissao!==''&&(!Number.isFinite(dados.percentual_comissao)||dados.percentual_comissao<0||dados.percentual_comissao>100))erros.push('Comissão deve estar entre 0% e 100%.');
  for(const k of ['data_nascimento','cnh_validade','toxicologico_validade','mopp_validade','gerenciadora_validade','data_admissao'])if(dados[k]&&!/^\d{4}-\d{2}-\d{2}$/.test(dados[k]))erros.push(`Data inválida em ${CAMPOS.find(c=>c.key===k)?.label||k}.`);
  if(dados.email)emails.add(dados.email);if(dados.cpf)cpfs.add(dados.cpf);
  return {linha:i+2,dados,erros,valida:erros.length===0};
 });
}
function linhasMapeadas(rows,mapeamento){const hi=detectarCabecalho(rows);return rows.slice(hi+1).map(r=>{const o={};mapeamento.forEach((k,i)=>{if(k&&r[i]!==undefined&&r[i]!=='')o[k]=r[i];});return o;}).filter(o=>Object.keys(o).length);}
// Erro de banco nunca vaza para a linha (constraint/coluna): CPF duplicado
// (inclusive de outra empresa, fora da pré-checagem) vira mensagem acionável.
function mensagemErroLinha(e){
 if(e&&e.code==='23505')return 'Este CPF já está cadastrado. Confira os dados ou contate o suporte.';
 if(e&&e.code)return 'Falha ao criar o motorista. Confira os dados e tente novamente.';
 return (e&&e.message)||'Falha ao criar motorista.';
}
module.exports={CAMPOS,parseArquivo,sugerirMapeamento,detectarCabecalho,linhasMapeadas,validarLinhas,normalizar,cpfValido,mensagemErroLinha};
