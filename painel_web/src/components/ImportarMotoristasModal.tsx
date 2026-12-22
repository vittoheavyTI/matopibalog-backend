import { senhaValida } from '../utils/senha';
import React, { useMemo, useState } from 'react';
import { Upload, X, FileSpreadsheet, AlertTriangle, CheckCircle2 } from 'lucide-react';
import api from '../api';
import InputSenha from './InputSenha';
import { mensagemErro } from '../utils/mensagemErro';

const DOC_LABELS: Record<string,string> = { cnh:'CNH', rg_cpf:'RG/CPF', comprovante_residencia:'Comprovante de residência', toxicologico:'Exame toxicológico', mopp:'MOPP', rntrc:'RNTRC/ANTT', foto:'Foto', dados_bancarios:'Dados bancários/Pix' };
type Linha = { linha:number; dados:Record<string,any>; erros:string[]; valida:boolean };

export const ImportarMotoristasModal: React.FC<{ aberto:boolean; aoFechar:()=>void; aoConcluir:()=>void }> = ({ aberto, aoFechar, aoConcluir }) => {
  const [arquivo,setArquivo]=useState<File|null>(null);
  const [base64,setBase64]=useState('');
  const [previa,setPrevia]=useState<any>(null);
  const [mapeamento,setMapeamento]=useState<string[]>([]);
  const [linhas,setLinhas]=useState<Linha[]>([]);
  const [selecionadas,setSelecionadas]=useState<Set<number>>(new Set());
  const [senha,setSenha]=useState('');
  const [pagaComissao,setPagaComissao]=useState(true);
  const [percentual,setPercentual]=useState('12');
  const [podeFinalizar,setPodeFinalizar]=useState(false);
  const [documentos,setDocumentos]=useState<Record<string,string>>({});
  const [carregando,setCarregando]=useState(false);
  const [resultado,setResultado]=useState<any>(null);
  const [erro,setErro]=useState('');
  const loteKey=useMemo(()=>crypto.randomUUID(),[aberto]);
  if(!aberto) return null;

  const lerArquivo=async(f:File)=>{
    setArquivo(f);setErro('');setResultado(null);
    const buf=await f.arrayBuffer();let bin='';const bytes=new Uint8Array(buf);
    for(let i=0;i<bytes.length;i+=0x8000) bin+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
    const b64=btoa(bin);setBase64(b64);await buscarPrevia(f.name,b64,undefined);
  };
  const buscarPrevia=async(nome:string,b64:string,mapa?:string[])=>{
    setCarregando(true);setErro('');
    try{const r=await api.post('/admin/motoristas/importacao/previa',{arquivo_nome:nome,arquivo_base64:b64,mapeamento:mapa});
      setPrevia(r.data);setMapeamento(r.data.mapeamento);setLinhas(r.data.linhas);
      setSelecionadas(new Set(r.data.linhas.filter((x:Linha)=>x.valida).map((x:Linha)=>x.linha)));
      const docs:Record<string,string>={};(r.data.documentos||[]).forEach((d:string)=>docs[d]='exigir');setDocumentos(prev=>Object.keys(prev).length?prev:docs);
    }catch(e:any){setErro(mensagemErro(e,'Não foi possível ler o arquivo.'));}finally{setCarregando(false);}
  };
  const trocarMapeamento=async(i:number,valor:string)=>{
    const novo=[...mapeamento];novo[i]=valor;setMapeamento(novo);
    if(arquivo&&base64) await buscarPrevia(arquivo.name,base64,novo);
  };
  const cpfValido=(v:string)=>{const d=v.replace(/\D/g,'');if(d.length!==11||/^(\d)\1+$/.test(d))return false;
    for(const tt of [9,10]){let soma=0;for(let i=0;i<tt;i++)soma+=Number(d[i])*(tt+1-i);if(((soma*10)%11)%10!==Number(d[tt]))return false;}return true;};
  const revalidar=(ls:Linha[]):Linha[]=>{const emails=new Set<string>(),cpfs=new Set<string>();
    return ls.map(x=>{const erros:string[]=[];const email=String(x.dados.email||'').trim().toLowerCase();
      const cpf=String(x.dados.cpf||'').replace(/\D/g,'');
      if(!String(x.dados.nome||'').trim())erros.push('Nome é obrigatório.');
      if(!email)erros.push('E-mail de acesso é obrigatório para criar o usuário do app.');
      else if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))erros.push('E-mail inválido.');
      if(cpf&&!cpfValido(cpf))erros.push('CPF inválido.');
      if(email&&emails.has(email))erros.push('E-mail duplicado no lote ou já cadastrado.');
      if(cpf&&cpfs.has(cpf))erros.push('CPF duplicado no lote ou já cadastrado.');
      if(email)emails.add(email);if(cpf)cpfs.add(cpf);
      return {...x,erros,valida:erros.length===0};});};
  const editarLinha=(linha:number,campo:string,valor:string)=>{
    setLinhas(prev=>revalidar(prev.map(x=>x.linha===linha?{...x,dados:{...x.dados,[campo]:valor}}:x)));
  };
  const confirmar=async()=>{
    const escolhidas=linhas.filter(x=>selecionadas.has(x.linha));
    if(!escolhidas.length){setErro('Selecione pelo menos um motorista.');return;}
    if(!senhaValida(senha)){setErro('Defina a senha inicial do lote com pelo menos 8 caracteres, com letras e números.');return;}
    setCarregando(true);setErro('');
    try{const r=await api.post('/admin/motoristas/importacao/confirmar',{lote_key:loteKey,arquivo_nome:arquivo?.name,arquivo_hash:previa?.arquivo_hash,linhas:escolhidas,opcoes:{senha_inicial:senha,paga_comissao:pagaComissao,percentual_comissao:Number(percentual.replace(',','.')),pode_finalizar_viagem:podeFinalizar,documentos}});
      setResultado(r.data);aoConcluir();
    }catch(e:any){setErro(mensagemErro(e,'Não foi possível concluir a importação.'));}finally{setCarregando(false);}
  };
  const validasSelecionadas=linhas.filter(x=>selecionadas.has(x.linha)&&x.valida).length;

  return <div className="fixed inset-0 z-[70] bg-black/60 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-label="Importar motoristas em lote">
    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-6xl max-h-[94svh] flex flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-4 p-5 border-b bg-[#f7f1df]">
        <div><h3 className="text-xl font-bold text-gray-800 flex gap-2 items-center"><FileSpreadsheet/> Importar motoristas em lote</h3>
        <p className="text-sm text-gray-600 mt-1">Excel (.xlsx), CSV, XML, Word (.docx) ou PDF com texto. Nada é criado antes da sua confirmação.</p></div>
        <button onClick={aoFechar} aria-label="Fechar" className="min-h-[44px] min-w-[44px]"><X/></button>
      </div>
      <div className="overflow-y-auto p-5 space-y-5">
        <label className="block border-2 border-dashed rounded-2xl p-5 text-center cursor-pointer hover:border-green-700">
          <Upload className="mx-auto mb-2"/><span className="font-bold">{arquivo?arquivo.name:'Escolher arquivo do lote'}</span>
          <span className="block text-xs text-gray-500 mt-1">Até 500 motoristas e 5 MB. Colunas podem estar fora de ordem e com nomes diferentes.</span>
          <input type="file" className="hidden" accept=".xlsx,.xlsm,.csv,.tsv,.txt,.xml,.docx,.pdf" onChange={e=>e.target.files?.[0]&&lerArquivo(e.target.files[0])}/>
        </label>
        {erro&&<div role="alert" className="rounded-xl bg-red-50 text-red-700 p-3 flex gap-2"><AlertTriangle size={18}/>{erro}</div>}
        {carregando&&<p className="text-sm text-gray-600">Lendo e conferindo o arquivo…</p>}
        {previa&&<>
          <section><h4 className="font-bold mb-2">1. Confira o reconhecimento das colunas</h4>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">{previa.cabecalhos.map((h:string,i:number)=>
              <label key={i} className="text-xs font-semibold text-gray-600">{h||`Coluna ${i+1}`}
              <select aria-label={`Mapear coluna ${h}`} className="mt-1 w-full min-h-[44px] border rounded-xl px-2 bg-white" value={mapeamento[i]||''} onChange={e=>trocarMapeamento(i,e.target.value)}>
                <option value="">Ignorar coluna</option>{previa.campos.map((c:any)=><option key={c.key} value={c.key}>{c.label}</option>)}
              </select></label>)}</div>
          </section>
          <section><h4 className="font-bold mb-2">2. Escolhas para todo o lote</h4>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="text-xs font-bold text-gray-600">Senha inicial do lote<InputSenha className="mt-1 w-full min-h-[44px] border rounded-xl px-3" value={senha} onChange={e=>setSenha(e.target.value)} placeholder="Troca no 1º acesso"/></label>
              <label className="flex items-center gap-2 min-h-[44px]"><input type="checkbox" checked={pagaComissao} onChange={e=>setPagaComissao(e.target.checked)}/> Paga comissão</label>
              <label className="text-xs font-bold text-gray-600">Comissão padrão (%)<input className="mt-1 w-full min-h-[44px] border rounded-xl px-3" value={percentual} onChange={e=>setPercentual(e.target.value)} disabled={!pagaComissao}/></label>
              <label className="flex items-center gap-2 min-h-[44px]"><input type="checkbox" checked={podeFinalizar} onChange={e=>setPodeFinalizar(e.target.checked)}/> Pode finalizar pelo app</label>
            </div>
            <p className="text-sm font-bold mt-4 mb-2">Documentos no app do motorista</p>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">{Object.entries(DOC_LABELS).map(([k,label])=>
              <label key={k} className="text-xs font-semibold text-gray-600">{label}
              <select aria-label={`Documento ${label}`} className="mt-1 w-full min-h-[44px] border rounded-xl px-2 bg-white" value={documentos[k]||'exigir'} onChange={e=>setDocumentos({...documentos,[k]:e.target.value})}>
                <option value="exigir">Motorista envia no app</option><option value="dispensado">Dispensado — empresa já conferiu</option>
              </select></label>)}</div>
          </section>
          <section><div className="flex flex-wrap justify-between gap-2 mb-2"><h4 className="font-bold">3. Prévia e correção por linha</h4>
            <span className="text-sm">{previa.resumo.total} linha(s) · {previa.resumo.validas} válida(s) · {previa.resumo.comErro} com erro{previa.plano&&!previa.plano.ilimitado?` · vagas: ${previa.plano.vagasDisponiveis}`:''}</span></div>
            <div className="overflow-x-auto border rounded-xl"><table className="w-full text-sm min-w-[900px]"><thead className="bg-gray-50"><tr><th className="p-2">Criar</th><th className="p-2 text-left">Linha</th><th className="p-2 text-left">Nome</th><th className="p-2 text-left">E-mail</th><th className="p-2 text-left">CPF</th><th className="p-2 text-left">Celular</th><th className="p-2 text-left">Situação</th></tr></thead>
            <tbody>{linhas.map(x=><tr key={x.linha} className={x.valida?'':'bg-red-50'}>
              <td className="p-2 text-center"><input aria-label={`Selecionar linha ${x.linha}`} type="checkbox" checked={selecionadas.has(x.linha)} onChange={e=>{const s=new Set(selecionadas);e.target.checked?s.add(x.linha):s.delete(x.linha);setSelecionadas(s);}}/></td>
              <td className="p-2">{x.linha}</td>
              {['nome','email','cpf','telefone'].map(c=><td key={c} className="p-1"><input aria-label={`${c} linha ${x.linha}`} className="w-full min-h-[40px] border rounded-lg px-2 bg-white" value={x.dados[c]||''} onChange={e=>editarLinha(x.linha,c,e.target.value)}/></td>)}
              <td className="p-2">{x.valida?<span className="text-green-700 font-bold flex gap-1"><CheckCircle2 size={16}/> Pronta</span>:<span className="text-red-700">{x.erros.join(' ')}</span>}</td>
            </tr>)}</tbody></table></div>
            <p className="text-xs text-gray-500 mt-2">Corrija nome, e-mail, CPF ou celular na própria linha. Linhas com erro não são criadas e o restante do lote não se perde.</p>
          </section>
        </>}
        {resultado&&<div className="rounded-xl bg-green-50 p-4" role="status"><p className="font-bold">Importação concluída: {resultado.criados} criado(s), {resultado.erros} com erro.</p>
          {resultado.resultados?.filter((x:any)=>x.status==='erro').map((x:any)=><p key={x.linha} className="text-sm text-red-700">Linha {x.linha} — {x.nome}: {x.erros.join(' ')}</p>)}</div>}
      </div>
      <div className="p-4 border-t flex flex-wrap justify-end gap-2 bg-gray-50">
        <button onClick={aoFechar} className="min-h-[44px] px-5 rounded-xl border font-bold">Fechar</button>
        <button onClick={confirmar} disabled={!previa||carregando||!!resultado} className="min-h-[44px] px-6 rounded-xl bg-green-700 text-white font-bold disabled:opacity-50">
          {carregando?'Processando…':`Inserir ${validasSelecionadas} motorista(s)`}
        </button>
      </div>
    </div>
  </div>;
};
