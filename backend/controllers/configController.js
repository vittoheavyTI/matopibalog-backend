const supabase = require('../config/supabase');
const { gerarCodigoConvite } = require('../utils/codigoConvite');
const { mesclarConfigEmpresa } = require('../utils/configEmpresaMerge');
const { sanitizarLoginDispositivos } = require('../utils/configDispositivos');
const { carregarPortalGovernanca, permissaoUsuario, PERMISSOES_PORTAL } = require('../services/portalGovernanceService');

// Autorização de EDIÇÃO dos dados da empresa. O JWT não carrega `permissoes`
// (só o corpo de /auth/login e /auth/me carregam), então a autoridade é re-lida
// do banco — mesma fonte usada por carregarPortalGovernanca. Backend nega admin
// sem permissão de configurações; super-admin sempre pode. Não é segurança só de
// frontend (a tela apenas desabilita o botão).
async function podeEditarEmpresa(req) {
  if (req.user?.is_super_admin === true) return true;
  const uid = req.user?.uid;
  if (!uid) return false;
  try {
    const { data } = await supabase
      .from('usuarios')
      .select('tipo, is_super_admin, permissoes')
      .eq('id', uid)
      .maybeSingle();
    const usuario = data || { tipo: req.user?.role, permissoes: null };
    return permissaoUsuario(usuario, PERMISSOES_PORTAL.empresa);
  } catch {
    // Fail-closed: sem confirmar a permissão, não autoriza a escrita.
    return false;
  }
}

// Whitelist de campos de APARÊNCIA (únicos que a tela de login precisa, sem auth).
// `whatsapp_suporte` entra aqui de propósito: é um contato PÚBLICO (canal comercial/
// suporte único), usado pelos CTAs de /planos, /cadastro e no card de plano
// bloqueado para montar links wa.me. É só um número de contato — não é segredo.
// email_suporte/telefone_suporte seguem cobertos por contactEmail/contactPhone.
const APPEARANCE_KEYS = [
  'loginLogo', 'loginLogoScale', 'loginLogoY', 'loginLogoX', 'loginBg', 'loginBgScale', 'loginBgY',
  'loginTemplate', 'footerText', 'contactPhone', 'contactEmail', 'footerColor',
  'footerOpacity', 'footerFontSize', 'footerBold', 'footerFontFamily', 'footerWidth',
  'footerHeight', 'inputBgColor', 'inputBorderColor', 'whatsapp_suporte',
  // Título/subtítulo do login, relação com a Edição da Interface e geometria
  // do card — sem isto a prévia (admin) divergia do login público real.
  'loginTitulo', 'loginSubtitulo', 'loginUsarTema', 'cardOpacity',
  'cardOffsetX', 'cardOffsetY',
  // Diferenças por aparelho (tablet/celular) sobre a base do Computador.
  // Vive no mesmo blob JSON de aparência — sem migration.
  'loginDispositivos',
  // Mapa embutido da Mesa de Frete: escolha do super-admin replicada a
  // todos os clientes (só o provedor, sem chave/segredo). Padrão OSM.
  'mapa_mesa'
];

// Mapa da Mesa: whitelist fechada. Google exigiria chave/faturamento
// (gate do dono) e NÃO é aceito aqui — valor fora da lista vira OSM.
function sanitizarMapaMesa(valor) {
  return { provedor: valor?.provedor === 'desligado' ? 'desligado' : 'osm' };
}

// Campos extras que o admin logado usa (preview + empresa + impressoras + sidebar)
const ADMIN_EXTRA_KEYS = ['cardOffsetX', 'cardOffsetY', 'printers', 'sidebarLogo', 'sidebarLogoScale', 'sidebarLogoY'];

// Config de SISTEMA — só super-admin (PainelConfigSistema)
const SYSTEM_KEYS = ['nome_sistema', 'email_suporte', 'whatsapp_suporte', 'telefone_suporte', 'trial_dias', 'manutencao', 'registros_abertos', 'mapa_mesa'];

// Cache em memória da config pública do login (aparência, sem segredo):
// medido em produção ~1,1–1,4s e ~100KB por montagem da tela de login.
// 60s de TTL + invalidação na escrita; Cache-Control acompanha para o
// navegador/CDN reaproveitar. Erro/vazio nunca entra no cache.
let cachePublico = { expira: 0, dados: null };
function invalidarCachePublico() { cachePublico = { expira: 0, dados: null }; }

// Monta objeto só com as chaves permitidas (whitelist — nunca blacklist)
function pick(obj, keys) {
  const out = {};
  for (const k of keys) {
    if (obj[k] !== undefined) out[k] = obj[k];
  }
  return out;
}


exports.getCodigoConvite = async (req, res) => {
  try {
    const { data: usuario } = await supabase
      .from('usuarios')
      .select('empresa_id')
      .eq('id', req.user.uid)
      .single();

    if (!usuario?.empresa_id) {
      return res.status(404).json({ message: 'Empresa não encontrada para este usuário.' });
    }

    const { data: empresa, error } = await supabase
      .from('empresas')
      .select('codigo_convite')
      .eq('id', usuario.empresa_id)
      .single();

    if (error || !empresa) {
      return res.status(404).json({ message: 'Empresa não encontrada.' });
    }

    res.json({ codigo_convite: empresa.codigo_convite });
  } catch (err) {
    res.status(500).json({ message: 'Erro ao buscar código de convite.' });
  }
};

exports.regenerarCodigoConvite = async (req, res) => {
  try {
    const { data: usuario } = await supabase
      .from('usuarios')
      .select('empresa_id')
      .eq('id', req.user.uid)
      .single();

    if (!usuario?.empresa_id) {
      return res.status(404).json({ message: 'Empresa não encontrada para este usuário.' });
    }

    let novoCodigo = null;
    for (let tentativa = 0; tentativa < 5; tentativa++) {
      const candidato = gerarCodigoConvite();
      const { data: existente } = await supabase
        .from('empresas').select('id').eq('codigo_convite', candidato).maybeSingle();
      if (!existente) { novoCodigo = candidato; break; }
    }

    if (!novoCodigo) {
      return res.status(500).json({ message: 'Não foi possível gerar um código único. Tente novamente.' });
    }

    const { error } = await supabase
      .from('empresas')
      .update({ codigo_convite: novoCodigo })
      .eq('id', usuario.empresa_id);

    if (error) throw error;

    res.json({ codigo_convite: novoCodigo, message: 'Código regenerado com sucesso.' });
  } catch (err) {
    res.status(500).json({ message: 'Erro ao regenerar código de convite.' });
  }
};

exports.get = async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('configuracoes')
      .select('dados')
      .eq('id', 1)
      .single();

    // Tolera linha inexistente (PGRST116) — responde {} em vez de 500
    if (error && error.code !== 'PGRST116') throw error;
    const dados = data?.dados || {};

    // Aparência + preview + empresa + impressoras (nunca os segredos por padrão)
    const resposta = pick(dados, [...APPEARANCE_KEYS, ...ADMIN_EXTRA_KEYS]);
    if (resposta.loginDispositivos !== undefined) {
      resposta.loginDispositivos = sanitizarLoginDispositivos(resposta.loginDispositivos);
    }
    if (resposta.mapa_mesa !== undefined) {
      resposta.mapa_mesa = sanitizarMapaMesa(resposta.mapa_mesa);
    }

    // Config de sistema SÓ para super-admin.
    // Não expor integracao_*/segredos aqui; Integrações terá endpoint mascarado próprio.
    if (req.user?.is_super_admin) {
      Object.assign(resposta, pick(dados, SYSTEM_KEYS));
    }

    res.json(resposta);
  } catch (err) {
    res.status(500).json({ message: 'Erro ao carregar configurações.' });
  }
};

exports.getPublic = async (req, res) => {
  if (cachePublico.dados && cachePublico.expira > Date.now()) {
    res.set('Cache-Control', 'public, max-age=60');
    return res.json(cachePublico.dados);
  }
  try {
    const { data, error } = await supabase
      .from('configuracoes')
      .select('dados')
      .eq('id', 1)
      .single();

    if (error) {
      return res.status(200).json({});
    }
    // Sem auth → SOMENTE aparência (nada de empresa, impressoras ou segredos)
    const publico = pick(data?.dados || {}, APPEARANCE_KEYS);
    if (publico.loginDispositivos !== undefined) {
      publico.loginDispositivos = sanitizarLoginDispositivos(publico.loginDispositivos);
    }
    if (publico.mapa_mesa !== undefined) {
      publico.mapa_mesa = sanitizarMapaMesa(publico.mapa_mesa);
    }
    cachePublico = { expira: Date.now() + 60_000, dados: publico };
    res.set('Cache-Control', 'public, max-age=60');
    res.json(publico);
  } catch (err) {
    res.status(200).json({});
  }
};

exports.update = async (req, res) => {
  try {
    // Busca linha atual para preservar empresa_id e mesclar dados existentes.
    // A linha id=1 é GLOBAL da plataforma: antes da migration 157 ela tem
    // uma empresa "dona" (empresa_id NOT NULL legado) e o dono é preservado;
    // depois da 157, empresa_id é NULL de propósito e continua NULL — nunca
    // reatribuir a linha à empresa de quem salva.
    const { data: current, error: erroLeitura } = await supabase
      .from('configuracoes')
      .select('empresa_id, dados')
      .eq('id', 1)
      .maybeSingle();
    // Falha de leitura NÃO é "linha inexistente": sem o estado atual, gravar
    // reatribuiria a linha global à empresa de quem salva e apagaria o merge
    // (dados atuais virariam {}). Aborta sem escrever.
    if (erroLeitura) throw erroLeitura;

    let empresaId = current ? (current.empresa_id ?? null) : undefined;

    // Linha id=1 ainda não existe: empresa do usuário autenticado, se houver
    // (pré-157 a coluna é NOT NULL; pós-157 nasce sem dona).
    if (empresaId === undefined) {
      const { data: usuario, error: erroUsuario } = await supabase
        .from('usuarios')
        .select('empresa_id')
        .eq('id', req.user.uid)
        .maybeSingle();
      if (erroUsuario) throw erroUsuario;
      empresaId = usuario?.empresa_id ?? null;
    }

    // Merge: preserva campos existentes que não vieram no payload
    // Isso evita que um save parcial (ex: só aparência) apague outros campos (ex: printers, company)
    // Merge defensivo: ignora null/undefined do payload para não apagar config
    // existente por um save parcial/corrida (ex: loginLogo:null enviado antes do
    // GET terminar). Remoção intencional chega como string vazia '' e é preservada.
    const dadosAtuais = current?.dados || {};
    const dadosMesclados = { ...dadosAtuais };
    for (const [chave, valor] of Object.entries(req.body || {})) {
      if (valor !== null && valor !== undefined) dadosMesclados[chave] = valor;
    }
    // Diferenças por aparelho sempre sanitizadas na escrita (objeto vazio =
    // restaurar todos os aparelhos menores para herdar do Computador).
    if (req.body && req.body.loginDispositivos !== undefined && req.body.loginDispositivos !== null) {
      dadosMesclados.loginDispositivos = sanitizarLoginDispositivos(req.body.loginDispositivos);
    }
    if (req.body && req.body.mapa_mesa !== undefined && req.body.mapa_mesa !== null) {
      dadosMesclados.mapa_mesa = sanitizarMapaMesa(req.body.mapa_mesa);
    }

    const { error } = await supabase
      .from('configuracoes')
      .upsert({
        id: 1,
        dados: dadosMesclados,
        atualizado_em: new Date(),
        empresa_id: empresaId
      });

    if (error) {
      // Pré-157 sem empresa para a primeira linha: NOT NULL legado (23502)
      // vira o mesmo 400 de antes, não 500.
      if (error.code === '23502') {
        return res.status(400).json({ message: 'Não foi possível determinar empresa_id para salvar configurações.' });
      }
      throw error;
    }
    invalidarCachePublico();
    res.json({ message: 'Configurações salvas com sucesso.' });
  } catch (err) {
    console.error('Erro ao salvar configuracoes:', err);
    res.status(500).json({ message: 'Erro ao salvar configurações.' });
  }
};

// Dados da empresa (por empresa) — substitui o 'company' do blob global id=1 (#16/#32)
exports.getEmpresaConfig = async (req, res) => {
  try {
    if (!req.empresa_id) return res.json({});
    const { data, error } = await supabase
      .from('empresas')
      .select('config_empresa')
      .eq('id', req.empresa_id)
      .single();
    if (error) throw error;
    res.json(data?.config_empresa || {});
  } catch (err) {
    console.error('Erro ao carregar dados da empresa:', err);
    res.status(500).json({ message: 'Erro ao carregar dados da empresa.' });
  }
};

exports.updateEmpresaConfig = async (req, res) => {
  try {
    if (!req.empresa_id) return res.status(400).json({ message: 'Empresa não encontrada.' });
    if (!(await podeEditarEmpresa(req))) {
      return res.status(403).json({ message: 'Seu perfil não tem permissão para alterar os dados da empresa.' });
    }
    // Read-merge-write per-tenant: preserva as demais chaves de config_empresa. A
    // logomarca (config_empresa.logomarca) e os dados da empresa convivem sem se
    // apagar quando salvos separadamente. Escopo por empresa_id (multi-tenant).
    const { data: atual, error: readErr } = await supabase
      .from('empresas')
      .select('config_empresa')
      .eq('id', req.empresa_id)
      .single();
    if (readErr) throw readErr;

    const merged = mesclarConfigEmpresa(atual?.config_empresa, req.body);
    const { error } = await supabase
      .from('empresas')
      .update({ config_empresa: merged })
      .eq('id', req.empresa_id);
    if (error) throw error;
    res.json({ message: 'Dados da empresa salvos.' });
  } catch (err) {
    console.error('Erro ao salvar dados da empresa:', err);
    res.status(500).json({ message: 'Erro ao salvar dados da empresa.' });
  }
};

exports.getPortalGovernanca = async (req, res) => {
  try {
    const resultado = await carregarPortalGovernanca(supabase, {
      empresaId: req.empresa_id,
      usuarioId: req.user?.uid,
      user: req.user,
    });
    res.json(resultado);
  } catch (err) {
    console.error('Erro ao carregar governanca do portal:', err.message || err);
    res.status(500).json({ message: 'Erro ao carregar governança do portal.' });
  }
};

