import React, { useState } from 'react';
import { Truck, Eye, EyeOff } from 'lucide-react';
import { Spinner } from './Spinner';
import type { TemaInterface } from '../theme/interfaceTheme';
import { TEMA_PADRAO } from '../theme/interfaceTheme';
import { exibirTelefone } from '../utils/telefone';

// Fonte ÚNICA do visual da página de login: a tela real (/login) e a
// pré-visualização em Configurações → Aparência renderizam ESTE componente,
// com os mesmos templates, tokens, medidas e escala. Antes a prévia era uma
// maquete separada (cores de template divergentes, card reduzido a 72%,
// título/subtítulo ausentes, logo sem escala) e nunca batia com o real.

export const LOGIN_TEMPLATES = [
  {
    id: 'classico', nome: 'Clássico', descricao: 'Card centralizado com sombra',
    cardWidth: 342, cardPosition: 'center', fontSize: 14, fontColor: '#333333',
    cardBackground: '#ffffff', cardShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
    cardBorder: 'none', cardBorderRadius: '1rem', buttonColor: '#185428',
  },
  {
    id: 'moderno', nome: 'Moderno', descricao: 'Card à esquerda, verde-petróleo da marca',
    cardWidth: 378, cardPosition: 'left', fontSize: 15, fontColor: '#1f2937',
    cardBackground: 'rgba(255,255,255,0.95)', cardShadow: '0 10px 40px rgba(0,0,0,0.15)',
    cardBorder: 'none', cardBorderRadius: '1.5rem', buttonColor: '#103b34',
  },
  {
    id: 'minimalista', nome: 'Minimalista', descricao: 'Limpo, sem sombra, fundo suave',
    cardWidth: 324, cardPosition: 'center', fontSize: 14, fontColor: '#4b5563',
    cardBackground: '#f9fafb', cardShadow: 'none',
    cardBorder: '1px solid #e5e7eb', cardBorderRadius: '0.75rem', buttonColor: '#185428',
  },
  {
    id: 'bold', nome: 'Bold', descricao: 'Card com borda grossa e destaque',
    cardWidth: 360, cardPosition: 'center', fontSize: 16, fontColor: '#111827',
    cardBackground: '#ffffff', cardShadow: '0 0 0 4px #185428',
    cardBorder: '2px solid #185428', cardBorderRadius: '1rem', buttonColor: '#185428',
  },
] as const;

export type LoginTemplate = (typeof LOGIN_TEMPLATES)[number];

export const templateLogin = (id: string): LoginTemplate =>
  LOGIN_TEMPLATES.find((t) => t.id === id) ?? LOGIN_TEMPLATES[0];

export interface AparenciaLogin {
  loginLogo: string | null;
  loginLogoScale: number;
  loginLogoY: number;
  loginLogoX?: number;
  loginBg: string | null;
  loginBgScale: number;
  loginBgY: number;
  loginTemplate: string;
  loginTitulo: string;
  loginSubtitulo: string;
  /** true = cores vêm da Edição da Interface; false = cores do template/campos. */
  loginUsarTema: boolean;
  footerText: string;
  contactPhone: string;
  contactEmail: string;
  footerColor: string;
  footerOpacity: number;
  footerFontSize: number;
  footerBold: boolean;
  footerFontFamily: string;
  footerWidth: number;
  inputBgColor: string;
  inputBorderColor: string;
  cardOpacity: number;
  cardOffsetX: number;
  cardOffsetY: number;
}

export const TITULO_LOGIN_PADRAO = 'Matopiba Log';
export const SUBTITULO_LOGIN_PADRAO = 'Operação sob controle';

export function getContrastTextColor(hexColor: string): string {
  const hex = hexColor.replace('#', '');
  if (hex.length < 6) return '#1f2937';
  const r = parseInt(hex.substring(0, 2), 16);
  const g = parseInt(hex.substring(2, 4), 16);
  const b = parseInt(hex.substring(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.5 ? '#1f2937' : '#ffffff';
}

export interface CoresLogin {
  fundo: string; card: string; texto: string; titulo: string; subtitulo: string;
  botao: string; botaoTexto: string; campoFundo: string; campoBorda: string; foco: string;
}

/** Resolve as cores efetivas do login (tema da interface ou template). */
export function resolverCoresLogin(config: AparenciaLogin, tema: TemaInterface = TEMA_PADRAO): CoresLogin {
  const tmpl = templateLogin(config.loginTemplate);
  if (config.loginUsarTema) {
    return {
      fundo: tema.fundo, card: tema.card, texto: tema.texto,
      titulo: tema.textoTitulo, subtitulo: tema.textoSuave,
      botao: tema.botao, botaoTexto: tema.botaoTexto,
      campoFundo: tema.campoFundo, campoBorda: tema.campoBorda, foco: tema.campoFoco,
    };
  }
  return {
    fundo: '#103b34', card: tmpl.cardBackground, texto: tmpl.fontColor,
    titulo: '#1c1a14', subtitulo: '#716855',
    botao: tmpl.buttonColor, botaoTexto: '#ffffff',
    campoFundo: config.inputBgColor, campoBorda: config.inputBorderColor, foco: '#2e7d32',
  };
}

export interface TelaLoginVisualProps {
  config: AparenciaLogin;
  tema?: TemaInterface;
  /** 'previa' = somente leitura, sem foco, para a pré-visualização fiel. */
  modo?: 'real' | 'previa';
  /** Dimensões do palco na prévia (viewport virtual); no real é 100vh. */
  larguraPalco?: number;
  alturaPalco?: number;
  carregandoConfig?: boolean;
  email?: string;
  senha?: string;
  onEmail?: (v: string) => void;
  onSenha?: (v: string) => void;
  onEntrar?: (e: React.FormEvent) => void;
  entrando?: boolean;
  onCriarConta?: () => void;
  onEsqueceuSenha?: () => void;
  onCodigoMotorista?: () => void;
  /** Avisos/erros entre o subtítulo e o formulário (só no login real). */
  children?: React.ReactNode;
}

export const TelaLoginVisual: React.FC<TelaLoginVisualProps> = ({
  config, tema = TEMA_PADRAO, modo = 'real', larguraPalco, alturaPalco,
  carregandoConfig = false, email = '', senha = '', onEmail, onSenha,
  onEntrar, entrando = false, onCriarConta, onEsqueceuSenha, onCodigoMotorista, children,
}) => {
  const [mostrarSenha, setMostrarSenha] = useState(false);
  const previa = modo === 'previa';
  const tmpl = templateLogin(config.loginTemplate);
  const cores = resolverCoresLogin(config, tema);
  const footerTextColor = getContrastTextColor(config.footerColor);
  const footerBgWithOpacity = config.footerColor + Math.round(config.footerOpacity * 2.55).toString(16).padStart(2, '0');
  const paddingHorizontal = Math.round(8 + (config.footerWidth - 20) * 52 / 80);
  const titulo = config.loginTitulo?.trim() || TITULO_LOGIN_PADRAO;
  const idEmail = previa ? 'previa-login-email' : 'login-email';
  const idSenha = previa ? 'previa-login-senha' : 'login-senha';

  const campoStyle: React.CSSProperties = {
    width: '100%', height: '44px', padding: '10px 14px',
    fontSize: `${tmpl.fontSize}px`, borderRadius: '10px',
    border: `2px solid ${cores.campoBorda}`, backgroundColor: cores.campoFundo,
    outline: 'none', boxSizing: 'border-box', color: cores.texto,
  };
  const rotuloStyle: React.CSSProperties = {
    display: 'block', fontSize: `${tmpl.fontSize}px`, fontWeight: 600,
    color: cores.texto, marginBottom: '6px',
  };

  return (
    <div
      data-testid={previa ? 'previa-login' : 'tela-login'}
      aria-hidden={previa || undefined}
      style={{
        position: 'relative',
        width: larguraPalco ? `${larguraPalco}px` : '100%',
        height: alturaPalco ? `${alturaPalco}px` : '100vh',
        minHeight: alturaPalco ? undefined : '100vh',
        display: 'flex', alignItems: 'center',
        justifyContent: tmpl.cardPosition === 'left' ? 'flex-start' : 'center',
        background: cores.fundo, overflow: 'hidden',
        padding: '16px', boxSizing: 'border-box',
        fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
      }}
    >
      <style>{`
        @keyframes fadeInLogin { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
        .login-card-visual { animation: fadeInLogin 0.2s ease-out; }
        .login-card-visual input:focus-visible, .login-card-visual button:focus-visible { outline: 3px solid ${cores.foco}; outline-offset: 2px; }
        @media (prefers-reduced-motion: reduce) { .login-card-visual { animation: none; } }
      `}</style>

      {/* Imagem de fundo com escala/posição — mesma camada no real e na prévia */}
      {config.loginBg && (
        <div aria-hidden="true" style={{
          position: 'absolute', inset: 0,
          background: `url(${config.loginBg}) center/cover no-repeat`,
          transform: `scale(${config.loginBgScale / 100}) translateY(${config.loginBgY}px)`,
          transformOrigin: 'center',
        }} />
      )}

      {carregandoConfig ? (
        <div
          role="status" aria-label="Carregando página de login"
          style={{ position: 'relative', width: '100%', maxWidth: '342px', minHeight: '360px', margin: '0 auto', backgroundColor: cores.card, borderRadius: '1rem', padding: '1.8rem', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '16px', color: cores.botao }}
        >
          <Spinner size={36} label="Carregando página de login" />
          <span style={{ fontSize: '14px', fontWeight: 600, color: cores.subtitulo }}>Carregando…</span>
          <span aria-hidden="true" style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <span style={{ height: '44px', borderRadius: '10px', backgroundColor: cores.campoBorda, opacity: 0.45 }} />
            <span style={{ height: '44px', borderRadius: '10px', backgroundColor: cores.campoBorda, opacity: 0.45 }} />
            <span style={{ height: '44px', borderRadius: '10px', backgroundColor: cores.botao, opacity: 0.25 }} />
          </span>
        </div>
      ) : (
        <div
          className="login-card-visual"
          data-testid="cartao-login"
          style={{
            position: 'relative',
            backgroundColor: `color-mix(in srgb, ${cores.card} ${config.cardOpacity}%, transparent)`,
            width: '100%', maxWidth: `${tmpl.cardWidth}px`,
            borderRadius: tmpl.cardBorderRadius, boxShadow: tmpl.cardShadow,
            border: tmpl.cardBorder, padding: '1.8rem', boxSizing: 'border-box',
            margin: tmpl.cardPosition === 'left' ? '0 auto 0 48px' : '0 auto',
            transform: `translate(${config.cardOffsetX}px, ${config.cardOffsetY}px)`,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: '18px' }}>
            {config.loginLogo ? (
              <img
                src={config.loginLogo} alt="Logo"
                style={{
                  transform: `translate(${config.loginLogoX ?? 0}px, ${config.loginLogoY}px) scale(${config.loginLogoScale / 100})`,
                  transformOrigin: 'center', maxWidth: '100%', maxHeight: '72px', objectFit: 'contain',
                }}
              />
            ) : (
              <div style={{ background: cores.botao, padding: '12px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Truck size={32} color={cores.botaoTexto} />
              </div>
            )}
          </div>

          <h1 style={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>{titulo}</h1>

          {children}

          <form
            onSubmit={previa ? (e) => e.preventDefault() : onEntrar}
            style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
          >
            <div>
              <label htmlFor={idEmail} style={rotuloStyle}>E-mail</label>
              <input
                id={idEmail} name="email" type="email" placeholder="seu@email.com" autoFocus={!previa}
                value={previa ? 'seu@email.com' : email}
                onChange={previa ? undefined : (e) => onEmail?.(e.target.value)}
                readOnly={previa} tabIndex={previa ? -1 : undefined}
                autoComplete="email" required={!previa} style={campoStyle}
              />
            </div>
            <div>
              <label htmlFor={idSenha} style={rotuloStyle}>Senha</label>
              <div style={{ position: 'relative' }}>
                <input
                  id={idSenha} name="password" type={mostrarSenha && !previa ? 'text' : 'password'} placeholder="Sua senha"
                  value={previa ? 'senha-exemplo' : senha}
                  onChange={previa ? undefined : (e) => onSenha?.(e.target.value)}
                  readOnly={previa} tabIndex={previa ? -1 : undefined}
                  autoComplete="current-password" required={!previa}
                  style={{ ...campoStyle, padding: '10px 44px 10px 14px' }}
                />
                <button
                  type="button" tabIndex={previa ? -1 : undefined}
                  onClick={previa ? undefined : () => setMostrarSenha(!mostrarSenha)}
                  style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: previa ? 'default' : 'pointer', color: cores.subtitulo, padding: '4px', display: 'flex', alignItems: 'center' }}
                  aria-label={mostrarSenha ? 'Ocultar senha' : 'Mostrar senha'}
                >
                  {mostrarSenha ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            <button
              type="submit" disabled={entrando || previa} tabIndex={previa ? -1 : undefined}
              style={{
                width: '100%', height: '44px', fontSize: `${tmpl.fontSize}px`, fontWeight: 600,
                background: entrando ? '#9ca3af' : cores.botao, color: cores.botaoTexto,
                border: 'none', borderRadius: '10px',
                cursor: entrando ? 'not-allowed' : previa ? 'default' : 'pointer',
                transition: 'background 0.2s', display: 'flex', alignItems: 'center',
                justifyContent: 'center', gap: '8px', opacity: previa ? 1 : undefined,
              }}
            >
              {entrando && <Spinner size={16} label="Entrando" />}
              {entrando ? 'Entrando...' : 'Entrar'}
            </button>

            <div style={{ display: 'flex', justifyContent: 'center', gap: '24px', marginTop: '4px' }}>
              <button
                type="button" tabIndex={previa ? -1 : undefined}
                onClick={previa ? undefined : onCriarConta}
                style={{ background: 'none', border: 'none', color: cores.botao, fontSize: `${tmpl.fontSize}px`, cursor: previa ? 'default' : 'pointer', padding: 0, textDecoration: 'underline', textUnderlineOffset: '3px' }}
              >
                Criar conta
              </button>
              <button
                type="button" tabIndex={previa ? -1 : undefined}
                onClick={previa ? undefined : onEsqueceuSenha}
                style={{ background: 'none', border: 'none', color: cores.botao, fontSize: `${tmpl.fontSize}px`, cursor: previa ? 'default' : 'pointer', padding: 0, textDecoration: 'underline', textUnderlineOffset: '3px' }}
              >
                Esqueceu a senha?
              </button>
            </div>

            <button
              type="button" tabIndex={previa ? -1 : undefined}
              onClick={previa ? undefined : onCodigoMotorista}
              style={{
                width: '100%', height: '44px', fontSize: `${tmpl.fontSize}px`, fontWeight: 600,
                background: 'transparent', color: cores.botao,
                border: `1.5px solid ${cores.botao}`, borderRadius: '10px',
                cursor: previa ? 'default' : 'pointer',
              }}
            >
              Sou motorista — tenho código da empresa
            </button>
          </form>
        </div>
      )}

      {(config.contactPhone || config.contactEmail || config.footerText) && (
        <div style={{
          position: previa ? 'absolute' : 'fixed', bottom: '16px', left: '50%',
          transform: 'translateX(-50%)', width: 'fit-content', maxWidth: '90%',
          background: footerBgWithOpacity, borderRadius: '8px',
          padding: `8px ${paddingHorizontal}px`, textAlign: 'center', zIndex: 50,
        }}>
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px',
            flexWrap: 'nowrap', fontSize: `${config.footerFontSize}px`,
            fontWeight: config.footerBold ? 'bold' : 'normal',
            fontFamily: config.footerFontFamily, color: footerTextColor,
          }}>
            {config.contactPhone && <span style={{ whiteSpace: 'nowrap' }}>{exibirTelefone(config.contactPhone, config.contactPhone)}</span>}
            {config.contactEmail && <span style={{ whiteSpace: 'nowrap' }}>{config.contactEmail}</span>}
            {config.footerText && <span style={{ whiteSpace: 'nowrap' }}>{config.footerText}</span>}
          </div>
        </div>
      )}
    </div>
  );
};
