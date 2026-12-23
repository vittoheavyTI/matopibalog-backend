import React, { useEffect, useState } from 'react';
import { Check, Save, UserCircle } from 'lucide-react';
import api from '../api';
import InputSenha from '../components/InputSenha';
import { CampoLocalAutocomplete } from '../components/CampoLocalAutocomplete';
import { maskCEP, maskPhone } from '../utils/masks';
import { PLACEHOLDER_TELEFONE } from '../utils/telefone';
import { useAuth } from '../contexts/AuthContext';

// Minha conta é do PRÓPRIO usuário: qualquer autenticado acessa, sem
// permissão de empresa/configurações. O backend só lê/altera req.user.uid
// (GET/PATCH /auth/me e POST /auth/trocar-senha), então não vaza outro usuário.
export const MinhaConta: React.FC = () => {
  const { user } = useAuth();
  const [perfil, setPerfil] = useState({
    nome: user?.nome || '', email: user?.email || '', telefone: '', celular: '',
    cep: '', endereco: '', bairro: '', cidade: '',
  });
  const [salvo, setSalvo] = useState(false);
  const [erro, setErro] = useState('');
  const [senhaAtual, setSenhaAtual] = useState('');
  const [senhaNova, setSenhaNova] = useState('');
  const [senhaConfirma, setSenhaConfirma] = useState('');
  const [senhaOk, setSenhaOk] = useState(false);
  const [erroSenha, setErroSenha] = useState('');
  const [trocando, setTrocando] = useState(false);

  useEffect(() => {
    api.get('/auth/me').then(({ data }) => setPerfil({
      nome: data.nome || '', email: data.email || '', telefone: data.telefone || '',
      celular: data.celular || '', cep: data.cep || '', endereco: data.endereco || '',
      bairro: data.bairro || '', cidade: data.cidade || '',
    })).catch(() => {});
  }, []);

  async function salvarPerfil() {
    setErro('');
    try {
      await api.patch('/auth/me', {
        telefone: perfil.telefone, celular: perfil.celular, cep: perfil.cep,
        endereco: perfil.endereco, bairro: perfil.bairro, cidade: perfil.cidade,
      });
      setSalvo(true); setTimeout(() => setSalvo(false), 3000);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível salvar o perfil. Tente novamente.');
    }
  }

  async function trocarSenha() {
    setErroSenha(''); setSenhaOk(false);
    if (!/^(?=.*[A-Za-zÀ-ÿ])(?=.*\d).{8,}$/.test(senhaNova)) {
      setErroSenha('Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.');
      return;
    }
    if (senhaNova !== senhaConfirma) { setErroSenha('As senhas não coincidem.'); return; }
    setTrocando(true);
    try {
      await api.post('/auth/trocar-senha', { senha_atual: senhaAtual, nova_senha: senhaNova });
      setSenhaAtual(''); setSenhaNova(''); setSenhaConfirma(''); setSenhaOk(true);
    } catch (e: any) {
      setErroSenha(e?.response?.data?.message || 'Não foi possível trocar a senha. Tente novamente.');
    } finally { setTrocando(false); }
  }

  const campo = 'w-full border-2 border-gray-50 rounded-xl p-3 outline-none focus:border-green-700 bg-gray-50/50';
  const rotulo = 'block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1';
  return (
    <div className="space-y-6 pb-20">
      <div className="flex items-center gap-3">
        <div className="p-2.5 rounded-xl shadow-sm" style={{ background: 'var(--tema-botao, #185428)', color: 'var(--tema-botao-texto, #ffffff)' }}>
          <UserCircle size={24} />
        </div>
        <div>
          <h2 className="text-2xl font-bold text-gray-800">Minha conta</h2>
          <p className="text-gray-600 text-sm">Seus dados pessoais e sua senha.</p>
        </div>
      </div>
      {erro && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{erro}</div>}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 max-w-3xl space-y-5">
        <div className="grid md:grid-cols-2 gap-4">
          <div><span className={rotulo}>Nome</span><p className="p-3 font-medium">{perfil.nome}</p></div>
          <div><span className={rotulo}>E-mail</span><p className="p-3 font-medium break-all">{perfil.email}</p></div>
          <div><label className={rotulo} htmlFor="conta-telefone">Telefone</label><input id="conta-telefone" type="tel" className={campo} placeholder={PLACEHOLDER_TELEFONE} value={perfil.telefone} onChange={(e) => setPerfil({ ...perfil, telefone: maskPhone(e.target.value) })} /></div>
          <div><label className={rotulo} htmlFor="conta-celular">Celular</label><input id="conta-celular" type="tel" className={campo} placeholder={PLACEHOLDER_TELEFONE} value={perfil.celular} onChange={(e) => setPerfil({ ...perfil, celular: maskPhone(e.target.value) })} /></div>
          <div><label className={rotulo} htmlFor="conta-cep">CEP</label><input id="conta-cep" className={campo} value={perfil.cep} onChange={(e) => setPerfil({ ...perfil, cep: maskCEP(e.target.value) })} /></div>
          <CampoLocalAutocomplete id="conta-cidade" rotulo="Cidade" valor={perfil.cidade} placeholder="Cidade" inputCls={campo} labelCls={rotulo} ajuda={null} aoDigitar={(t) => setPerfil({ ...perfil, cidade: t })} />
          <div className="md:col-span-2"><label className={rotulo} htmlFor="conta-endereco">Endereço</label><input id="conta-endereco" className={campo} value={perfil.endereco} onChange={(e) => setPerfil({ ...perfil, endereco: e.target.value })} /></div>
          <div><label className={rotulo} htmlFor="conta-bairro">Bairro</label><input id="conta-bairro" className={campo} value={perfil.bairro} onChange={(e) => setPerfil({ ...perfil, bairro: e.target.value })} /></div>
        </div>
        <button onClick={salvarPerfil} className="inline-flex min-h-11 items-center px-4 py-2.5 bg-green-700 text-white rounded-xl font-medium text-sm hover:bg-green-800">
          {salvo ? <Check size={18} className="mr-2" /> : <Save size={18} className="mr-2" />}{salvo ? 'Salvo!' : 'Salvar perfil'}
        </button>
      </div>
      <form className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 max-w-3xl space-y-4" onSubmit={(e) => { e.preventDefault(); void trocarSenha(); }}>
        <h3 className="text-lg font-bold text-gray-800">Trocar senha</h3>
        <div><label className={rotulo} htmlFor="conta-usuario">Conta</label><input id="conta-usuario" name="username" type="email" autoComplete="username" readOnly className={campo} value={perfil.email || user?.email || ''} /></div>
        {erroSenha && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{erroSenha}</div>}
        {senhaOk && <div role="status" className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm font-medium text-green-800">Senha atualizada com sucesso.</div>}
        <div><label className={rotulo} htmlFor="conta-senha-atual">Senha atual</label><InputSenha id="conta-senha-atual" name="current-password" autoComplete="current-password" className={campo} value={senhaAtual} onChange={(e) => setSenhaAtual(e.target.value)} /></div>
        <div><label className={rotulo} htmlFor="conta-senha-nova">Nova senha</label><InputSenha id="conta-senha-nova" name="new-password" autoComplete="new-password" className={campo} value={senhaNova} onChange={(e) => setSenhaNova(e.target.value)} />
          <p className="mt-1 text-xs text-gray-500">Pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.</p></div>
        <div><label className={rotulo} htmlFor="conta-senha-confirma">Confirmar nova senha</label><InputSenha id="conta-senha-confirma" name="confirm-new-password" autoComplete="new-password" className={campo} value={senhaConfirma} onChange={(e) => setSenhaConfirma(e.target.value)} /></div>
        <button type="submit" disabled={trocando || !senhaAtual || !senhaNova} className="inline-flex min-h-11 items-center px-4 py-2.5 bg-green-700 text-white rounded-xl font-medium text-sm hover:bg-green-800 disabled:opacity-50">
          {trocando ? 'Trocando...' : 'Trocar senha'}
        </button>
      </form>
    </div>
  );
};
