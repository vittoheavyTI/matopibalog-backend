import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Truck, CheckCircle } from 'lucide-react';
import api from '../api';
import { mensagemErro } from '../utils/mensagemErro';

// Entrada do motorista vinculado pelo código da empresa.
// A empresa cadastra o motorista antes e envia o código (MATO-XXXXXX).
// Aqui ele confirma a empresa, informa e-mail + CPF do cadastro e define
// a própria senha — sem criar conta duplicada.
export const MotoristaCodigo: React.FC = () => {
  const navigate = useNavigate();
  const [etapa, setEtapa] = useState<'codigo' | 'dados' | 'pronto'>('codigo');
  const [codigo, setCodigo] = useState('');
  const [empresaNome, setEmpresaNome] = useState('');
  const [email, setEmail] = useState('');
  const [cpf, setCpf] = useState('');
  const [senha, setSenha] = useState('');
  const [confirmarSenha, setConfirmarSenha] = useState('');
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(false);

  const formatarCodigo = (v: string) => {
    const limpo = v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
    return limpo.length > 4 ? `${limpo.slice(0, 4)}-${limpo.slice(4)}` : limpo;
  };

  const formatarCpf = (v: string) => {
    const d = v.replace(/\D/g, '').slice(0, 11);
    return d
      .replace(/(\d{3})(\d)/, '$1.$2')
      .replace(/(\d{3})(\d)/, '$1.$2')
      .replace(/(\d{3})(\d{1,2})$/, '$1-$2');
  };

  const validarCodigo = async (e: React.FormEvent) => {
    e.preventDefault();
    setErro('');
    setCarregando(true);
    try {
      const { data } = await api.post('/auth/motorista/codigo', { codigo_convite: codigo });
      setEmpresaNome(data.empresa_nome || '');
      setEtapa('dados');
    } catch (err) {
      setErro(mensagemErro(err, 'Não foi possível validar o código. Tente novamente.'));
    } finally {
      setCarregando(false);
    }
  };

  const concluir = async (e: React.FormEvent) => {
    e.preventDefault();
    setErro('');
    if (senha.length < 6) {
      setErro('A senha deve ter pelo menos 6 caracteres.');
      return;
    }
    if (senha !== confirmarSenha) {
      setErro('As senhas não conferem.');
      return;
    }
    setCarregando(true);
    try {
      await api.post('/auth/motorista/reivindicar', {
        codigo_convite: codigo,
        email: email.trim().toLowerCase(),
        cpf,
        senha,
      });
      setEtapa('pronto');
    } catch (err) {
      setErro(mensagemErro(err, 'Não foi possível concluir o vínculo. Tente novamente.'));
    } finally {
      setCarregando(false);
    }
  };

  const campo = 'w-full h-12 px-4 rounded-xl border border-gray-300 focus:outline-none focus:ring-2 focus:ring-green-700 text-gray-900';
  const rotulo = 'block text-sm font-medium text-gray-700 mb-1';

  return (
    <div className="min-h-screen bg-[#f6f4ef] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-lg p-8">
        <div className="flex justify-center mb-4">
          <div className="bg-[#103b34] rounded-full p-3">
            <Truck className="text-white" size={28} />
          </div>
        </div>
        <h1 className="text-2xl font-bold text-gray-900 text-center mb-2">Sou motorista</h1>
        <p className="text-gray-500 text-center mb-6">
          {etapa === 'codigo' && 'Digite o código da empresa que você recebeu para ativar seu acesso.'}
          {etapa === 'dados' && <>Empresa: <strong className="text-gray-800">{empresaNome}</strong>. Informe os dados do cadastro que a empresa fez e defina sua senha.</>}
          {etapa === 'pronto' && 'Vínculo concluído!'}
        </p>

        {erro && (
          <div role="alert" className="bg-red-50 text-red-600 border border-red-200 rounded-lg px-4 py-3 text-sm mb-4">
            {erro}
          </div>
        )}

        {etapa === 'codigo' && (
          <form onSubmit={validarCodigo} className="flex flex-col gap-4">
            <div>
              <label htmlFor="codigo-empresa" className={rotulo}>Código da empresa</label>
              <input
                id="codigo-empresa"
                className={`${campo} text-center tracking-widest font-semibold uppercase`}
                placeholder="MATO-XXXXXX"
                value={codigo}
                onChange={(e) => setCodigo(formatarCodigo(e.target.value))}
                autoComplete="off"
                autoCapitalize="characters"
                required
              />
            </div>
            <button type="submit" disabled={carregando} className="w-full h-12 bg-[#103b34] text-white rounded-xl font-semibold hover:opacity-90 disabled:opacity-60">
              {carregando ? 'Validando...' : 'Continuar'}
            </button>
          </form>
        )}

        {etapa === 'dados' && (
          <form onSubmit={concluir} className="flex flex-col gap-4">
            <div>
              <label htmlFor="mot-email" className={rotulo}>E-mail cadastrado pela empresa</label>
              <input id="mot-email" type="email" className={campo} placeholder="seu@email.com"
                value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            </div>
            <div>
              <label htmlFor="mot-cpf" className={rotulo}>CPF</label>
              <input id="mot-cpf" inputMode="numeric" className={campo} placeholder="000.000.000-00"
                value={cpf} onChange={(e) => setCpf(formatarCpf(e.target.value))} autoComplete="off" required />
            </div>
            <div>
              <label htmlFor="mot-senha" className={rotulo}>Defina sua senha</label>
              <input id="mot-senha" type="password" className={campo} placeholder="Pelo menos 6 caracteres"
                value={senha} onChange={(e) => setSenha(e.target.value)} autoComplete="new-password" required />
            </div>
            <div>
              <label htmlFor="mot-senha2" className={rotulo}>Confirme a senha</label>
              <input id="mot-senha2" type="password" className={campo} placeholder="Repita a senha"
                value={confirmarSenha} onChange={(e) => setConfirmarSenha(e.target.value)} autoComplete="new-password" required />
            </div>
            <button type="submit" disabled={carregando} className="w-full h-12 bg-[#103b34] text-white rounded-xl font-semibold hover:opacity-90 disabled:opacity-60">
              {carregando ? 'Concluindo...' : 'Ativar meu acesso'}
            </button>
            <button type="button" onClick={() => { setEtapa('codigo'); setErro(''); }} className="text-sm text-gray-500 underline">
              Usar outro código
            </button>
          </form>
        )}

        {etapa === 'pronto' && (
          <div className="text-center">
            <CheckCircle className="text-green-600 mx-auto mb-4" size={48} />
            <p className="text-gray-600 mb-6">
              Seu acesso à empresa <strong>{empresaNome}</strong> está ativo. Entre com seu e-mail e a senha que você definiu.
            </p>
            <button onClick={() => navigate('/login')} className="w-full h-12 bg-[#103b34] text-white rounded-xl font-semibold hover:opacity-90">
              Ir para o login
            </button>
          </div>
        )}

        <p className="text-center text-sm text-gray-500 mt-6">
          Já tem acesso? <Link to="/login" className="text-[#103b34] font-medium underline">Entrar</Link>
        </p>
      </div>
    </div>
  );
};
