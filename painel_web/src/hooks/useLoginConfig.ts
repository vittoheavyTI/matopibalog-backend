import { useState, useEffect } from 'react';
import api from '../api';
import { detectarDispositivo, type Dispositivo } from '../theme/interfaceTheme';

export interface LoginConfig {
  loginLogo: string | null;
  loginLogoScale: number;
  loginLogoY: number;
  loginLogoX: number;
  loginBg: string | null;
  loginBgScale: number;
  loginBgY: number;
  loginTemplate: string;
  footerText: string;
  contactPhone: string;
  contactEmail: string;
  // WhatsApp comercial/suporte (canal único). Vem do público via whatsapp_suporte.
  whatsappSuporte: string;
  footerColor: string;
  footerOpacity: number;
  footerFontSize: number;
  footerBold: boolean;
  footerFontFamily: string;
  footerWidth: number;
  footerHeight: number;
  inputBgColor: string;
  inputBorderColor: string;
  cardOpacity: number;
  loginTitulo: string;
  loginSubtitulo: string;
  loginUsarTema: boolean;
  cardOffsetX: number;
  cardOffsetY: number;
  // Configurações independentes por aparelho: o Computador é a base (campos
  // acima); Tablet/Celular guardam só as diferenças. O que não foi mexido no
  // aparelho menor é herdado da base. Imagens (logo/fundo) são globais — por
  // aparelho mudam escala/posição, não o arquivo.
  loginDispositivos: LoginDispositivos;
}

export type CampoLoginDispositivo = Exclude<keyof LoginConfig, 'loginDispositivos' | 'loginLogo' | 'loginBg' | 'whatsappSuporte'>;
export type LoginDispositivos = Partial<Record<'tablet' | 'celular', Partial<Pick<LoginConfig, CampoLoginDispositivo>>>>;

export const CAMPOS_LOGIN_DISPOSITIVO: CampoLoginDispositivo[] = [
  'loginLogoScale', 'loginLogoY', 'loginLogoX', 'loginBgScale', 'loginBgY',
  'loginTemplate', 'footerText', 'contactPhone', 'contactEmail', 'footerColor',
  'footerOpacity', 'footerFontSize', 'footerBold', 'footerFontFamily', 'footerWidth',
  'footerHeight', 'inputBgColor', 'inputBorderColor', 'cardOpacity',
  'loginTitulo', 'loginSubtitulo', 'loginUsarTema', 'cardOffsetX', 'cardOffsetY',
];

/** Só diferenças válidas (campos conhecidos, tipos primitivos). */
export function normalizarLoginDispositivos(bruto: unknown): LoginDispositivos {
  const saida: LoginDispositivos = {};
  if (!bruto || typeof bruto !== 'object') return saida;
  for (const aparelho of ['tablet', 'celular'] as const) {
    const dif = (bruto as Record<string, unknown>)[aparelho];
    if (!dif || typeof dif !== 'object') continue;
    const parcial: Record<string, unknown> = {};
    for (const campo of CAMPOS_LOGIN_DISPOSITIVO) {
      const valor = (dif as Record<string, unknown>)[campo];
      if (['string', 'number', 'boolean'].includes(typeof valor)) parcial[campo] = valor;
    }
    if (Object.keys(parcial).length > 0) saida[aparelho] = parcial as LoginDispositivos[typeof aparelho];
  }
  return saida;
}

/** Config que vale num aparelho: base do Computador + diferenças dele. */
export function configLoginEfetiva<T extends LoginConfig>(config: T, dispositivo: Dispositivo): T {
  if (dispositivo === 'desktop') return config;
  return { ...config, ...(config.loginDispositivos?.[dispositivo] ?? {}) };
}

// Prefixo padronizado — matopibalog_
const PREFIX = 'matopibalog_';
const WHATSAPP_COMERCIAL_PADRAO = '5577998539572';

// Migração automática: move chaves choferlog_ para matopibalog_ (roda uma vez)
function migrateKeys() {
  const migrated = localStorage.getItem('matopibalog_migrated');
  if (migrated) return;
  const oldKeys: Record<string, string> = {
    'choferlog_login_logo': 'matopibalog_login_logo',
    'choferlog_login_logo_scale': 'matopibalog_login_logo_scale',
    'choferlog_login_logo_y': 'matopibalog_login_logo_y',
    'choferlog_login_bg': 'matopibalog_login_bg',
    'choferlog_login_bg_scale': 'matopibalog_login_bg_scale',
    'choferlog_login_bg_y': 'matopibalog_login_bg_y',
    'choferlog_login_template': 'matopibalog_login_template',
    'choferlog_login_footer': 'matopibalog_login_footer',
    'choferlog_contact_phone': 'matopibalog_contact_phone',
    'choferlog_contact_email': 'matopibalog_contact_email',
    'choferlog_footer_color': 'matopibalog_footer_color',
    'choferlog_footer_opacity': 'matopibalog_footer_opacity',
    'choferlog_footer_font_size': 'matopibalog_footer_font_size',
    'choferlog_footer_bold': 'matopibalog_footer_bold',
    'choferlog_footer_font_family': 'matopibalog_footer_font_family',
    'choferlog_footer_width': 'matopibalog_footer_width',
    'choferlog_footer_height': 'matopibalog_footer_height',
    'choferlog_input_bg': 'matopibalog_input_bg',
    'choferlog_input_border': 'matopibalog_input_border',
    'choferlog_company': 'matopibalog_company',
    'choferlog_printers': 'matopibalog_printers',
  };
  for (const [oldKey, newKey] of Object.entries(oldKeys)) {
    const val = localStorage.getItem(oldKey);
    if (val !== null) {
      localStorage.setItem(newKey, val);
      localStorage.removeItem(oldKey);
    }
  }
  localStorage.setItem('matopibalog_migrated', 'true');
}

function lerDispositivosLS(): LoginDispositivos {
  try {
    const bruto = localStorage.getItem(`${PREFIX}login_dispositivos`);
    return bruto ? normalizarLoginDispositivos(JSON.parse(bruto)) : {};
  } catch { return {}; }
}

/** Base do Computador + diferenças salvas (sem aplicar o aparelho atual). */
export function readBaseFromLS(): LoginConfig {
  migrateKeys();
  return {
    loginLogo: localStorage.getItem(`${PREFIX}login_logo`) || null,
    loginLogoScale: Number(localStorage.getItem(`${PREFIX}login_logo_scale`)) || 100,
    loginLogoY: Number(localStorage.getItem(`${PREFIX}login_logo_y`)) || 0,
    loginLogoX: Number(localStorage.getItem(`${PREFIX}login_logo_x`)) || 0,
    loginBg: localStorage.getItem(`${PREFIX}login_bg`) || null,
    loginBgScale: Number(localStorage.getItem(`${PREFIX}login_bg_scale`)) || 100,
    loginBgY: Number(localStorage.getItem(`${PREFIX}login_bg_y`)) || 0,
    loginTemplate: localStorage.getItem(`${PREFIX}login_template`) || 'classico',
    footerText: localStorage.getItem(`${PREFIX}login_footer`) || '',
    contactPhone: localStorage.getItem(`${PREFIX}contact_phone`) || '',
    contactEmail: localStorage.getItem(`${PREFIX}contact_email`) || '',
    whatsappSuporte: localStorage.getItem(`${PREFIX}whatsapp_suporte`) || WHATSAPP_COMERCIAL_PADRAO,
    footerColor: localStorage.getItem(`${PREFIX}footer_color`) || '#ffffff',
    footerOpacity: Number(localStorage.getItem(`${PREFIX}footer_opacity`)) || 70,
    footerFontSize: Number(localStorage.getItem(`${PREFIX}footer_font_size`)) || 14,
    footerBold: localStorage.getItem(`${PREFIX}footer_bold`) === 'true',
    footerFontFamily: localStorage.getItem(`${PREFIX}footer_font_family`) || 'Arial',
    footerWidth: Number(localStorage.getItem(`${PREFIX}footer_width`)) || 80,
    footerHeight: Number(localStorage.getItem(`${PREFIX}footer_height`)) || 60,
    inputBgColor: localStorage.getItem(`${PREFIX}input_bg`) || '#ffffff',
    inputBorderColor: localStorage.getItem(`${PREFIX}input_border`) || '#e5e7eb',
    cardOpacity: Number(localStorage.getItem(`${PREFIX}card_opacity`)) || 100,
    loginTitulo: localStorage.getItem(`${PREFIX}login_titulo`) || 'Matopiba Log',
    loginSubtitulo: localStorage.getItem(`${PREFIX}login_subtitulo`) || 'Operação sob controle',
    // Padrão: cores da Edição da Interface (relação pedida por Jordão).
    loginUsarTema: localStorage.getItem(`${PREFIX}login_usar_tema`) !== 'false',
    cardOffsetX: Number(localStorage.getItem(`${PREFIX}card_offset_x`)) || 0,
    cardOffsetY: Number(localStorage.getItem(`${PREFIX}card_offset_y`)) || 0,
    loginDispositivos: lerDispositivosLS(),
  };
}

/** Config efetiva do aparelho atual (o que a tela de login mostra). */
export function readFromLS(dispositivo: Dispositivo = detectarDispositivo()): LoginConfig {
  return configLoginEfetiva(readBaseFromLS(), dispositivo);
}

export function writeToLS(data: Record<string, unknown>) {
  const map: Record<string, string> = {
    loginLogo: `${PREFIX}login_logo`,
    loginLogoScale: `${PREFIX}login_logo_scale`,
    loginLogoY: `${PREFIX}login_logo_y`,
    loginLogoX: `${PREFIX}login_logo_x`,
    loginBg: `${PREFIX}login_bg`,
    loginBgScale: `${PREFIX}login_bg_scale`,
    loginBgY: `${PREFIX}login_bg_y`,
    loginTemplate: `${PREFIX}login_template`,
    footerText: `${PREFIX}login_footer`,
    contactPhone: `${PREFIX}contact_phone`,
    contactEmail: `${PREFIX}contact_email`,
    // Chave vinda do público em snake_case (whatsapp_suporte), igual ao backend.
    whatsapp_suporte: `${PREFIX}whatsapp_suporte`,
    footerColor: `${PREFIX}footer_color`,
    footerOpacity: `${PREFIX}footer_opacity`,
    footerFontSize: `${PREFIX}footer_font_size`,
    footerBold: `${PREFIX}footer_bold`,
    footerFontFamily: `${PREFIX}footer_font_family`,
    footerWidth: `${PREFIX}footer_width`,
    footerHeight: `${PREFIX}footer_height`,
    inputBgColor: `${PREFIX}input_bg`,
    inputBorderColor: `${PREFIX}input_border`,
    cardOpacity: `${PREFIX}card_opacity`,
    loginTitulo: `${PREFIX}login_titulo`,
    loginSubtitulo: `${PREFIX}login_subtitulo`,
    loginUsarTema: `${PREFIX}login_usar_tema`,
    cardOffsetX: `${PREFIX}card_offset_x`,
    cardOffsetY: `${PREFIX}card_offset_y`,
  };
  for (const [key, lsKey] of Object.entries(map)) {
    if (data[key] !== undefined && data[key] !== null) {
      localStorage.setItem(lsKey, String(data[key]));
    }
  }
  if (data.loginDispositivos !== undefined && data.loginDispositivos !== null) {
    localStorage.setItem(`${PREFIX}login_dispositivos`,
      JSON.stringify(normalizarLoginDispositivos(data.loginDispositivos)));
  }
  if (data.company) localStorage.setItem(`${PREFIX}company`, JSON.stringify(data.company));
  if (data.printers) localStorage.setItem(`${PREFIX}printers`, JSON.stringify(data.printers));

  // Dispara evento customizado para que componentes na mesma aba reajam
  window.dispatchEvent(new CustomEvent('matopibalog:config-changed'));
}

export interface LoginConfigResult extends LoginConfig {
  configLoading: boolean;
}

// Há configuração em cache? Com cache, o card renderiza IMEDIATAMENTE dele e o
// servidor atualiza em segundo plano — sem skeleton/rodinha a cada montagem
// (era o card branco com spinner após o login). Skeleton só no 1º acesso.
export function temCacheLoginConfig(): boolean {
  try {
    migrateKeys();
    return ['login_template', 'login_logo', 'login_bg', 'login_footer', 'contact_email']
      .some((k) => localStorage.getItem(`${PREFIX}${k}`) !== null);
  } catch { return false; }
}

export function useLoginConfig(): LoginConfigResult {
  const [config, setConfig] = useState<LoginConfig>(readFromLS);
  const [configLoading, setConfigLoading] = useState(() => !temCacheLoginConfig());

  // Reage a mudanças na mesma aba (evento customizado)
  useEffect(() => {
    const handleChange = () => setConfig(readFromLS());
    window.addEventListener('matopibalog:config-changed', handleChange);
    return () => window.removeEventListener('matopibalog:config-changed', handleChange);
  }, []);

  // Cruzar a faixa de aparelho troca a config efetiva do login.
  useEffect(() => {
    let atual = detectarDispositivo();
    const aoRedimensionar = () => {
      const proximo = detectarDispositivo();
      if (proximo !== atual) { atual = proximo; setConfig(readFromLS(proximo)); }
    };
    window.addEventListener('resize', aoRedimensionar);
    return () => window.removeEventListener('resize', aoRedimensionar);
  }, []);

  // Reage a mudanças em outras abas (evento nativo do browser)
  useEffect(() => {
    const handleStorageEvent = (e: StorageEvent) => {
      if (e.key?.startsWith(PREFIX)) {
        setConfig(readFromLS());
      }
    };
    window.addEventListener('storage', handleStorageEvent);
    return () => window.removeEventListener('storage', handleStorageEvent);
  }, []);

  // Busca configurações do servidor na montagem, com TTL: config visual do
  // login muda raramente; com cache fresco (<5 min) nem chama a rede — a tela
  // pinta do localStorage e a rajada de entrada perde uma requisição. Sem
  // cache ou com cache velho, busca e carimba o horário.
  useEffect(() => {
    const CHAVE_TTL = `${PREFIX}login_config_fetched_at`;
    try {
      const fetchedAt = Number(localStorage.getItem(CHAVE_TTL)) || 0;
      if (temCacheLoginConfig() && Date.now() - fetchedAt < 5 * 60_000) {
        setConfigLoading(false);
        return;
      }
    } catch { /* sem localStorage: busca normalmente */ }
    api.get('/configuracoes/public')
      .then((response) => {
        const data = response.data;
        if (data && Object.keys(data).length > 0) {
          writeToLS(data);
          try { localStorage.setItem(CHAVE_TTL, String(Date.now())); } catch { /* ignore */ }
          setConfig(readFromLS());
        }
      })
      .catch(() => {})
      .finally(() => setConfigLoading(false));
  }, []);

  return { ...config, configLoading };
}
