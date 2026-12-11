import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useLoginConfig } from '../hooks/useLoginConfig';
import api from '../api';
import { consumirMotivoSessao } from '../utils/sessionReason';
import { mensagemErro } from '../utils/mensagemErro';
import { Truck, Eye, EyeOff } from 'lucide-react';
import { Spinner } from '../components/Spinner';

const LOGIN_TEMPLATES = [
  {
    id: 'classico',
    nome: 'Clássico',
    descricao: 'Card centralizado com sombra',
    cardWidth: 380,
    cardPosition: 'center',
    fontSize: 14,
    fontColor: '#333333',
    cardBackground: '#ffffff',
    cardShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
    cardBorder: 'none',
    cardBorderRadius: '1rem',
    buttonColor: '#185428',
  },
  {
    id: 'moderno',
    nome: 'Moderno',
    descricao: 'Card à esquerda, verde-petróleo da marca',
    cardWidth: 420,
    cardPosition: 'left',
    fontSize: 15,
    fontColor: '#1f2937',
    cardBackground: 'rgba(255,255,255,0.95)',
    cardShadow: '0 10px 40px rgba(0,0,0,0.15)',
    cardBorder: 'none',
    cardBorderRadius: '1.5rem',
    buttonColor: '#103b34',
  },
  {
    id: 'minimalista',
    nome: 'Minimalista',
    descricao: 'Limpo, sem sombra, fundo suave',
    cardWidth: 360,
    cardPosition: 'center',
    fontSize: 14,
    fontColor: '#4b5563',
    cardBackground: '#f9fafb',
    cardShadow: 'none',
    cardBorder: '1px solid #e5e7eb',
    cardBorderRadius: '0.75rem',
    buttonColor: '#185428',
  },
  {
    id: 'bold',
    nome: 'Bold',
    descricao: 'Card com borda grossa e destaque',
    cardWidth: 400,
    cardPosition: 'center',
    fontSize: 16,
    fontColor: '#111827',
    cardBackground: '#ffffff',
    cardShadow: '0 0 0 4px #185428',
    cardBorder: '2px solid #185428',
    cardBorderRadius: '1rem',
    buttonColor: '#185428',
  },
];

// Calcula se o texto deve ser branco ou escuro com base na cor de fundo
function getContrastTextColor(hexColor: string): string {
  const hex = hexColor.replace('#', '');
  const r = parseInt(hex.substring(0, 2), 16);
  const g = parseInt(hex.substring(2, 4), 16);
  const b = parseInt(hex.substring(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.5 ? '#1f2937' : '#ffffff';
}

export const Login: React.FC = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loadingLocal, setLoadingLocal] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // Mensagem exibida quando a sessão anterior foi encerrada (inatividade, expiração
  // ou token inválido). Motivo lido de sessionStorage via consumirMotivoSessao().
  const [sessionNotice, setSessionNotice] = useState('');
  // Login barrado por e-mail não confirmado (backend responde 403 { naoConfirmado }).
  // Nesse caso oferecemos o reenvio do link de confirmação — não é senha errada.
  const [naoConfirmado, setNaoConfirmado] = useState(false);
  const [reenviando, setReenviando] = useState(false);
  const [reenvioMsg, setReenvioMsg] = useState('');

  // Modal esqueceu a senha
  const [showForgotModal, setShowForgotModal] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotMessage, setForgotMessage] = useState('');
  const [forgotError, setForgotError] = useState('');

  const navigate = useNavigate();
  const { user, login, sessionValidationUnavailable, revalidarSessao, logout } = useAuth();
  const { configLoading, ...config } = useLoginConfig();

  const tmpl = LOGIN_TEMPLATES.find(t => t.id === config.loginTemplate) || LOGIN_TEMPLATES[0];
  const footerTextColor = getContrastTextColor(config.footerColor);
  const footerBgWithOpacity = config.footerColor + Math.round(config.footerOpacity * 2.55).toString(16).padStart(2, '0');
  const paddingHorizontal = Math.round(8 + (config.footerWidth - 20) * 52 / 80);

  useEffect(() => {
    if (!showForgotModal) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowForgotModal(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showForgotModal]);

  useEffect(() => {
    if (user) {
      navigate('/');
    }
  }, [user, navigate]);

  // Lê (e limpa) o motivo do encerramento da sessão anterior para avisar o usuário.
  // Consumo único: removido ao ler, então não reaparece após refresh.
  // 'manual' (ou ausência) não exibe alerta.
  useEffect(() => {
    const motivo = consumirMotivoSessao();
    if (motivo === 'idle') {
      setSessionNotice('Sua sessão foi encerrada por inatividade.');
    } else if (motivo === 'expired') {
      setSessionNotice('Sua sessão expirou. Entre novamente.');
    } else if (motivo === 'invalid') {
      setSessionNotice('Não foi possível validar sua sessão. Entre novamente.');
    }
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoadingLocal(true);
    setError('');
    setNaoConfirmado(false);
    setReenvioMsg('');
    try {
      // Pré-carrega o chunk do Dashboard em paralelo ao POST: ao navegar, a
      // página já está pronta, sem skeleton intermediário.
      void import('./Dashboard').catch(() => {});
      const response = await api.post('/auth/login', { email, senha: password });
      const { token } = response.data;
      // Save token for future requests (Bearer)
      try { localStorage.setItem('auth_token', token); } catch (e) {}
      const hydrated = await login();
      if (hydrated) {
        navigate('/');
      } else {
        setError('Sessão iniciada, mas a validação de autoridade está indisponível no momento. Tente novamente.');
      }
    } catch (err: any) {
      // 403 { naoConfirmado } = e-mail ainda não confirmado (não é senha errada):
      // orientamos a confirmar e oferecemos o reenvio, sem tratar como credencial.
      if (err.response?.status === 403 && err.response?.data?.naoConfirmado) {
        setNaoConfirmado(true);
        setError(err.response.data.message || 'Confirme seu e-mail antes de entrar.');
      } else {
        setError(mensagemErro(err, 'Não foi possível entrar. Verifique e-mail e senha.'));
      }
    } finally {
      setLoadingLocal(false);
    }
  };

  // Reenvia o e-mail de confirmação para o e-mail digitado no login. Resposta
  // genérica do backend (não revela se o e-mail existe); aqui só damos o feedback.
  const handleReenviarConfirmacao = async () => {
    if (!email.trim()) return;
    setReenviando(true);
    setReenvioMsg('');
    try {
      await api.post('/auth/reenviar-confirmacao', { email });
      setReenvioMsg('Se houver um cadastro pendente, reenviamos o link de confirmação.');
    } catch {
      setReenvioMsg('Não foi possível reenviar agora. Tente novamente em instantes.');
    } finally {
      setReenviando(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotEmail.trim()) return;
    setForgotLoading(true);
    setForgotError('');
    setForgotMessage('');
    try {
      await api.post('/auth/esqueceu-senha', { email: forgotEmail });
      setForgotMessage('Se este e-mail estiver cadastrado, você receberá as instruções em breve.');
    } catch (err: any) {
      const detalhe = err.response?.data?.detalhe;
      const base = 'Erro ao enviar. Tente novamente.';
      setForgotError(detalhe ? `${base} (${detalhe})` : base);
    } finally {
      setForgotLoading(false);
    }
  };

  const cardMargin = tmpl.cardPosition === 'left'
    ? '0 auto 0 48px'
    : '0 auto';

  return (
    <>
      <style>{`
        @keyframes fadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
        .login-card { animation: fadeIn 0.2s ease-out; }
        .modal-overlay { animation: fadeIn 0.15s ease-out; }
        .login-card input:focus-visible, .login-card button:focus-visible { outline: 3px solid #2e7d32; outline-offset: 2px; }
        @media (prefers-reduced-motion: reduce) { .login-card, .modal-overlay { animation: none; } }
      `}</style>

      <div style={{
        minHeight: '100vh',
        height: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: tmpl.cardPosition === 'left' ? 'flex-start' : 'center',
        background: config.loginBg ? `url(${config.loginBg}) center/cover no-repeat` : '#103b34',
        overflow: 'hidden',
        padding: '16px',
        boxSizing: 'border-box',
      }}>
        {configLoading ? (
          <div
            role="status"
            aria-label="Carregando página de login"
            style={{ width: '100%', maxWidth: '380px', minHeight: '400px', margin: '0 auto', backgroundColor: '#ffffff', borderRadius: '1rem', padding: '2rem', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '16px', color: '#185428' }}
          >
            <Spinner size={36} label="Carregando página de login" />
            <span style={{ fontSize: '14px', fontWeight: 600, color: '#57503f' }}>Carregando…</span>
            <span aria-hidden="true" style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <span style={{ height: '44px', borderRadius: '10px', backgroundColor: '#ede9df' }} />
              <span style={{ height: '44px', borderRadius: '10px', backgroundColor: '#ede9df' }} />
              <span style={{ height: '48px', borderRadius: '10px', backgroundColor: '#d9ecd9' }} />
            </span>
          </div>
        ) : (
          <div className="login-card" style={{
            backgroundColor: `color-mix(in srgb, ${tmpl.cardBackground} ${config.cardOpacity}%, transparent)`,
            width: '100%',
            maxWidth: `${tmpl.cardWidth}px`,
            borderRadius: tmpl.cardBorderRadius,
            boxShadow: tmpl.cardShadow,
            border: tmpl.cardBorder,
            padding: '2rem',
            boxSizing: 'border-box',
            margin: cardMargin,
          }}>
            {/* Logo */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: '24px' }}>
              {config.loginLogo ? (
                <img
                  src={config.loginLogo}
                  alt="Logo"
                  style={{
                    transform: `scale(${config.loginLogoScale / 100}) translateY(${config.loginLogoY}px)`,
                    transformOrigin: 'center',
                    maxWidth: '100%',
                    maxHeight: '80px',
                    objectFit: 'contain',
                  }}
                />
              ) : (
                <div style={{ background: tmpl.buttonColor, padding: '12px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Truck size={32} color="#ffffff" />
                </div>
              )}
            </div>

            <div style={{ textAlign: 'center', marginBottom: '20px' }}>
              <h1 style={{ fontSize: '22px', fontWeight: 800, color: '#1c1a14', margin: 0 }}>Matopiba Log</h1>
              <p style={{ fontSize: '13px', color: '#716855', margin: '4px 0 0' }}>Operação sob controle</p>
            </div>

            {/* Aviso de sessão expirada por inatividade */}
            {sessionNotice && (
              <div style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a', padding: '12px', borderRadius: '8px', fontSize: '14px', textAlign: 'center', marginBottom: '16px' }}>
                {sessionNotice}
              </div>
            )}

            {/* Aviso de validação de sessão indisponível */}
            {sessionValidationUnavailable && (
              <div
                data-testid="login-session-unavailable"
                style={{
                  background: '#fffbeb',
                  color: '#92400e',
                  border: '1px solid #fde68a',
                  padding: '12px',
                  borderRadius: '8px',
                  fontSize: '14px',
                  textAlign: 'center',
                  marginBottom: '16px',
                }}
              >
                <p style={{ fontWeight: 600, margin: '0 0 6px' }}>Validação de sessão indisponível</p>
                <p style={{ margin: '0 0 10px', fontSize: '13px' }}>
                  Não foi possível validar sua autoridade junto ao servidor.
                </p>
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'center' }}>
                  <button
                    type="button"
                    onClick={() => revalidarSessao()}
                    style={{
                      padding: '6px 12px',
                      background: '#d97706',
                      color: '#fff',
                      border: 'none',
                      borderRadius: '6px',
                      fontSize: '13px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Tentar novamente
                  </button>
                  <button
                    type="button"
                    onClick={() => logout('manual')}
                    style={{
                      padding: '6px 12px',
                      background: '#e5e7eb',
                      color: '#374151',
                      border: 'none',
                      borderRadius: '6px',
                      fontSize: '13px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Limpar credencial
                  </button>
                </div>
              </div>
            )}

            {/* Erro */}
            {error && (
              <div role="alert" style={{ background: '#fef2f2', color: '#dc2626', padding: '12px', borderRadius: '8px', fontSize: '14px', textAlign: 'center', marginBottom: '16px' }}>
                {error}
              </div>
            )}

            {/* E-mail não confirmado: oferece o reenvio do link de confirmação */}
            {naoConfirmado && (
              <div style={{ background: '#eff6ff', color: '#1e40af', border: '1px solid #bfdbfe', padding: '12px', borderRadius: '8px', fontSize: '14px', marginBottom: '16px' }}>
                <p style={{ margin: '0 0 8px' }}>
                  Confirme seu e-mail antes de entrar. Não recebeu o link?
                </p>
                {reenvioMsg && <p style={{ margin: '0 0 8px', color: '#1d4ed8' }}>{reenvioMsg}</p>}
                <button
                  type="button"
                  onClick={handleReenviarConfirmacao}
                  disabled={reenviando}
                  style={{ width: '100%', height: '40px', background: reenviando ? '#9ca3af' : '#2563eb', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 600, fontSize: '14px', cursor: reenviando ? 'not-allowed' : 'pointer' }}
                >
                  {reenviando ? 'Reenviando...' : 'Reenviar confirmação'}
                </button>
              </div>
            )}

            {/* Formulário */}
            <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label htmlFor="login-email" style={{ display: 'block', fontSize: `${tmpl.fontSize}px`, fontWeight: '600', color: tmpl.fontColor, marginBottom: '6px' }}>
                  E-mail
                </label>
                <input
                  id="login-email" type="email" placeholder="seu@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="email"
                  required
                  style={{
                    width: '100%',
                    height: '48px',
                    padding: '12px 16px',
                    fontSize: `${tmpl.fontSize}px`,
                    borderRadius: '10px',
                    border: `2px solid ${config.inputBorderColor}`,
                    backgroundColor: config.inputBgColor,
                    outline: 'none',
                    boxSizing: 'border-box',
                    color: tmpl.fontColor,
                  }}
                />
              </div>

              <div>
                <label htmlFor="login-senha" style={{ display: 'block', fontSize: `${tmpl.fontSize}px`, fontWeight: '600', color: tmpl.fontColor, marginBottom: '6px' }}>
                  Senha
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    id="login-senha" type={showPassword ? 'text' : 'password'} placeholder="Sua senha"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    required
                    style={{
                      width: '100%',
                      height: '48px',
                      padding: '12px 48px 12px 16px',
                      fontSize: `${tmpl.fontSize}px`,
                      borderRadius: '10px',
                      border: `2px solid ${config.inputBorderColor}`,
                      backgroundColor: config.inputBgColor,
                      outline: 'none',
                      boxSizing: 'border-box',
                      color: tmpl.fontColor,
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', padding: '4px', display: 'flex', alignItems: 'center' }}
                    aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loadingLocal}
                style={{
                  width: '100%',
                  height: '48px',
                  fontSize: `${tmpl.fontSize}px`,
                  fontWeight: '600',
                  background: loadingLocal ? '#9ca3af' : tmpl.buttonColor,
                  color: 'white',
                  border: 'none',
                  borderRadius: '10px',
                  cursor: loadingLocal ? 'not-allowed' : 'pointer',
                  transition: 'background 0.2s',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                }}
              >
                {loadingLocal && <Spinner size={16} label="Entrando" />}
                {loadingLocal ? 'Entrando...' : 'Entrar'}
              </button>

              <div style={{ display: 'flex', justifyContent: 'center', gap: '24px', marginTop: '4px' }}>
                <button
                  type="button"
                  onClick={() => navigate('/cadastro')}
                  style={{ background: 'none', border: 'none', color: tmpl.buttonColor, fontSize: `${tmpl.fontSize}px`, cursor: 'pointer', padding: 0, textDecoration: 'underline', textUnderlineOffset: '3px' }}
                >
                  Criar conta
                </button>
                <button
                  type="button"
                  onClick={() => { setShowForgotModal(true); setForgotEmail(email); setForgotMessage(''); setForgotError(''); }}
                  style={{ background: 'none', border: 'none', color: tmpl.buttonColor, fontSize: `${tmpl.fontSize}px`, cursor: 'pointer', padding: 0, textDecoration: 'underline', textUnderlineOffset: '3px' }}
                >
                  Esqueceu a senha?
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Rodapé */}
        {(config.contactPhone || config.contactEmail || config.footerText) && (
          <div style={{
            position: 'fixed',
            bottom: '16px',
            left: '50%',
            transform: 'translateX(-50%)',
            width: 'fit-content',
            maxWidth: '90vw',
            background: footerBgWithOpacity,
            borderRadius: '8px',
            padding: `8px ${paddingHorizontal}px`,
            textAlign: 'center',
            zIndex: 50,
          }}>
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              flexWrap: 'nowrap',
              fontSize: `${config.footerFontSize}px`,
              fontWeight: config.footerBold ? 'bold' : 'normal',
              fontFamily: config.footerFontFamily,
              color: footerTextColor,
            }}>
              {config.contactPhone && <span style={{ whiteSpace: 'nowrap' }}>{config.contactPhone}</span>}
              {config.contactEmail && <span style={{ whiteSpace: 'nowrap' }}>{config.contactEmail}</span>}
              {config.footerText && <span style={{ whiteSpace: 'nowrap' }}>{config.footerText}</span>}
            </div>
          </div>
        )}
      </div>

      {/* Modal — Esqueceu a senha */}
      {showForgotModal && (
        <div
          className="modal-overlay"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setShowForgotModal(false); }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}
        >
          <div style={{ background: '#ffffff', borderRadius: '16px', width: '100%', maxWidth: '400px', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.3)' }}>
            <div style={{ padding: '20px 24px', borderBottom: '1px solid #f3f4f6' }}>
              <h2 style={{ fontSize: '18px', fontWeight: '700', color: '#111827', margin: 0 }}>Recuperar senha</h2>
              <p style={{ fontSize: '13px', color: '#6b7280', margin: '4px 0 0' }}>Digite seu e-mail para receber as instruções.</p>
            </div>

            <form onSubmit={handleForgotPassword} style={{ padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {forgotMessage && (
                <div style={{ background: '#f0fdf4', color: '#16a34a', padding: '10px 14px', borderRadius: '8px', fontSize: '13px' }}>
                  {forgotMessage}
                </div>
              )}
              {forgotError && (
                <div style={{ background: '#fef2f2', color: '#dc2626', padding: '10px 14px', borderRadius: '8px', fontSize: '13px' }}>
                  {forgotError}
                </div>
              )}
              {!forgotMessage && (
                <>
                  <input
                    type="email"
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    placeholder="seu@email.com"
                    required
                    style={{ width: '100%', height: '44px', padding: '10px 14px', fontSize: '14px', borderRadius: '10px', border: '2px solid #ddd6c6', outline: 'none', boxSizing: 'border-box' }}
                  />
                  <button
                    type="submit"
                    disabled={forgotLoading}
                    style={{ width: '100%', height: '44px', background: forgotLoading ? '#9ca3af' : '#185428', color: '#fff', border: 'none', borderRadius: '10px', fontWeight: '600', fontSize: '14px', cursor: forgotLoading ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
                  >
                    {forgotLoading && <Spinner size={16} label="Enviando" />}
                    {forgotLoading ? 'Enviando...' : 'Enviar instruções'}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setShowForgotModal(false)}
                style={{ background: 'none', border: 'none', color: '#6b7280', fontSize: '13px', cursor: 'pointer', padding: '4px 0', textAlign: 'center' }}
              >
                {forgotMessage ? 'Fechar' : 'Cancelar'}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
};
