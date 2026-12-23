import React, { useState, useEffect, useRef } from 'react';
import {
  Building2, Save, Check, Image,
  Palette, X, Upload, Trash2, Move, Settings, FileText, UserCircle, Network, Plug, ShieldCheck, Monitor, Tablet, Smartphone 
} from 'lucide-react';
import { useLocation, useNavigate, Link } from 'react-router-dom';
import { maskPhone, maskCNPJ, maskCEP } from '../utils/masks';
import { PLACEHOLDER_TELEFONE, digitosTelefone, formatPhone } from '../utils/telefone';
import api from '../api';
import {
  writeToLS, normalizarLoginDispositivos,
  type LoginDispositivos, type CampoLoginDispositivo,
} from '../hooks/useLoginConfig';
import { useAuth } from '../contexts/AuthContext';
import { BotaoCopiarCodigo } from '../components/BotaoCopiarCodigo';
import { CampoLocalAutocomplete } from '../components/CampoLocalAutocomplete';
import { usePortalGovernanca } from '../hooks/usePortalGovernanca';
import { LOGIN_TEMPLATES, TelaLoginVisual, TITULO_LOGIN_PADRAO, SUBTITULO_LOGIN_PADRAO } from '../components/LoginVisual';
import { carregarTema, DISPOSITIVOS, type Dispositivo } from '../theme/interfaceTheme';
import { PerfisPermissoes } from './PerfisPermissoes';
import { empresaDoDeepLink } from '../utils/empresaDeepLink';

const PREFIX = 'matopibalog_';

// Logomarca da EMPRESA (per-tenant): cache dedicado que os relatórios/Sidebar
// preferem sobre a logo global do sistema.
const EMPRESA_LOGO_KEY = 'matopibalog_empresa_logo';
const LOGO_TIPOS_ACEITOS = ['image/png', 'image/jpeg', 'image/webp'];
const LOGO_MAX_BYTES = 1024 * 1024; // 1 MB

// Notifica o Sidebar (e outras telas) que a logomarca da empresa mudou — sync sem reload.
function notificarLogoEmpresa() {
  try { window.dispatchEvent(new Event('matopibalog:empresa-logo')); } catch { /* ignore */ }
}


interface CompanyData {
  nome: string; cnpj: string; endereco: string; cep: string;
  complemento: string; pontoReferencia: string; cidade: string;
  estado: string; telefone: string; email: string;
  exige_aprovacao_gestor_frete?: boolean;
}




// Pré-visualização de UM setor da Aparência, ao lado dos controles dele e
// rolando junto com a página (sem painel fixo). Mesmo componente do login
// real, em viewport virtual por dispositivo, escalado para a coluna.
function PreviaSetorLogin({ rotulo, config, tema, viewport }: {
  rotulo: string; config: any; tema: any; viewport: { largura: number; altura: number };
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [largura, setLargura] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(() => setLargura(el.clientWidth));
    obs.observe(el); setLargura(el.clientWidth);
    return () => obs.disconnect();
  }, []);
  const escala = largura > 0 ? largura / viewport.largura : 0;
  return (
    <div className="min-w-0" aria-label={`Pré-visualização: ${rotulo}`}>
      <p className="mb-1.5 text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>
        Pré-visualização — {rotulo}
      </p>
      <div ref={ref} className="w-full overflow-hidden rounded-xl border"
        style={{ borderColor: 'var(--tema-card-borda, #ddd6c6)', height: escala > 0 ? `${Math.round(viewport.altura * escala)}px` : '320px' }}>
        {escala > 0 && (
          <div style={{ transform: `scale(${escala})`, transformOrigin: 'top left', width: `${viewport.largura}px`, height: `${viewport.altura}px` }}>
            <TelaLoginVisual config={config} tema={tema} modo="previa" larguraPalco={viewport.largura} alturaPalco={viewport.altura} />
          </div>
        )}
      </div>
    </div>
  );
}

export const Configuracoes: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const abaInicial = new URLSearchParams(location.search).get('aba');
  const [activeTab, setActiveTab] = useState<'perfil' | 'empresa' | 'perfis' | 'estrutura' | 'erp' | 'sso' | 'sistema' | 'aparencia'>(
    abaInicial === 'perfil' ? 'perfil' : 'empresa'
  );
  const { user } = useAuth();
  // Modo de trabalho/subpágina (?empresa=<id>, só super-admin): os dados
  // da empresa são os DESTA conta. Sem passar empresa_id, a tela abria
  // "Matopiba Log (Admin)" — risco real de editar a empresa errada.
  const empresaContextoId = empresaDoDeepLink(location.search, user?.is_super_admin === true);
  const paramsEmpresa = empresaContextoId ? { params: { empresa_id: empresaContextoId } } : undefined;
  const { governanca } = usePortalGovernanca();
  const [codigoConvite, setCodigoConvite] = useState<string | null>(null);
  const [regenerandoCodigo, setRegenerandoCodigo] = useState(false);
  // Config. Sistema (super-admin) — migrada da antiga página solta "Config. Sistema"
  // para uma aba aqui, evitando página duplicada no menu.
  const [sistema, setSistema] = useState({ nome_sistema: 'Matopiba Log', email_suporte: 'suporte@matopibalog.com.br', whatsapp_suporte: '', telefone_suporte: '', trial_dias: '7', mapa_mesa: { provedor: 'osm' } });
  const [sistemaSalvo, setSistemaSalvo] = useState(false);
  const [company, setCompany] = useState<CompanyData>({
    nome: '', cnpj: '', endereco: '', cep: '',
    complemento: '', pontoReferencia: '', cidade: '', estado: '', telefone: '', email: '',
  });
  const [perfil, setPerfil] = useState({
    nome: user?.nome || '',
    email: user?.email || '',
    telefone: '',
    celular: '',
    cep: '',
    endereco: '',
    bairro: '',
    cidade: '',
  });
  const [perfilSalvo, setPerfilSalvo] = useState(false);

  // Logomarca da EMPRESA (per-tenant, config_empresa.logomarca)
  const [empresaLogo, setEmpresaLogo] = useState<string | null>(() => (empresaContextoId ? null : localStorage.getItem(EMPRESA_LOGO_KEY) || null));
  const [logoSalvando, setLogoSalvando] = useState(false);
  const [logoErro, setLogoErro] = useState<string>('');
  const [logoSalvo, setLogoSalvo] = useState(false);
  const empresaLogoFileRef = useRef<HTMLInputElement>(null);


  // Estados de aparência — inicializados do localStorage diretamente
  const [loginLogo, setLoginLogo] = useState<string | null>(() => localStorage.getItem(`${PREFIX}login_logo`) || null);
  const [loginBg, setLoginBg] = useState<string | null>(() => localStorage.getItem(`${PREFIX}login_bg`) || null);
  const [showSaved, setShowSaved] = useState(false);
  const [erroSalvar, setErroSalvar] = useState('');
  const [selectedTemplate, setSelectedTemplate] = useState(() => localStorage.getItem(`${PREFIX}login_template`) || 'classico');
  const [footerText, setFooterText] = useState(() => localStorage.getItem(`${PREFIX}login_footer`) || '');
  const [contactPhone, setContactPhone] = useState(() => localStorage.getItem(`${PREFIX}contact_phone`) || '');
  const [contactEmail, setContactEmail] = useState(() => localStorage.getItem(`${PREFIX}contact_email`) || '');
  const [footerColor, setFooterColor] = useState(() => localStorage.getItem(`${PREFIX}footer_color`) || '#ffffff');
  const [footerOpacity, setFooterOpacity] = useState(() => Number(localStorage.getItem(`${PREFIX}footer_opacity`)) || 70);
  const [footerFontSize, setFooterFontSize] = useState(() => Number(localStorage.getItem(`${PREFIX}footer_font_size`)) || 14);
  const [footerBold, setFooterBold] = useState(() => localStorage.getItem(`${PREFIX}footer_bold`) === 'true');
  const [footerFontFamily, setFooterFontFamily] = useState(() => localStorage.getItem(`${PREFIX}footer_font_family`) || 'Arial');
  const [footerWidth, setFooterWidth] = useState(() => Number(localStorage.getItem(`${PREFIX}footer_width`)) || 80);
  const [inputBgColor, setInputBgColor] = useState(() => localStorage.getItem(`${PREFIX}input_bg`) || '#ffffff');
  const [inputBorderColor, setInputBorderColor] = useState(() => localStorage.getItem(`${PREFIX}input_border`) || '#e5e7eb');
  const [cardOpacity, setCardOpacity] = useState(() => Number(localStorage.getItem(`${PREFIX}card_opacity`)) || 100);
  const [loginTitulo, setLoginTitulo] = useState(() => localStorage.getItem(`${PREFIX}login_titulo`) || TITULO_LOGIN_PADRAO);
  const [loginSubtitulo, setLoginSubtitulo] = useState(() => localStorage.getItem(`${PREFIX}login_subtitulo`) || SUBTITULO_LOGIN_PADRAO);
  const [loginUsarTema, setLoginUsarTema] = useState(() => localStorage.getItem(`${PREFIX}login_usar_tema`) !== 'false');
  const [dispositivoPrevia, setDispositivoPrevia] = useState<Dispositivo>('desktop');
  // Diferenças por aparelho (tablet/celular) sobre a base do Computador.
  const [loginDispositivos, setLoginDispositivos] = useState<LoginDispositivos>(() => {
    try { return normalizarLoginDispositivos(JSON.parse(localStorage.getItem(`${PREFIX}login_dispositivos`) || '{}')); }
    catch { return {}; }
  });

  // Posição customizada do card
  const [cardOffsetX, setCardOffsetX] = useState(() => Number(localStorage.getItem(`${PREFIX}card_offset_x`)) || 0);
  const [cardOffsetY, setCardOffsetY] = useState(() => Number(localStorage.getItem(`${PREFIX}card_offset_y`)) || 0);

  // Modal de edição de imagem
  const [editingTarget, setEditingTarget] = useState<'logo' | 'bg' | null>(null);
  const [tempImg, setTempImg] = useState<string | null>(null);
  const [tempScale, setTempScale] = useState(100);
  const [tempY, setTempY] = useState(0);
  const [tempX, setTempX] = useState(0);

  const logoFileRef = useRef<HTMLInputElement>(null);
  const bgFileRef = useRef<HTMLInputElement>(null);

  // BUG-004 — a URL era lida só numa direção: entrar em `?aba=perfil` abria a aba,
  // mas VOLTAR no navegador (saindo de `?aba=perfil` para `/configuracoes`) não
  // restaurava nada — a aba continuava em "Meu perfil" e o botão Voltar parecia
  // não fazer efeito. Agora a query string é a fonte da verdade nos dois sentidos.
  useEffect(() => {
    const aba = new URLSearchParams(location.search).get('aba');
    setActiveTab((atual) => {
      if (aba === 'perfil') return 'perfil';
      // Sem o parâmetro: só reverte se estávamos na aba que ele controla; assim
      // navegar manualmente para outra aba não é desfeito por este efeito.
      return atual === 'perfil' ? 'empresa' : atual;
    });
  }, [location.search]);

  useEffect(() => {
    api.get('/auth/me')
      .then(({ data }) => setPerfil({
        nome: data.nome || '',
        email: data.email || '',
        telefone: data.telefone || '',
        celular: data.celular || '',
        cep: data.cep || '',
        endereco: data.endereco || '',
        bairro: data.bairro || '',
        cidade: data.cidade || '',
      }))
      .catch(() => {});
  }, []);

  // Busca código de convite da empresa
  useEffect(() => {
    api.get('/configuracoes/codigo-convite', paramsEmpresa)
      .then((r) => setCodigoConvite(r.data.codigo_convite))
      .catch(() => setCodigoConvite(null));
  }, []);

  const handleRegenarCodigo = async () => {
    if (!window.confirm('Isso irá invalidar o código atual. Motoristas com o código antigo não conseguirão mais se cadastrar. Continuar?')) return;
    setRegenerandoCodigo(true);
    try {
      const r = await api.post('/configuracoes/codigo-convite/regenerar', undefined, paramsEmpresa);
      setCodigoConvite(r.data.codigo_convite);
    } catch {
      alert('Erro ao regenerar código. Tente novamente.');
    } finally {
      setRegenerandoCodigo(false);
    }
  };

  // Carrega dados da empresa do localStorage
  useEffect(() => {
    if (empresaContextoId) return; // cache local é da conta do super-admin
    const savedCompany = localStorage.getItem(`${PREFIX}company`);
    if (savedCompany) {
      try { setCompany(JSON.parse(savedCompany)); } catch { }
    }
  }, []);

  // Busca configurações do servidor e aplica nos estados
  useEffect(() => {
    api.get('/configuracoes')
      .then((response) => {
        const d = response.data;
        if (!d) return;
        if (d.loginLogo !== undefined) setLoginLogo(d.loginLogo);
        if (d.loginBg !== undefined) setLoginBg(d.loginBg);
        if (d.footerText !== undefined) setFooterText(d.footerText);
        if (d.contactPhone !== undefined) setContactPhone(d.contactPhone);
        if (d.contactEmail !== undefined) setContactEmail(d.contactEmail);
        if (d.footerColor) setFooterColor(d.footerColor);
        if (d.footerOpacity !== undefined) setFooterOpacity(d.footerOpacity);
        if (d.footerFontSize !== undefined) setFooterFontSize(d.footerFontSize);
        if (d.footerBold !== undefined) setFooterBold(d.footerBold);
        if (d.footerFontFamily) setFooterFontFamily(d.footerFontFamily);
        if (d.footerWidth !== undefined) setFooterWidth(d.footerWidth);
        if (d.inputBgColor) setInputBgColor(d.inputBgColor);
        if (d.inputBorderColor) setInputBorderColor(d.inputBorderColor);
        if (d.cardOpacity !== undefined) setCardOpacity(d.cardOpacity);
        if (d.loginTemplate) setSelectedTemplate(d.loginTemplate);
        if (d.loginTitulo) setLoginTitulo(d.loginTitulo);
        if (d.loginSubtitulo) setLoginSubtitulo(d.loginSubtitulo);
        if (d.loginUsarTema !== undefined) setLoginUsarTema(d.loginUsarTema !== false && d.loginUsarTema !== 'false');
        if (d.loginDispositivos !== undefined) setLoginDispositivos(normalizarLoginDispositivos(d.loginDispositivos));
        if (d.cardOffsetX !== undefined) setCardOffsetX(Number(d.cardOffsetX) || 0);
        if (d.cardOffsetY !== undefined) setCardOffsetY(Number(d.cardOffsetY) || 0);
        // Config. Sistema (aba Sistema): carrega valores globais existentes, se houver.
        setSistema((s) => ({
          nome_sistema: d.nome_sistema ?? s.nome_sistema,
          email_suporte: d.email_suporte ?? s.email_suporte,
          whatsapp_suporte: d.whatsapp_suporte ?? s.whatsapp_suporte,
          telefone_suporte: d.telefone_suporte ?? s.telefone_suporte,
          trial_dias: d.trial_dias !== undefined && d.trial_dias !== null ? String(d.trial_dias) : s.trial_dias,
          mapa_mesa: { provedor: d.mapa_mesa?.provedor === 'desligado' ? 'desligado' : 'osm' },
        }));
        // Sincroniza sidebar logo do backend → localStorage (persiste entre dispositivos)
        if (d.sidebarLogo)                   localStorage.setItem('matopibalog_logo', d.sidebarLogo);
        if (d.sidebarLogoScale !== undefined) localStorage.setItem('matopibalog_logo_scale', String(d.sidebarLogoScale));
        if (d.sidebarLogoY !== undefined)     localStorage.setItem('matopibalog_logo_y', String(d.sidebarLogoY));
        // Escreve no localStorage para manter consistência
        writeToLS(d);
      })
      .catch(() => { });
  }, []);

  // Dados da empresa vêm do caminho por-empresa (não do blob global) (#16/#32)
  useEffect(() => {
    api.get('/configuracoes/empresa', paramsEmpresa)
      .then((response) => {
        if (response.data && Object.keys(response.data).length > 0) {
          // A logomarca vive no mesmo config_empresa, mas é tratada à parte: não é
          // campo de formulário e não deve inflar o cache 'company' que os relatórios
          // usam para o nome/CNPJ.
          const { logomarca, ...dadosEmpresaBrutos } = response.data as any;
          // API pode devolver null nos campos não preenchidos: normaliza para
          // '' (inputs/autocomplete esperam texto; null quebrava a tela).
          const dadosEmpresa = Object.fromEntries(
            Object.entries(dadosEmpresaBrutos).map(([k, v]) => [k, v ?? ''])
          );
          setCompany((atual) => ({ ...atual, ...dadosEmpresa } as CompanyData));
          const logo = typeof logomarca === 'string' && logomarca.trim() ? logomarca : null;
          setEmpresaLogo(logo);
          // Em outra empresa, não poluir o cache da conta do super-admin.
          if (!empresaContextoId) {
            localStorage.setItem(`${PREFIX}company`, JSON.stringify(dadosEmpresa));
            if (logo) localStorage.setItem(EMPRESA_LOGO_KEY, logo);
            else localStorage.removeItem(EMPRESA_LOGO_KEY);
            notificarLogoEmpresa();
          }
        } else if (!empresaContextoId) {
          // API retornou vazio: limpa cache antigo para não vazar dados de outra conta
          localStorage.removeItem(`${PREFIX}company`);
          setEmpresaLogo(null);
          localStorage.removeItem(EMPRESA_LOGO_KEY);
          notificarLogoEmpresa();
        } else {
          setCompany({ nome: '', cnpj: '', endereco: '', cep: '', complemento: '', pontoReferencia: '', cidade: '', estado: '', telefone: '', email: '' });
          setEmpresaLogo(null);
        }
      })
      .catch(() => { });
  }, []);

  const syncConfigToServer = async (overrides: Record<string, any> = {}) => {
    const dados: Record<string, any> = {
      company,
      loginLogo,
      loginBg,
      footerText,
      contactPhone,
      contactEmail,
      footerColor,
      footerOpacity,
      footerFontSize,
      footerBold,
      footerFontFamily,
      footerWidth,
      inputBgColor,
      inputBorderColor,
      cardOpacity,
      loginTemplate: selectedTemplate,
      loginTitulo, loginSubtitulo, loginUsarTema,
      cardOffsetX,
      cardOffsetY,
      loginDispositivos,
      loginLogoScale: Number(localStorage.getItem(`${PREFIX}login_logo_scale`)) || 100,
      loginLogoY: Number(localStorage.getItem(`${PREFIX}login_logo_y`)) || 0,
      loginLogoX: Number(localStorage.getItem(`${PREFIX}login_logo_x`)) || 0,
      loginBgScale: Number(localStorage.getItem(`${PREFIX}login_bg_scale`)) || 100,
      loginBgY: Number(localStorage.getItem(`${PREFIX}login_bg_y`)) || 0,
      // Sidebar logo — persiste ao backend para sobreviver troca de dispositivo/localStorage
      sidebarLogo: localStorage.getItem('matopibalog_logo') || null,
      sidebarLogoScale: Number(localStorage.getItem('matopibalog_logo_scale')) || 100,
      sidebarLogoY: Number(localStorage.getItem('matopibalog_logo_y')) || 0,
      ...overrides,
    };
    // Blindagem contra corrida: NUNCA enviar null/undefined ao backend. Um save
    // parcial disparado antes do GET /configuracoes terminar deixaria loginLogo/
    // loginBg em null e apagaria a config global no merge. Removemos esses campos
    // do payload — o backend então preserva o valor existente.
    // Remoção intencional de logo/imagem usa string vazia '' (passa pelo filtro):
    // ver botões "Remover", que enviam { loginLogo: '' } / { loginBg: '' }.
    const payload: Record<string, any> = {};
    for (const [chave, valor] of Object.entries(dados)) {
      if (valor !== null && valor !== undefined) payload[chave] = valor;
    }
    writeToLS(payload); // dispara evento para Login.tsx atualizar em tempo real
    try {
      await api.put('/configuracoes', payload);
    } catch (err) {
      console.error('Erro ao sincronizar com servidor:', err);
    }
  };

  const showSavedFeedback = () => {
    setShowSaved(true);
    setTimeout(() => setShowSaved(false), 3000);
  };

  const handleSaveSistema = async () => {
    // PUT /configuracoes exige super-admin no backend; a aba só aparece para super-admin.
    try {
      await api.put('/configuracoes', sistema);
      setErroSalvar('');
      setSistemaSalvo(true);
      setTimeout(() => setSistemaSalvo(false), 3000);
    } catch (err: any) {
      setErroSalvar(err?.response?.data?.message || 'Não foi possível salvar. Tente novamente.');
    }
  };

  const handleSaveCompany = async () => {
    if (!podeGerenciarEmpresa) return;
    try {
      await api.put('/configuracoes/empresa', company, paramsEmpresa);
      if (!empresaContextoId) localStorage.setItem(`${PREFIX}company`, JSON.stringify(company));
      setErroSalvar('');
      showSavedFeedback();
    } catch (err: any) {
      setErroSalvar(err?.response?.data?.message || 'Não foi possível salvar os dados da empresa. Tente novamente.');
    }
  };

  const handleSavePerfil = async () => {
    try {
      await api.patch('/auth/me', {
        telefone: perfil.telefone,
        celular: perfil.celular,
        cep: perfil.cep,
        endereco: perfil.endereco,
        bairro: perfil.bairro,
        cidade: perfil.cidade,
      });
      setErroSalvar('');
      setPerfilSalvo(true);
      setTimeout(() => setPerfilSalvo(false), 3000);
    } catch (err: any) {
      setErroSalvar(err?.response?.data?.message || 'Não foi possível salvar o perfil. Tente novamente.');
    }
  };

  // ── Logomarca da empresa (per-tenant) ──────────────────────────────────────
  const salvarLogoEmpresa = async (dataUrl: string) => {
    setLogoSalvando(true);
    setLogoErro('');
    try {
      // Merge no backend (updateEmpresaConfig): salva só a logomarca sem apagar os
      // dados da empresa. Escopo por empresa_id (multi-tenant).
      await api.put('/configuracoes/empresa', { logomarca: dataUrl }, paramsEmpresa);
      setEmpresaLogo(dataUrl);
      if (!empresaContextoId) { localStorage.setItem(EMPRESA_LOGO_KEY, dataUrl); notificarLogoEmpresa(); }
      setLogoSalvo(true);
      setTimeout(() => setLogoSalvo(false), 3000);
    } catch (err) {
      console.error('Erro ao salvar logomarca da empresa:', err);
      setLogoErro('Não foi possível salvar a logomarca. Tente novamente.');
    } finally {
      setLogoSalvando(false);
    }
  };

  const processarLogoEmpresa = (file: File) => {
    setLogoErro('');
    setLogoSalvo(false);
    if (!LOGO_TIPOS_ACEITOS.includes(file.type)) {
      setLogoErro('Formato inválido. Envie uma imagem PNG, JPEG ou WEBP.');
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      setLogoErro('Imagem muito grande. Escolha um arquivo de até 1 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => setLogoErro('Não foi possível ler a imagem. Tente outra.');
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      if (!dataUrl) { setLogoErro('Não foi possível ler a imagem. Tente outra.'); return; }
      salvarLogoEmpresa(dataUrl);
    };
    reader.readAsDataURL(file);
  };

  const removerLogoEmpresa = async () => {
    setLogoSalvando(true);
    setLogoErro('');
    try {
      // '' (não null) = remoção intencional; o merge do backend preserva os dados.
      await api.put('/configuracoes/empresa', { logomarca: '' }, paramsEmpresa);
      setEmpresaLogo(null);
      if (!empresaContextoId) { localStorage.removeItem(EMPRESA_LOGO_KEY); notificarLogoEmpresa(); }
      setLogoSalvo(true);
      setTimeout(() => setLogoSalvo(false), 3000);
    } catch (err) {
      console.error('Erro ao remover logomarca da empresa:', err);
      setLogoErro('Não foi possível remover a logomarca. Tente novamente.');
    } finally {
      setLogoSalvando(false);
    }
  };

  const processFile = (file: File, target: 'logo' | 'bg') => {
    if (!file.type.startsWith('image/')) {
      alert('Por favor, selecione uma imagem válida.');
      return;
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      setTempImg(event.target?.result as string);
      setTempScale(efetivoLogin[target === 'logo' ? 'loginLogoScale' : 'loginBgScale']);
      setTempY(efetivoLogin[target === 'logo' ? 'loginLogoY' : 'loginBgY']);
      setTempX(efetivoLogin.loginLogoX);
      setEditingTarget(target);
    };
    reader.readAsDataURL(file);
  };

  const handleImageAreaClick = (target: 'logo' | 'bg') => {
    const current = target === 'logo' ? loginLogo : loginBg;
    if (current) {
      // Já tem imagem → abre modal de ajuste
      setTempImg(current);
      setTempScale(efetivoLogin[target === 'logo' ? 'loginLogoScale' : 'loginBgScale']);
      setTempY(efetivoLogin[target === 'logo' ? 'loginLogoY' : 'loginBgY']);
      setTempX(efetivoLogin.loginLogoX);
      setEditingTarget(target);
    } else {
      // Sem imagem → abre seletor de arquivo diretamente
      if (target === 'logo') logoFileRef.current?.click();
      else bgFileRef.current?.click();
    }
  };

  const saveImageSettings = async () => {
    if (!editingTarget || !tempImg) return;
    const prefix = `${PREFIX}login_${editingTarget}`;
    // A imagem é global; escala/posição valem para o aparelho em edição.
    localStorage.setItem(prefix, tempImg);
    if (editingTarget === 'logo') setLoginLogo(tempImg);
    else setLoginBg(tempImg);
    let dispositivos = definirLogin(editingTarget === 'logo' ? 'loginLogoScale' : 'loginBgScale', tempScale);
    dispositivos = definirLogin(editingTarget === 'logo' ? 'loginLogoY' : 'loginBgY', tempY, dispositivos);
    if (editingTarget === 'logo') dispositivos = definirLogin('loginLogoX', tempX, dispositivos);
    setEditingTarget(null);
    await syncConfigToServer(dispositivoPrevia === 'desktop' ? {} : { loginDispositivos: dispositivos });
  };

  const removeImage = async () => {
    if (!editingTarget) return;
    const prefix = `${PREFIX}login_${editingTarget}`;
    const campo = editingTarget === 'logo' ? 'loginLogo' : 'loginBg';
    localStorage.removeItem(prefix);
    localStorage.removeItem(`${prefix}_scale`);
    localStorage.removeItem(`${prefix}_y`);
    localStorage.removeItem(`${prefix}_x`);
    if (editingTarget === 'logo') setLoginLogo(null);
    else setLoginBg(null);
    setEditingTarget(null);
    // Remoção intencional: '' (não null) para passar pelo filtro e apagar no servidor
    await syncConfigToServer({ [campo]: '' });
  };

  const handleSaveFooter = async () => {
    localStorage.setItem(`${PREFIX}login_footer`, footerText);
    localStorage.setItem(`${PREFIX}contact_phone`, contactPhone);
    localStorage.setItem(`${PREFIX}contact_email`, contactEmail);
    localStorage.setItem(`${PREFIX}footer_color`, footerColor);
    localStorage.setItem(`${PREFIX}footer_opacity`, footerOpacity.toString());
    localStorage.setItem(`${PREFIX}footer_font_size`, footerFontSize.toString());
    localStorage.setItem(`${PREFIX}footer_bold`, footerBold.toString());
    localStorage.setItem(`${PREFIX}footer_font_family`, footerFontFamily);
    localStorage.setItem(`${PREFIX}footer_width`, footerWidth.toString());
    localStorage.setItem(`${PREFIX}input_bg`, inputBgColor);
    localStorage.setItem(`${PREFIX}input_border`, inputBorderColor);
    localStorage.setItem(`${PREFIX}card_opacity`, cardOpacity.toString());
    localStorage.setItem(`${PREFIX}card_offset_x`, cardOffsetX.toString());
    localStorage.setItem(`${PREFIX}card_offset_y`, cardOffsetY.toString());
    localStorage.setItem(`${PREFIX}login_titulo`, loginTitulo);
    localStorage.setItem(`${PREFIX}login_subtitulo`, loginSubtitulo);
    localStorage.setItem(`${PREFIX}login_usar_tema`, String(loginUsarTema));
    await syncConfigToServer();
    showSavedFeedback();
  };

  // ── Independência por aparelho ──────────────────────────────────────────
  // Os estados acima são a BASE do Computador. Editando Tablet/Celular, os
  // controles mostram o valor efetivo (base + diferenças) e gravam só a
  // diferença; voltar ao valor da base apaga a diferença (volta a herdar).
  const baseLogin: Record<string, any> = {
    loginLogoScale: Number(localStorage.getItem(`${PREFIX}login_logo_scale`)) || 100,
    loginLogoY: Number(localStorage.getItem(`${PREFIX}login_logo_y`)) || 0,
    loginLogoX: Number(localStorage.getItem(`${PREFIX}login_logo_x`)) || 0,
    loginBgScale: Number(localStorage.getItem(`${PREFIX}login_bg_scale`)) || 100,
    loginBgY: Number(localStorage.getItem(`${PREFIX}login_bg_y`)) || 0,
    loginTemplate: selectedTemplate, loginTitulo, loginSubtitulo, loginUsarTema,
    footerText, contactPhone, contactEmail, footerColor, footerOpacity,
    footerFontSize, footerBold, footerFontFamily, footerWidth,
    inputBgColor, inputBorderColor, cardOpacity, cardOffsetX, cardOffsetY,
  };
  const efetivoLogin: Record<string, any> = dispositivoPrevia === 'desktop'
    ? baseLogin
    : { ...baseLogin, ...(loginDispositivos[dispositivoPrevia] ?? {}) };
  const settersBase: Record<string, [(v: any) => void, string]> = {
    loginTemplate: [setSelectedTemplate, `${PREFIX}login_template`],
    loginUsarTema: [setLoginUsarTema, `${PREFIX}login_usar_tema`],
    footerText: [setFooterText, `${PREFIX}login_footer`],
    contactPhone: [setContactPhone, `${PREFIX}contact_phone`],
    contactEmail: [setContactEmail, `${PREFIX}contact_email`],
    footerColor: [setFooterColor, `${PREFIX}footer_color`],
    footerOpacity: [setFooterOpacity, `${PREFIX}footer_opacity`],
    footerFontSize: [setFooterFontSize, `${PREFIX}footer_font_size`],
    footerBold: [setFooterBold, `${PREFIX}footer_bold`],
    footerFontFamily: [setFooterFontFamily, `${PREFIX}footer_font_family`],
    footerWidth: [setFooterWidth, `${PREFIX}footer_width`],
    inputBgColor: [setInputBgColor, `${PREFIX}input_bg`],
    inputBorderColor: [setInputBorderColor, `${PREFIX}input_border`],
    cardOpacity: [setCardOpacity, `${PREFIX}card_opacity`],
    cardOffsetX: [setCardOffsetX, `${PREFIX}card_offset_x`],
    cardOffsetY: [setCardOffsetY, `${PREFIX}card_offset_y`],
    loginLogoScale: [() => {}, `${PREFIX}login_logo_scale`],
    loginLogoY: [() => {}, `${PREFIX}login_logo_y`],
    loginLogoX: [() => {}, `${PREFIX}login_logo_x`],
    loginBgScale: [() => {}, `${PREFIX}login_bg_scale`],
    loginBgY: [() => {}, `${PREFIX}login_bg_y`],
  };
  /** Grava um campo no aparelho em edição; devolve as diferenças atualizadas. */
  const definirLogin = (campo: CampoLoginDispositivo, valor: any, anteriores: LoginDispositivos = loginDispositivos): LoginDispositivos => {
    if (dispositivoPrevia === 'desktop') {
      const [setter, chave] = settersBase[campo];
      setter(valor);
      localStorage.setItem(chave, String(valor));
      return anteriores;
    }
    const parcial: Record<string, any> = { ...(anteriores[dispositivoPrevia] ?? {}) };
    if (valor === baseLogin[campo]) delete parcial[campo];
    else parcial[campo] = valor;
    const proximos: LoginDispositivos = { ...anteriores };
    if (Object.keys(parcial).length > 0) proximos[dispositivoPrevia] = parcial;
    else delete proximos[dispositivoPrevia];
    setLoginDispositivos(proximos);
    localStorage.setItem(`${PREFIX}login_dispositivos`, JSON.stringify(proximos));
    return proximos;
  };
  const restaurarAparelhoLogin = async () => {
    if (dispositivoPrevia === 'desktop') return;
    const proximos: LoginDispositivos = { ...loginDispositivos };
    delete proximos[dispositivoPrevia];
    setLoginDispositivos(proximos);
    localStorage.setItem(`${PREFIX}login_dispositivos`, JSON.stringify(proximos));
    await syncConfigToServer({ loginDispositivos: proximos });
    showSavedFeedback();
  };
  const rotuloAparelho = DISPOSITIVOS.find((d) => d.id === dispositivoPrevia)?.rotulo ?? dispositivoPrevia;
  const aparelhoPersonalizado = dispositivoPrevia !== 'desktop' && !!loginDispositivos[dispositivoPrevia];

  // Prévia fiel: mesmo componente/tokens do login real, em viewport virtual
  // por dispositivo, escalado para caber na coluna (proporções exatas).
  // Tema também é o do aparelho em edição (Edição da Interface por aparelho).
  const temaAtual = carregarTema(dispositivoPrevia);
  const configPrevia = { loginLogo, loginBg, ...efetivoLogin };
  const viewportPrevia = dispositivoPrevia === 'desktop'
    ? { largura: 1280, altura: 800 }
    : dispositivoPrevia === 'tablet' ? { largura: 834, altura: 1112 } : { largura: 390, altura: 844 };
  const ehAdministrador = user?.is_super_admin === true || user?.role === 'admin' || user?.role === 'administrador';
  const podeGerenciarEmpresa = user?.is_super_admin === true || governanca?.permissoes?.empresa !== false;
  // ERP/SSO só aparecem como opção quando o plano dá direito comercial (Growth+),
  // ou para super-admin. Start/Essencial (indisponivel) não veem as abas. O status
  // técnico segue 'em_breve' — visibilidade ≠ ativação.
  const erpComercial = governanca?.entitlements?.integracoes_erp?.disponibilidade_comercial;
  const ssoComercial = governanca?.entitlements?.acesso_corporativo_sso?.disponibilidade_comercial;
  const temDireitoComercial = (d?: string | null) =>
    user?.is_super_admin === true || (!!d && d !== 'indisponivel');
  // Mantém URL e aba em sincronia: "Meu perfil" é deep-linkável (`?aba=perfil`) e
  // sair dela limpa o parâmetro, para que Voltar/Avançar façam o esperado.
  const selecionarAba = (aba: typeof activeTab) => {
    setActiveTab(aba);
    const params = new URLSearchParams(location.search);
    if (aba === 'perfil') params.set('aba', 'perfil');
    else params.delete('aba');
    const busca = params.toString();
    navigate({ pathname: location.pathname, search: busca ? `?${busca}` : '' }, { replace: false });
  };

  const tabs = [
    { id: 'perfil', label: 'Meu perfil', icon: UserCircle, show: true },
    { id: 'empresa', label: 'Empresa', icon: Building2, show: true },
    { id: 'estrutura', label: 'Estrutura Operacional', icon: Network, show: governanca?.entitlements?.estrutura_operacional?.permitido === true || user?.is_super_admin },
    { id: 'erp', label: 'ERP', icon: Plug, show: temDireitoComercial(erpComercial) },
    { id: 'sso', label: 'SSO', icon: ShieldCheck, show: temDireitoComercial(ssoComercial) },
    { id: 'sistema', label: 'Sistema', icon: Settings, show: user?.is_super_admin },
    { id: 'aparencia', label: 'Aparência', icon: Palette, show: user?.is_super_admin },
  ] as const;
  // Copy honesta por direito comercial (nunca "Conectado/Ativar"): o conector
  // técnico está em preparação (status em_breve).
  const copyEmPreparacao = (d?: string | null) =>
    d === 'incluida' ? 'Incluído no seu plano — integração em preparação.'
      : d === 'opcional_paga' ? 'Disponível como adicional — integração em preparação.'
      : d === 'sob_negociacao' ? 'Sob proposta — integração assistida em preparação.'
      : 'Integração em preparação.';

  return (
    <div className="space-y-6 pb-20">
      {empresaContextoId && (
        <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          Você está editando as configurações da empresa <strong>{company.nome || 'selecionada na subpágina'}</strong> (modo de trabalho), não da sua conta.
        </div>
      )}
      {erroSalvar && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {erroSalvar}
        </div>
      )}
      {/* Inputs de arquivo ocultos */}
      <input ref={logoFileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) processFile(f, 'logo'); e.target.value = ''; }} />
      <input ref={bgFileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) processFile(f, 'bg'); e.target.value = ''; }} />

      <div className="flex items-center gap-3">
        <div className="p-2.5 rounded-xl shadow-sm" style={{ background: 'var(--tema-botao, #185428)', color: 'var(--tema-botao-texto, #ffffff)' }}>
          <Settings size={24} />
        </div>
        <div>
          <h2 className="text-2xl font-bold text-gray-800">Configurações</h2>
          <p className="text-gray-600 text-sm">
            Mantenha os dados da sua empresa ou conta atualizados — eles são usados nos relatórios e PDFs.
          </p>
        </div>
      </div>

      {/* Contagens de completude: discretas e só para o operador — para
          administrador elas não precisam aparecer (pedido de Jordão). */}
      {!ehAdministrador && (() => {
        const camposPerfil = [perfil.telefone, perfil.celular, perfil.cep, perfil.cidade, perfil.endereco, perfil.bairro];
        const perfilOk = camposPerfil.filter(v => v?.trim()).length;
        const camposEmpresa = [company.nome, company.cnpj, company.telefone, company.email, company.endereco, company.cep, company.cidade, company.estado];
        const empresaOk = camposEmpresa.filter(v => v?.trim()).length;
        const chip = "inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors";
        const chipStyle = {
          background: 'var(--tema-card, #ffffff)',
          borderColor: 'var(--tema-card-borda, #ddd6c6)',
          color: 'var(--tema-texto-suave, #57503f)',
        } as React.CSSProperties;
        return (
          <div className="flex flex-wrap gap-2" aria-label="Resumo do cadastro">
            <button type="button" className={chip} style={chipStyle} onClick={() => selecionarAba('empresa')}>
              Empresa <strong style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>{empresaOk}/{camposEmpresa.length}</strong>
              {empresaOk < camposEmpresa.length && <span>· completar</span>}
            </button>
            <button type="button" className={chip} style={chipStyle} onClick={() => selecionarAba('perfil')}>
              Meu perfil <strong style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>{perfilOk}/{camposPerfil.length}</strong>
              {perfilOk < camposPerfil.length && <span>· completar</span>}
            </button>
            <button type="button" className={chip} style={chipStyle} onClick={() => selecionarAba('empresa')}>
              Logomarca <strong style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>{empresaLogo ? 'definida' : 'sem logo'}</strong>
            </button>
          </div>
        );
      })()}

      {/* Abas como botões separados nos tokens do tema (sem fundo forte
          atrás do conjunto), incluindo a Edição da Interface e Integrações.
          Duas linhas (decisão de Jordão, 2026-12-14): em uma linha só já
          faltava espaço e cortava palavras; quebrando em duas, cada aba
          respira e o rótulo aparece inteiro, sem truncar. */}
      <nav aria-label="Seções de configurações" className="config-abas-matopiba flex w-full flex-wrap gap-2 pb-1.5">
        {tabs
          .filter((tab) => tab.show)
          .map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => selecionarAba(tab.id)}
                aria-current={activeTab === tab.id ? 'page' : undefined}
                title={tab.label}
                className={`config-aba-matopiba flex min-h-11 flex-[1_1_calc(50%-0.25rem)] items-center justify-center px-3 py-2.5 text-center font-bold text-sm leading-tight transition-colors sm:flex-[1_1_calc(33.333%-0.375rem)] lg:flex-[1_1_calc(20%-0.4rem)] ${activeTab === tab.id ? 'config-aba-ativa-matopiba' : ''}`}
              >
                <Icon size={18} className="mr-2 shrink-0" aria-hidden="true" /><span>{tab.label}</span>
              </button>
            );
          })}
        {/* Perfis e permissões (governança): aba interna de Configurações,
            como as demais — troca o conteúdo sem navegar/recarregar a
            página. Visível só com permissions.manage (ou super-admin),
            mesmo gate da rota /perfis-permissoes, que segue existindo
            para links diretos — sem ampliar acesso. */}
        {(user?.is_super_admin === true
          || user?.effective_permissions?.['permissions.manage'] === true) && (
        <button
          type="button"
          onClick={() => selecionarAba('perfis')}
          aria-current={activeTab === 'perfis' ? 'page' : undefined}
          title="Perfis e permissões"
          className={`config-aba-matopiba flex min-h-11 flex-[1_1_calc(50%-0.25rem)] items-center justify-center px-3 py-2.5 text-center font-bold text-sm leading-tight transition-colors sm:flex-[1_1_calc(33.333%-0.375rem)] lg:flex-[1_1_calc(20%-0.4rem)] ${activeTab === 'perfis' ? 'config-aba-ativa-matopiba' : ''}`}
        >
          <ShieldCheck size={18} className="mr-2 shrink-0" aria-hidden="true" /><span>Perfis e permissões</span>
        </button>
        )}
        {/* Integrações de API: empresa vê as próprias APIs; super-admin
            também vê as da plataforma. Mesmo gate da rota /integracoes. */}
        {(user?.is_super_admin === true
          || user?.effective_permissions?.['company.settings.manage'] === true
          || user?.effective_permissions?.['finance.tax.manage'] === true) && (
        <Link
          to="/integracoes"
          title="Integrações de API"
          className="config-aba-matopiba flex min-h-11 flex-[1_1_calc(50%-0.25rem)] items-center justify-center px-3 py-2.5 text-center font-bold text-sm leading-tight transition-colors sm:flex-[1_1_calc(33.333%-0.375rem)] lg:flex-[1_1_calc(20%-0.4rem)]"
        >
          <Plug size={18} className="mr-2 shrink-0" aria-hidden="true" /><span>Integrações de API</span>
        </Link>
        )}
        {/* Edição da Interface: exclusiva do super admin — cliente não vê a aba. */}
        {user?.is_super_admin === true && (
        <Link
          to="/configuracoes/interface"
          title="Edição da Interface"
          className="config-aba-matopiba flex min-h-11 flex-[1_1_calc(50%-0.25rem)] items-center justify-center px-3 py-2.5 text-center font-bold text-sm leading-tight transition-colors sm:flex-[1_1_calc(33.333%-0.375rem)] lg:flex-[1_1_calc(20%-0.4rem)]"
        >
          <Palette size={18} className="mr-2 shrink-0" aria-hidden="true" /><span>Edição da Interface</span>
        </Link>
        )}
      </nav>

      {activeTab === 'perfis'
        && (user?.is_super_admin === true
          || user?.effective_permissions?.['permissions.manage'] === true) && (
        <PerfisPermissoes />
      )}

      {activeTab === 'perfil' && (
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 max-w-3xl space-y-5">
          <div className="flex items-start gap-2.5 bg-blue-50 border border-blue-100 text-blue-800 rounded-xl p-3.5 text-sm">
            <UserCircle size={18} className="mt-0.5 flex-shrink-0" />
            <span>Dados pessoais da sua conta. E-mail e nome principal seguem a identidade de login e não são alterados aqui.</span>
          </div>
          <div className="grid md:grid-cols-2 gap-4">
            <InfoPerfil label="Nome" value={perfil.nome} />
            <InfoPerfil label="E-mail" value={perfil.email} />
            <CampoPerfil label="Telefone" type="tel" placeholder={PLACEHOLDER_TELEFONE} value={perfil.telefone} onChange={(v) => setPerfil({ ...perfil, telefone: maskPhone(v) })} />
            <CampoPerfil label="Celular" type="tel" placeholder={PLACEHOLDER_TELEFONE} value={perfil.celular} onChange={(v) => setPerfil({ ...perfil, celular: maskPhone(v) })} />
            <CampoPerfil label="CEP" value={perfil.cep} onChange={(v) => setPerfil({ ...perfil, cep: maskCEP(v) })} />
            <CampoLocalAutocomplete id="perfil-cidade" rotulo="Cidade" valor={perfil.cidade} placeholder="Cidade" inputCls="w-full border-2 border-gray-50 rounded-xl p-3 outline-none focus:border-green-700 bg-gray-50/50" labelCls="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1" ajuda={null} aoDigitar={(t) => setPerfil({ ...perfil, cidade: t })} />
            <CampoPerfil label="Endereço" value={perfil.endereco} onChange={(v) => setPerfil({ ...perfil, endereco: v })} className="md:col-span-2" />
            <CampoPerfil label="Bairro" value={perfil.bairro} onChange={(v) => setPerfil({ ...perfil, bairro: v })} />
          </div>
          <button onClick={handleSavePerfil} className="inline-flex items-center px-4 py-2.5 bg-green-700 text-white rounded-xl font-medium text-sm hover:bg-green-800 transition-all">
            {perfilSalvo ? <Check size={18} className="mr-2" /> : <Save size={18} className="mr-2" />}
            {perfilSalvo ? 'Salvo!' : 'Salvar perfil'}
          </button>
        </div>
      )}

      {/* ── ABA EMPRESA ── */}
      {activeTab === 'empresa' && (
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 space-y-6">
          {!podeGerenciarEmpresa && (
            <div className="flex items-start gap-2.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl p-3.5 text-sm">
              <ShieldCheck size={18} className="mt-0.5 flex-shrink-0" />
              <span>Seu perfil pode consultar os dados da empresa, mas não possui permissão para alterá-los.</span>
            </div>
          )}
          <div className="flex items-start gap-2.5 bg-green-50 border border-green-100 text-green-800 rounded-xl p-3.5 text-sm">
            <FileText size={18} className="mt-0.5 flex-shrink-0" />
            <span>Esses dados serão usados nos relatórios e PDFs da sua empresa ou conta. Mantenha-os corretos e completos.</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-4">
              {[
                { label: 'Razão Social / Nome', field: 'nome', placeholder: 'Nome da empresa ou do transportador', type: 'text' },
                { label: 'CNPJ', field: 'cnpj', placeholder: '00.000.000/0000-00', type: 'text', mask: maskCNPJ },
                { label: 'Telefone de Contato', field: 'telefone', placeholder: PLACEHOLDER_TELEFONE, type: 'tel', mask: maskPhone },
                { label: 'Email Corporativo', field: 'email', placeholder: 'contato@empresa.com', type: 'email' },
              ].map(({ label, field, placeholder, type, mask }) => (
                <div key={field}>
                  <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">{label}</label>
                  <input
                    type={type}
                    className="w-full border-2 border-gray-50 rounded-xl p-3 outline-none focus:border-green-700 bg-gray-50/50"
                    value={(company as any)[field]}
                    onChange={(e) => setCompany({ ...company, [field]: mask ? mask(e.target.value) : e.target.value })}
                    placeholder={placeholder}
                  />
                </div>
              ))}
            </div>
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-4">
                <div className="col-span-2">
                  <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">Endereço</label>
                  <input type="text" className="w-full border-2 border-gray-50 rounded-xl p-3 outline-none focus:border-green-700 bg-gray-50/50" value={company.endereco} onChange={(e) => setCompany({ ...company, endereco: e.target.value })} placeholder="Av. Brasil, 1000 - Centro" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">CEP</label>
                  <input type="text" className="w-full border-2 border-gray-50 rounded-xl p-3 outline-none focus:border-green-700 bg-gray-50/50" value={company.cep} onChange={(e) => setCompany({ ...company, cep: maskCEP(e.target.value) })} placeholder="00000-000" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">Complemento</label>
                  <input type="text" className="w-full border-2 border-gray-50 rounded-xl p-3 outline-none focus:border-green-700 bg-gray-50/50" value={company.complemento} onChange={(e) => setCompany({ ...company, complemento: e.target.value })} placeholder="Sala 201" />
                </div>
                <div>
                  <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">Ponto de Referência</label>
                  <input type="text" className="w-full border-2 border-gray-50 rounded-xl p-3 outline-none focus:border-green-700 bg-gray-50/50" value={company.pontoReferencia} onChange={(e) => setCompany({ ...company, pontoReferencia: e.target.value })} placeholder="Próximo a..." />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <CampoLocalAutocomplete id="empresa-cidade" rotulo="Cidade" valor={company.cidade} placeholder="Cidade" inputCls="w-full border-2 border-gray-50 rounded-xl p-3 outline-none focus:border-green-700 bg-gray-50/50" labelCls="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1" ajuda={null} aoDigitar={(t) => setCompany({ ...company, cidade: t })} />
                </div>
                <div>
                  <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">Estado (UF)</label>
                  <input type="text" className="w-full border-2 border-gray-50 rounded-xl p-3 outline-none focus:border-green-700 bg-gray-50/50" value={company.estado} maxLength={2} onChange={(e) => setCompany({ ...company, estado: e.target.value.toUpperCase() })} placeholder="BA" />
                </div>
              </div>
            </div>
          </div>
          {/* ── Logomarca da empresa (per-tenant) ── */}
          <div className="pt-4 border-t border-gray-50">
            <div className="flex items-center gap-2 mb-1">
              <Image size={16} className="text-gray-500" />
              <label className="text-sm font-bold text-gray-700">Logomarca da empresa</label>
            </div>
            <p className="text-xs text-gray-500 mb-3 ml-1">
              Esta logomarca será usada no painel e nos relatórios/PDFs da sua empresa. PNG, JPEG ou WEBP, até 1&nbsp;MB.
            </p>
            <input
              ref={empresaLogoFileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) processarLogoEmpresa(f); e.target.value = ''; }}
            />
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
              <div className="w-40 h-24 rounded-xl border-2 border-dashed border-gray-200 bg-gray-50/50 flex items-center justify-center overflow-hidden flex-shrink-0">
                {empresaLogo ? (
                  <img src={empresaLogo} alt="Logomarca da empresa" className="max-w-full max-h-full object-contain p-2" />
                ) : (
                  <div className="text-center text-gray-400">
                    <Image size={24} className="mx-auto mb-1" />
                    <p className="text-[11px] font-medium">Sem logomarca</p>
                  </div>
                )}
              </div>
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => empresaLogoFileRef.current?.click()}
                    disabled={logoSalvando}
                    className="inline-flex items-center px-4 py-2 bg-green-700 text-white rounded-xl font-medium text-sm hover:bg-green-800 disabled:opacity-50 transition-all active:scale-95"
                  >
                    {logoSalvando ? (
                      <><span className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent mr-2" />Salvando...</>
                    ) : (
                      <><Upload size={16} className="mr-2" />{empresaLogo ? 'Alterar logomarca' : 'Enviar logomarca'}</>
                    )}
                  </button>
                  {empresaLogo && (
                    <button
                      type="button"
                      onClick={removerLogoEmpresa}
                      disabled={logoSalvando}
                      className="inline-flex items-center px-4 py-2 bg-red-50 text-red-600 rounded-xl font-medium text-sm hover:bg-red-100 disabled:opacity-50 transition-colors"
                    >
                      <Trash2 size={16} className="mr-2" />Remover
                    </button>
                  )}
                </div>
                {logoErro && <p className="text-xs text-red-600 flex items-center gap-1"><X size={13} /> {logoErro}</p>}
                {logoSalvo && !logoErro && <p className="text-xs text-green-600 flex items-center gap-1"><Check size={13} /> Logomarca salva!</p>}
                {!empresaLogo && !logoErro && !logoSalvo && (
                  <p className="text-xs text-gray-400">Sem logomarca própria, os relatórios usam o padrão profissional do sistema.</p>
                )}
              </div>
            </div>
          </div>

          {/* Aprovação do gestor configurável por empresa */}
          <div className="pt-4 border-t border-gray-50">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                className="mt-1 h-5 w-5 accent-green-700"
                checked={company.exige_aprovacao_gestor_frete === true}
                disabled={!podeGerenciarEmpresa}
                onChange={(e) => setCompany({ ...company, exige_aprovacao_gestor_frete: e.target.checked })}
              />
              <span>
                <span className="block text-sm font-bold text-gray-700">Exigir aprovação do gestor para fechar frete</span>
                <span className="block text-xs text-gray-500 mt-1">
                  Ligado: o Comercial lança e o frete fica aguardando; o gestor aprova ou recusa
                  (com motivo) na Mesa de Frete, e só então o motorista é notificado ou chamado.
                  Desligado: quem lança fecha direto, sem aprovação. Quem já pode aprovar
                  (gestor/administrador) lançando fecha direto, com registro.
                </span>
              </span>
            </label>
          </div>

          {/* Código de convite para motoristas */}
          <div className="pt-4 border-t border-gray-50">
            <label className="block text-xs font-bold text-gray-400 uppercase mb-2 ml-1">
              Código de convite para motoristas
            </label>
            <p className="text-xs text-gray-500 mb-3 ml-1">
              Cadastre o motorista antes (individual ou em lote). Ele recebe em um único e-mail os dados, este código da empresa e o código de validação de 6 números; o código sozinho não libera o acesso.
            </p>
            <div className="flex items-center gap-3">
              <div className="flex-1 bg-gray-50 border-2 border-gray-100 rounded-xl px-4 py-3 font-mono text-lg font-bold tracking-widest text-gray-800 select-all">
                {codigoConvite ?? '—'}
              </div>
              <BotaoCopiarCodigo codigo={codigoConvite} />
              <button
                onClick={handleRegenarCodigo}
                disabled={regenerandoCodigo}
                className="px-4 py-3 bg-orange-50 hover:bg-orange-100 text-orange-700 rounded-xl font-medium text-sm transition-colors disabled:opacity-40"
              >
                {regenerandoCodigo ? 'Gerando...' : 'Regenerar'}
              </button>
            </div>
          </div>

          <div className="flex justify-end pt-4 border-t border-gray-50">
            <button disabled={!podeGerenciarEmpresa} onClick={handleSaveCompany} className="inline-flex items-center px-4 py-2.5 bg-green-700 text-white rounded-xl font-medium text-sm shadow-sm hover:bg-green-800 transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed">
              {showSaved ? <Check size={18} className="mr-2" /> : <Save size={18} className="mr-2" />}
              {showSaved ? 'Salvo!' : 'Salvar Configurações'}
            </button>
          </div>
        </div>
      )}

      {activeTab === 'estrutura' && (
        <GovernancePanel
          icon={<Network size={20} />}
          title="Estrutura Operacional"
          tone={governanca?.entitlements?.estrutura_operacional?.permitido ? 'green' : 'amber'}
          text={governanca?.entitlements?.estrutura_operacional?.permitido
            ? 'Recurso liberado para organizar unidades, regiões e responsabilidades operacionais.'
            : 'Este recurso depende do plano ou de adicional ativo.'}
          actionHref={governanca?.entitlements?.estrutura_operacional?.permitido ? '/operacional' : undefined}
          actionLabel={governanca?.entitlements?.estrutura_operacional?.permitido ? 'Abrir estrutura' : undefined}
        />
      )}

      {activeTab === 'erp' && (
        <GovernancePanel
          icon={<Plug size={20} />}
          title="Integrações ERP"
          tone="blue"
          badge="Em breve"
          text={`${copyEmPreparacao(erpComercial)} A configuração da integração não é feita nesta tela e nenhuma credencial (chave de API, senha ou token) é solicitada aqui — isso será feito por operação técnica segura quando o conector for liberado.`}
        />
      )}

      {activeTab === 'sso' && (
        <GovernancePanel
          icon={<ShieldCheck size={20} />}
          title="Acesso corporativo (SSO)"
          tone="blue"
          badge="Em breve"
          text={`${copyEmPreparacao(ssoComercial)} O acesso corporativo por provedor de identidade (Microsoft Entra ID / Active Directory via OIDC ou SAML) está em preparação: nenhuma senha de domínio é solicitada aqui e não há ativação de SSO nesta tela — a configuração será assistida por operação técnica segura, preservando o acesso administrativo (break-glass).`}
        />
      )}

      {/* ── ABA SISTEMA (super-admin) ── */}
      {activeTab === 'sistema' && (
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 max-w-2xl space-y-4">
          <div className="flex items-start gap-2.5 bg-blue-50 border border-blue-100 text-blue-800 rounded-xl p-3.5 text-sm">
            <Settings size={18} className="mt-0.5 flex-shrink-0" />
            <span>Parâmetros globais da plataforma. Aplicam-se a todas as contas.</span>
          </div>
          <div>
            <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">Nome do Sistema</label>
            <input type="text" className="w-full border-2 border-gray-50 rounded-xl p-2.5 outline-none focus:border-green-700 bg-gray-50/50" value={sistema.nome_sistema} onChange={e => setSistema({ ...sistema, nome_sistema: e.target.value })} />
          </div>
          <div>
            <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">E-mail de Suporte</label>
            <input type="email" className="w-full border-2 border-gray-50 rounded-xl p-2.5 outline-none focus:border-green-700 bg-gray-50/50" value={sistema.email_suporte} onChange={e => setSistema({ ...sistema, email_suporte: e.target.value })} />
            <p className="text-xs text-gray-400 mt-1 ml-1">Exibido no caminho de regularização (contato de suporte para autônomos).</p>
          </div>
          <div>
            <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">WhatsApp de Suporte</label>
            <input type="tel" inputMode="tel" autoComplete="tel" placeholder={PLACEHOLDER_TELEFONE} className="w-full border-2 border-gray-50 rounded-xl p-2.5 outline-none focus:border-green-700 bg-gray-50/50" value={formatPhone(sistema.whatsapp_suporte)} onChange={e => { const d = digitosTelefone(e.target.value).slice(0, 11); setSistema({ ...sistema, whatsapp_suporte: d.length >= 10 ? `55${d}` : d }); }} />
            <p className="text-xs text-gray-400 mt-1 ml-1">Número usado no botão de WhatsApp do app durante a regularização. Vazio = não exibir.</p>
          </div>
          <div>
            <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">Telefone de Suporte</label>
            <input type="tel" inputMode="tel" autoComplete="tel" placeholder={PLACEHOLDER_TELEFONE} className="w-full border-2 border-gray-50 rounded-xl p-2.5 outline-none focus:border-green-700 bg-gray-50/50" value={sistema.telefone_suporte} onChange={e => setSistema({ ...sistema, telefone_suporte: maskPhone(e.target.value) })} />
            <p className="text-xs text-gray-400 mt-1 ml-1">Telefone alternativo exibido ao cliente. Se vazio, o app usa o telefone de contato da aparência do login, quando houver.</p>
          </div>
          <div>
            <label htmlFor="sistema-mapa-mesa" className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">Mapa embutido da Mesa de Frete</label>
            <select
              id="sistema-mapa-mesa"
              className="w-full border-2 border-gray-50 rounded-xl p-2.5 outline-none focus:border-green-700 bg-gray-50/50"
              value={sistema.mapa_mesa.provedor}
              onChange={e => setSistema({ ...sistema, mapa_mesa: { provedor: e.target.value } })}
            >
              <option value="osm">OpenStreetMap (sem chave, sem custo)</option>
              <option value="desligado">Desligado (só coordenadas e link)</option>
            </select>
            <p className="text-xs text-gray-400 mt-1 ml-1">
              Vale para todas as contas, sem precisar publicar de novo. Google Maps
              exigiria chave de API e faturamento — só com decisão e gate próprios.
            </p>
          </div>
          {/* Recursos ainda sem efeito no servidor — marcados como "Em preparação" para não confundir. */}
          {[
            { label: 'Modo Manutenção', desc: 'Bloquear o acesso durante manutenções.' },
            { label: 'Registros Abertos', desc: 'Permitir novos cadastros públicos.' },
          ].map(t => (
            <div key={t.label} className="flex items-center justify-between p-3 bg-gray-50 rounded-xl opacity-80">
              <div>
                <span className="text-sm font-medium text-gray-700">{t.label}</span>
                <p className="text-xs text-gray-400">{t.desc}</p>
              </div>
              <span className="text-[10px] font-bold uppercase tracking-wide bg-amber-100 text-amber-700 px-2 py-1 rounded-full flex-shrink-0 ml-3">Em preparação</span>
            </div>
          ))}
          <div className="pt-2">
            <button onClick={handleSaveSistema} className={`flex items-center px-5 py-2.5 rounded-xl font-bold text-sm transition-all ${sistemaSalvo ? 'bg-green-600 text-white' : 'bg-green-700 text-white hover:bg-green-800'}`}>
              {sistemaSalvo ? <Check size={18} className="mr-2" /> : <Save size={18} className="mr-2" />}
              {sistemaSalvo ? 'Salvo!' : 'Salvar Sistema'}
            </button>
          </div>
        </div>
      )}

      {/* ── ABA APARÊNCIA (página de login) ── */}
      {activeTab === 'aparencia' && (
        <div className="space-y-6">
          <div className="rounded-2xl border p-6" style={{ background: 'var(--tema-card, #ffffff)', borderColor: 'var(--tema-card-borda, #ddd6c6)' }}>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-2xl">
                <h3 className="text-lg font-bold flex items-center" style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>
                  <Palette size={20} className="mr-2" /> Aparência da página de login
                </h3>
                <p className="mt-1 text-sm" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>
                  Esta subpágina edita <strong>somente a tela de entrada</strong>:
                  logomarca, imagem de fundo, card e rodapé. Cada setor tem a própria
                  pré-visualização ao lado dos controles, rolando junto com a página. As cores gerais vêm da{' '}
                  <Link to="/configuracoes/interface" className="font-semibold underline underline-offset-2" style={{ color: 'var(--tema-acento, #1f6630)' }}>
                    Edição da Interface
                  </Link>{' '}
                  (tema atual: <strong>{temaAtual.nome}</strong>) quando a opção abaixo está ligada —
                  mudar o tema lá muda o login aqui, sem retrabalho.
                </p>
              </div>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-4 py-2" style={{ borderColor: 'var(--tema-card-borda, #ddd6c6)', background: 'var(--tema-fundo, #f6f4ef)' }}>
                <input
                  type="checkbox" checked={efetivoLogin.loginUsarTema}
                  onChange={(e) => definirLogin('loginUsarTema', e.target.checked)}
                  className="h-5 w-5 accent-green-700"
                />
                <span className="text-sm font-semibold" style={{ color: 'var(--tema-texto, #1c2b22)' }}>
                  Usar cores da Edição da Interface
                </span>
              </label>
            </div>
            {!efetivoLogin.loginUsarTema && (
              <p className="mt-3 rounded-xl border px-4 py-3 text-sm" style={{ borderColor: 'var(--tema-card-borda, #ddd6c6)', color: 'var(--tema-texto-suave, #57503f)' }}>
                Com a opção desligada, valem as cores do template do card e dos campos abaixo,
                independentes do tema da plataforma.
              </p>
            )}

              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm font-semibold" style={{ color: 'var(--tema-texto, #1c2b22)' }}>
                  Editando: {rotuloAparelho}
                  {dispositivoPrevia !== 'desktop' && (
                    <span className="ml-2 rounded-full bg-green-50 px-2 py-0.5 text-xs font-semibold text-green-800">
                      {aparelhoPersonalizado ? 'personalizado' : 'herdando do Computador'}
                    </span>
                  )}
                </span>
                <div className="flex gap-1" role="group" aria-label="Dispositivo da pré-visualização">
                  {([
                    { id: 'desktop', rotulo: 'Computador', Icone: Monitor },
                    { id: 'tablet', rotulo: 'Tablet', Icone: Tablet },
                    { id: 'celular', rotulo: 'Celular', Icone: Smartphone },
                  ] as const).map(({ id, rotulo, Icone }) => (
                    <button key={id} type="button" aria-pressed={dispositivoPrevia === id} title={rotulo}
                      onClick={() => setDispositivoPrevia(id)}
                      className="grid h-11 w-11 place-items-center rounded-xl border"
                      style={{
                        borderColor: dispositivoPrevia === id ? 'var(--tema-acento, #1f6630)' : 'var(--tema-card-borda, #ddd6c6)',
                        background: dispositivoPrevia === id ? 'var(--tema-fundo, #f6f4ef)' : 'transparent',
                        color: dispositivoPrevia === id ? 'var(--tema-acento, #1f6630)' : 'var(--tema-texto-suave, #57503f)',
                      }}>
                      <Icone size={18} />
                    </button>
                  ))}
                </div>
                <span className="text-xs" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>
                  Configurações independentes por aparelho: o Computador é a base e
                  Tablet/Celular guardam só as diferenças. Prévia em {viewportPrevia.largura}×{viewportPrevia.altura}px.
                </span>
                {dispositivoPrevia !== 'desktop' && aparelhoPersonalizado && (
                  <button type="button" onClick={restaurarAparelhoLogin}
                    className="min-h-11 rounded-xl border px-4 text-sm font-semibold"
                    style={{ borderColor: 'var(--tema-card-borda, #ddd6c6)', color: 'var(--tema-texto, #1c2b22)' }}>
                    Restaurar {rotuloAparelho} (voltar a herdar)
                  </button>
                )}
              </div>
          </div>

          <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_440px]">

              {/* Upload de imagens */}
              <section className="rounded-2xl border p-6" style={{ background: 'var(--tema-card, #ffffff)', borderColor: 'var(--tema-card-borda, #ddd6c6)' }}>
                <h4 className="mb-4 font-bold" style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>Imagens do login</h4>
                <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                  {(['logo', 'bg'] as const).map((target) => {
                    const current = target === 'logo' ? loginLogo : loginBg;
                    const label = target === 'logo' ? 'Logomarca' : 'Imagem de fundo';
                    return (
                      <div key={target}>
                        <span className="mb-1.5 ml-1 block text-xs font-bold uppercase" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>{label}</span>
                        <button
                          type="button"
                          onClick={() => handleImageAreaClick(target)}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) processFile(f, target); }}
                          className="relative flex h-40 w-full flex-col items-center justify-center overflow-hidden rounded-xl border-2 border-dashed transition-all"
                          style={{ borderColor: 'var(--tema-card-borda, #ddd6c6)', background: 'var(--tema-fundo, #f6f4ef)' }}
                        >
                          {current ? (
                            <img src={current} alt={label} className={target === 'logo' ? 'max-h-full max-w-full object-contain p-4' : 'h-full w-full object-cover'} />
                          ) : (
                            <span className="pointer-events-none text-center" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>
                              <Upload size={32} className="mx-auto mb-2" />
                              <span className="block text-sm font-medium">Clique para adicionar</span>
                              <span className="block text-xs">ou arraste uma imagem</span>
                            </span>
                          )}
                        </button>
                        {current && (
                          <div className="mt-2 flex gap-2">
                            <button type="button" onClick={() => handleImageAreaClick(target)} className="min-h-11 rounded-lg px-3 py-1.5 text-xs font-medium" style={{ background: 'var(--tema-fundo, #f6f4ef)', color: 'var(--tema-acento, #1f6630)' }}>
                              <Image size={14} className="mr-1 inline" />Ajustar escala e posição
                            </button>
                            <button type="button" onClick={async () => {
                              localStorage.removeItem(`${PREFIX}login_${target}`);
                              localStorage.removeItem(`${PREFIX}login_${target}_scale`);
                              localStorage.removeItem(`${PREFIX}login_${target}_y`);
                              localStorage.removeItem(`${PREFIX}login_${target}_x`);
                              if (target === 'logo') setLoginLogo(null); else setLoginBg(null);
                              await syncConfigToServer({ [target === 'logo' ? 'loginLogo' : 'loginBg']: '' });
                            }} className="min-h-11 rounded-lg bg-red-50 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-100">
                              <Trash2 size={14} className="mr-1 inline" />Remover
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              <PreviaSetorLogin rotulo="imagens do login" config={configPrevia} tema={temaAtual} viewport={viewportPrevia} />
              {/* Templates */}
              <section className="rounded-2xl border p-6" style={{ background: 'var(--tema-card, #ffffff)', borderColor: 'var(--tema-card-borda, #ddd6c6)' }}>
                <h4 className="font-bold" style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>Template do card de login</h4>
                <p className="mb-4 mt-1 text-sm" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>
                  Define posição, largura, raio e sombra do card{efetivoLogin.loginUsarTema ? '; as cores continuam vindo da Edição da Interface' : ' e as cores do card/botão'}.
                </p>
                <div className="grid auto-rows-fr grid-cols-2 items-stretch gap-4 md:grid-cols-4">
                  {LOGIN_TEMPLATES.map((template) => (
                    <button
                      key={template.id} type="button" aria-pressed={efetivoLogin.loginTemplate === template.id}
                      onClick={() => {
                        const dispositivos = definirLogin('loginTemplate', template.id);
                        syncConfigToServer(dispositivoPrevia === 'desktop'
                          ? { loginTemplate: template.id }
                          : { loginDispositivos: dispositivos });
                      }}
                      className="flex h-full flex-col items-center justify-start rounded-xl border-2 p-4 text-center transition-all"
                      style={{
                        borderColor: efetivoLogin.loginTemplate === template.id ? 'var(--tema-acento, #1f6630)' : 'var(--tema-card-borda, #ddd6c6)',
                        background: efetivoLogin.loginTemplate === template.id ? 'var(--tema-fundo, #f6f4ef)' : 'var(--tema-card, #ffffff)',
                      }}
                    >
                      <span style={{
                        width: '60px', height: '80px', margin: '0 auto 8px', display: 'flex', flexShrink: 0,
                        alignItems: 'center', justifyContent: 'center', fontSize: '10px',
                        borderRadius: template.cardBorderRadius, background: template.cardBackground,
                        boxShadow: template.cardShadow, border: template.cardBorder, color: template.fontColor,
                      }}>Login</span>
                      <span className="block text-sm font-bold" style={{ color: 'var(--tema-texto, #1c2b22)' }}>{template.nome}</span>
                      <span className="mt-1 block min-h-8 text-xs" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>{template.descricao}</span>
                    </button>
                  ))}
                </div>
              </section>

              <PreviaSetorLogin rotulo="template do card" config={configPrevia} tema={temaAtual} viewport={viewportPrevia} />
              {/* Geometria precisa */}
              <section className="rounded-2xl border p-6 space-y-5" style={{ background: 'var(--tema-card, #ffffff)', borderColor: 'var(--tema-card-borda, #ddd6c6)' }}>
                <h4 className="flex items-center gap-2 font-bold" style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>
                  <Move size={16} /> Posição e opacidade do card
                </h4>
                <ControleNumero rotulo="Deslocamento horizontal (X)" unidade="px" min={-200} max={200} valor={efetivoLogin.cardOffsetX}
                  aoMudar={(v) => definirLogin('cardOffsetX', v)} />
                <ControleNumero rotulo="Deslocamento vertical (Y)" unidade="px" min={-150} max={150} valor={efetivoLogin.cardOffsetY}
                  aoMudar={(v) => definirLogin('cardOffsetY', v)} />
                <ControleNumero rotulo="Opacidade do card" unidade="%" min={20} max={100} valor={efetivoLogin.cardOpacity}
                  ajuda="Ajusta somente o fundo do card; campos, textos e tamanho permanecem inalterados."
                  aoMudar={(v) => definirLogin('cardOpacity', v)} />
              </section>

              <PreviaSetorLogin rotulo="posição e opacidade" config={configPrevia} tema={temaAtual} viewport={viewportPrevia} />
              {/* Campos (só sem tema) */}
              <section className="rounded-2xl border p-6" style={{ background: 'var(--tema-card, #ffffff)', borderColor: 'var(--tema-card-borda, #ddd6c6)', opacity: efetivoLogin.loginUsarTema ? 0.65 : 1 }}>
                <h4 className="font-bold" style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>Cores dos campos do login</h4>
                <p className="mb-4 mt-1 text-sm" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>
                  {efetivoLogin.loginUsarTema
                    ? 'Desativado: fundo e borda dos campos vêm da seção “Campos e entradas” da Edição da Interface.'
                    : 'Valem porque as cores da Edição da Interface estão desligadas para o login.'}
                </p>
                <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                  <ControleCor rotulo="Cor de fundo dos campos" valor={efetivoLogin.inputBgColor} desativado={efetivoLogin.loginUsarTema}
                    aoMudar={(v) => definirLogin('inputBgColor', v)} />
                  <ControleCor rotulo="Cor da borda dos campos" valor={efetivoLogin.inputBorderColor} desativado={efetivoLogin.loginUsarTema}
                    aoMudar={(v) => definirLogin('inputBorderColor', v)} />
                </div>
              </section>

              <PreviaSetorLogin rotulo="cores dos campos" config={configPrevia} tema={temaAtual} viewport={viewportPrevia} />
              {/* Rodapé */}
              <section className="rounded-2xl border p-6 space-y-5" style={{ background: 'var(--tema-card, #ffffff)', borderColor: 'var(--tema-card-borda, #ddd6c6)' }}>
                <h4 className="font-bold" style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>Rodapé da página de login</h4>
                <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                  <ControleCor rotulo="Cor de fundo do rodapé" valor={efetivoLogin.footerColor}
                    aoMudar={(v) => definirLogin('footerColor', v)} />
                  <ControleNumero rotulo="Opacidade do rodapé" unidade="%" min={0} max={100} valor={efetivoLogin.footerOpacity}
                    aoMudar={(v) => definirLogin('footerOpacity', v)} />
                </div>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <ControleNumero rotulo="Tamanho da fonte" unidade="px" min={10} max={24} valor={efetivoLogin.footerFontSize}
                    aoMudar={(v) => definirLogin('footerFontSize', v)} />
                  <div>
                    <label htmlFor="aparencia-fonte-rodape" className="mb-1 block text-sm font-medium" style={{ color: 'var(--tema-texto, #1c2b22)' }}>Fonte</label>
                    <select id="aparencia-fonte-rodape" value={efetivoLogin.footerFontFamily}
                      onChange={(e) => definirLogin('footerFontFamily', e.target.value)}
                      className="min-h-11 w-full rounded-xl border-2 p-2.5 text-sm outline-none"
                      style={{ borderColor: 'var(--tema-campo-borda, #ddd6c6)', background: 'var(--tema-campo-fundo, #ffffff)', color: 'var(--tema-campo-texto, #1c2b22)' }}>
                      {['Arial', 'Times New Roman', 'Georgia', 'Verdana', 'Courier New'].map((f) => <option key={f} value={f}>{f}</option>)}
                    </select>
                  </div>
                  <div>
                    <span className="mb-1 block text-sm font-medium" style={{ color: 'var(--tema-texto, #1c2b22)' }}>Negrito</span>
                    <button type="button" aria-pressed={efetivoLogin.footerBold}
                      onClick={() => definirLogin('footerBold', !efetivoLogin.footerBold)}
                      className="min-h-11 w-full rounded-xl border-2 p-2.5 text-sm"
                      style={{
                        borderColor: efetivoLogin.footerBold ? 'var(--tema-acento, #1f6630)' : 'var(--tema-card-borda, #ddd6c6)',
                        background: 'var(--tema-fundo, #f6f4ef)', fontWeight: efetivoLogin.footerBold ? 'bold' : 'normal',
                        color: efetivoLogin.footerBold ? 'var(--tema-acento, #1f6630)' : 'var(--tema-texto-suave, #57503f)',
                      }}>
                      {efetivoLogin.footerBold ? '✓ Negrito' : 'Normal'}
                    </button>
                  </div>
                </div>
                <ControleNumero rotulo="Respiro do rodapé" unidade="" min={20} max={100} valor={efetivoLogin.footerWidth}
                  ajuda="Controla o espaço entre o texto e a borda do rodapé."
                  aoMudar={(v) => definirLogin('footerWidth', v)} />
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    <label htmlFor="aparencia-telefone" className="mb-1 block text-sm font-medium" style={{ color: 'var(--tema-texto, #1c2b22)' }}>Telefone</label>
                    <input id="aparencia-telefone" type="tel" inputMode="tel" autoComplete="tel" placeholder={PLACEHOLDER_TELEFONE} value={efetivoLogin.contactPhone}
                      onChange={(e) => definirLogin('contactPhone', maskPhone(e.target.value))}
                      className="w-full rounded-xl border-2 p-3 outline-none"
                      style={{ borderColor: 'var(--tema-campo-borda, #ddd6c6)', background: 'var(--tema-campo-fundo, #ffffff)', color: 'var(--tema-campo-texto, #1c2b22)' }} />
                  </div>
                  <div>
                    <label htmlFor="aparencia-email" className="mb-1 block text-sm font-medium" style={{ color: 'var(--tema-texto, #1c2b22)' }}>E-mail</label>
                    <input id="aparencia-email" type="text" placeholder="contato@transportadora.com" value={efetivoLogin.contactEmail}
                      onChange={(e) => definirLogin('contactEmail', e.target.value)}
                      className="w-full rounded-xl border-2 p-3 outline-none"
                      style={{ borderColor: 'var(--tema-campo-borda, #ddd6c6)', background: 'var(--tema-campo-fundo, #ffffff)', color: 'var(--tema-campo-texto, #1c2b22)' }} />
                  </div>
                </div>
                <div>
                  <label htmlFor="aparencia-texto-rodape" className="mb-1 block text-sm font-medium" style={{ color: 'var(--tema-texto, #1c2b22)' }}>Texto do rodapé</label>
                  <input id="aparencia-texto-rodape" type="text" placeholder="© 2026 Minha Transportadora. Todos os direitos reservados." value={efetivoLogin.footerText}
                    onChange={(e) => definirLogin('footerText', e.target.value)}
                    className="w-full rounded-xl border-2 p-3 outline-none"
                    style={{ borderColor: 'var(--tema-campo-borda, #ddd6c6)', background: 'var(--tema-campo-fundo, #ffffff)', color: 'var(--tema-campo-texto, #1c2b22)' }} />
                </div>
              </section>

              <PreviaSetorLogin rotulo="rodapé do login" config={configPrevia} tema={temaAtual} viewport={viewportPrevia} />
              <div className="sticky bottom-2 flex justify-end xl:col-span-2">
                <button type="button" onClick={handleSaveFooter}
                  className="inline-flex min-h-11 items-center rounded-xl px-5 py-2.5 text-sm font-bold shadow-lg transition-all"
                  style={{ background: 'var(--tema-botao, #185428)', color: 'var(--tema-botao-texto, #ffffff)' }}>
                  {showSaved ? <Check size={18} className="mr-2" /> : <Save size={18} className="mr-2" />}
                  {showSaved ? 'Salvo!' : 'Salvar aparência do login'}
                </button>
              </div>
          </div>
        </div>
      )}

      {/* Modal de ajuste de imagem: controles à esquerda, card de login
          inteiro à direita para posicionar no espaço real. */}
      {editingTarget && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) setEditingTarget(null); }}>
          <div role="dialog" aria-modal="true" aria-label={`Ajustar ${editingTarget === 'logo' ? 'Logomarca' : 'Imagem de Fundo'}`}
            className="bg-white rounded-xl shadow-xl w-full max-w-6xl max-h-[92vh] overflow-y-auto text-gray-800">
            <div className="flex justify-between items-center p-4 border-b border-gray-100">
              <h3 className="font-bold text-lg">Ajustar {editingTarget === 'logo' ? 'Logomarca' : 'Imagem de Fundo'}</h3>
              <button onClick={() => setEditingTarget(null)} aria-label="Fechar ajuste" className="grid h-11 w-11 place-items-center hover:bg-gray-100 rounded"><X size={20} className="text-gray-500" /></button>
            </div>
            <div className="grid gap-6 p-6 lg:grid-cols-[340px_minmax(0,1fr)]">
              <div className="space-y-4">
                <p className="text-sm text-gray-600">
                  {editingTarget === 'logo'
                    ? 'Veja a logomarca andando no card de login inteiro, no espaço real de posicionamento.'
                    : 'Veja a imagem de fundo atrás do card de login inteiro.'}
                </p>
                {tempImg && (
                  <div className="space-y-4">
                    <div>
                      <div className="flex justify-between text-sm mb-1"><span className="font-medium text-gray-700">Escala</span><span className="text-gray-500">{tempScale}%</span></div>
                      <input type="range" min="10" max="200" value={tempScale} aria-label="Escala da imagem" onChange={e => setTempScale(Number(e.target.value))} className="w-full accent-green-700" />
                    </div>
                    <div>
                      <div className="flex justify-between text-sm mb-1"><span className="font-medium text-gray-700">Posição horizontal</span><span className="text-gray-500">{tempX}px</span></div>
                      <input type="range" min="-160" max="160" value={tempX} aria-label="Posição horizontal da imagem" onChange={e => setTempX(Number(e.target.value))} className="w-full accent-green-700" />
                    </div>
                    <div>
                      <div className="flex justify-between text-sm mb-1"><span className="font-medium text-gray-700">Posição vertical</span><span className="text-gray-500">{tempY}px</span></div>
                      <input type="range" min="-100" max="100" value={tempY} aria-label="Posição vertical da imagem" onChange={e => setTempY(Number(e.target.value))} className="w-full accent-green-700" />
                    </div>
                    <button type="button" onClick={() => { setTempScale(100); setTempX(0); setTempY(0); }}
                      className="min-h-11 rounded-lg border border-gray-300 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50">
                      Centralizar e restaurar escala
                    </button>
                  </div>
                )}
                <input type="file" accept="image/*" className="hidden" id="modalFileInput" onChange={(e) => { const file = e.target.files?.[0]; if (file && editingTarget) processFile(file, editingTarget); e.target.value = ''; }} />
                <button onClick={() => document.getElementById('modalFileInput')?.click()} className="w-full min-h-11 px-4 py-2 border-2 border-dashed border-gray-300 rounded-lg text-gray-500 hover:border-green-500 hover:text-green-700 transition-colors text-sm font-medium">
                  <Upload size={16} className="inline mr-1" /> Selecionar outra imagem
                </button>
              </div>
              <div className="min-w-0">
                {tempImg ? (
                  <PreviaSetorLogin
                    rotulo={editingTarget === 'logo' ? 'logomarca no card de login' : 'fundo no card de login'}
                    tema={temaAtual} viewport={viewportPrevia}
                    config={{
                      ...configPrevia,
                      ...(editingTarget === 'logo'
                        ? { loginLogo: tempImg, loginLogoScale: tempScale, loginLogoX: tempX, loginLogoY: tempY }
                        : { loginBg: tempImg, loginBgScale: tempScale, loginBgY: tempY }),
                    }}
                  />
                ) : (
                  <div className="flex h-64 items-center justify-center rounded-xl border-2 border-dashed border-gray-300 text-center text-gray-400">
                    <div><Upload size={32} className="mx-auto mb-2" /><p className="text-sm">Selecione uma imagem</p></div>
                  </div>
                )}
              </div>
            </div>
            <div className="p-4 bg-gray-50 border-t border-gray-100 flex flex-wrap justify-between items-center gap-2">
              <button onClick={removeImage} className="flex min-h-11 items-center space-x-2 px-4 py-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors text-sm font-medium">
                <Trash2 size={16} /><span>Excluir imagem</span>
              </button>
              <div className="flex space-x-2">
                <button onClick={() => setEditingTarget(null)} className="min-h-11 px-4 py-2 text-gray-600 hover:bg-gray-200 rounded-lg transition-colors text-sm font-medium">Cancelar</button>
                <button onClick={saveImageSettings} disabled={!tempImg} className="flex min-h-11 items-center space-x-2 px-4 py-2 bg-green-700 hover:bg-green-800 disabled:bg-gray-300 text-white rounded-lg transition-colors text-sm font-medium">
                  <Check size={16} /><span>Salvar</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};

function ControleNumero({ rotulo, unidade, min, max, valor, ajuda, aoMudar }: {
  rotulo: string; unidade: string; min: number; max: number; valor: number;
  ajuda?: string; aoMudar: (v: number) => void;
}) {
  const limitar = (v: number) => Math.min(max, Math.max(min, Math.round(v) || 0));
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-3">
        <span className="text-sm font-medium" style={{ color: 'var(--tema-texto, #1c2b22)' }}>{rotulo}</span>
        <span className="flex items-center gap-1 text-sm" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>
          <input
            type="number" min={min} max={max} step={1} value={valor} aria-label={`${rotulo} (valor exato)`}
            onChange={(e) => aoMudar(limitar(Number(e.target.value)))}
            className="w-20 rounded-lg border px-2 py-1 text-right tabular-nums outline-none"
            style={{ borderColor: 'var(--tema-campo-borda, #ddd6c6)', background: 'var(--tema-campo-fundo, #ffffff)', color: 'var(--tema-campo-texto, #1c2b22)' }}
          />
          {unidade}
        </span>
      </div>
      {ajuda && <p className="mb-2 text-xs" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>{ajuda}</p>}
      <input type="range" min={min} max={max} step={1} value={valor} aria-label={rotulo}
        onChange={(e) => aoMudar(limitar(Number(e.target.value)))} className="w-full accent-green-700" />
    </div>
  );
}

function ControleCor({ rotulo, valor, desativado = false, aoMudar }: {
  rotulo: string; valor: string; desativado?: boolean; aoMudar: (v: string) => void;
}) {
  const hexValido = /^#[0-9a-fA-F]{6}$/.test(valor);
  return (
    <div>
      <span className="mb-1 block text-sm font-medium" style={{ color: 'var(--tema-texto, #1c2b22)' }}>{rotulo}</span>
      <div className="flex items-center gap-3">
        <input type="color" value={hexValido ? valor : '#ffffff'} disabled={desativado} aria-label={rotulo}
          onChange={(e) => aoMudar(e.target.value)}
          className="h-12 w-12 cursor-pointer rounded-lg border disabled:cursor-not-allowed"
          style={{ borderColor: 'var(--tema-card-borda, #ddd6c6)' }} />
        <input type="text" value={valor} disabled={desativado} aria-label={`${rotulo} (hexadecimal)`}
          onChange={(e) => { const v = e.target.value.trim(); if (/^#[0-9a-fA-F]{6}$/.test(v)) aoMudar(v.toLowerCase()); }}
          className="w-28 rounded-lg border px-2 py-2 font-mono text-sm uppercase outline-none disabled:opacity-60"
          style={{ borderColor: 'var(--tema-campo-borda, #ddd6c6)', background: 'var(--tema-campo-fundo, #ffffff)', color: 'var(--tema-campo-texto, #1c2b22)' }} />
      </div>
    </div>
  );
}


function InfoPerfil({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">{label}</label>
      <div className="w-full border-2 border-gray-50 rounded-xl p-3 bg-gray-50/70 text-gray-600 min-h-[50px]">
        {value || '—'}
      </div>
    </div>
  );
}

function CampoPerfil({ label, value, onChange, className = '', type = 'text', placeholder }: { label: string; value: string; onChange: (value: string) => void; className?: string; type?: string; placeholder?: string }) {
  return (
    <div className={className}>
      <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">{label}</label>
      <input
        type={type}
        inputMode={type === 'tel' ? 'tel' : undefined}
        autoComplete={type === 'tel' ? 'tel' : undefined}
        placeholder={placeholder}
        className="w-full border-2 border-gray-50 rounded-xl p-3 outline-none focus:border-green-700 bg-gray-50/50"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function GovernancePanel({
  icon,
  title,
  text,
  tone,
  actionHref,
  actionLabel,
  badge,
}: {
  icon: React.ReactNode;
  title: string;
  text: string;
  tone: 'green' | 'blue' | 'amber';
  actionHref?: string;
  actionLabel?: string;
  badge?: string;
}) {
  const toneClass = tone === 'green'
    ? 'bg-green-50 border-green-200 text-green-800'
    : tone === 'blue'
      ? 'bg-blue-50 border-blue-200 text-blue-800'
      : 'bg-amber-50 border-amber-200 text-amber-800';
  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 max-w-3xl space-y-5">
      <div className={`flex items-start gap-3 rounded-xl border p-4 ${toneClass}`}>
        <div className="mt-0.5 flex-shrink-0">{icon}</div>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-bold">{title}</h3>
            {badge && (
              <span className="inline-flex items-center rounded-full bg-white/70 border border-current px-2 py-0.5 text-xs font-semibold">
                {badge}
              </span>
            )}
          </div>
          <p className="mt-1 text-sm">{text}</p>
        </div>
      </div>
      {actionHref && actionLabel && (
        <Link to={actionHref} className="inline-flex items-center px-4 py-2.5 bg-green-700 text-white rounded-xl font-medium text-sm hover:bg-green-800 transition-all">
          {actionLabel}
        </Link>
      )}
    </div>
  );
}
