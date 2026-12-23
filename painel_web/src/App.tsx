import { useEffect, Suspense } from 'react';
import { lazyComRecarga } from './utils/lazyComRecarga';
import { BrowserRouter as Router, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { SuperAdminRoute } from './components/SuperAdminRoute';
import { PermissionRoute } from './components/PermissionRoute';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { SplashInicial } from './components/SplashInicial';
import { CarregandoRota } from './components/CarregandoRota';
const PortalApp = lazyComRecarga(() => import('./portal/PortalApp'));
const PartnerApp = lazyComRecarga(() => import('./partner/PartnerApp'));
const SolicitacoesEmbarcador = lazyComRecarga(() => import('./pages/SolicitacoesEmbarcador').then(m => ({ default: m.SolicitacoesEmbarcador })));
const Login = lazyComRecarga(() => import('./pages/Login').then(m => ({ default: m.Login })));
const Dashboard = lazyComRecarga(() => import('./pages/Dashboard').then(m => ({ default: m.Dashboard })));
const Motoristas = lazyComRecarga(() => import('./pages/Motoristas').then(m => ({ default: m.Motoristas })));
const Relatorios = lazyComRecarga(() => import('./pages/Relatorios').then(m => ({ default: m.Relatorios })));
const AuditoriaOperadores = lazyComRecarga(() => import('./pages/AuditoriaOperadores').then(m => ({ default: m.AuditoriaOperadores })));
const Rentabilidade = lazyComRecarga(() => import('./pages/Rentabilidade'));
const AcertoMotoristas = lazyComRecarga(() => import('./pages/AcertoMotoristas').then(m => ({ default: m.AcertoMotoristas })));
const TorreControle = lazyComRecarga(() => import('./pages/TorreControle').then(m => ({ default: m.TorreControle })));
const MesaFrete = lazyComRecarga(() => import('./pages/MesaFrete').then(m => ({ default: m.MesaFrete })));
const IntegridadeOperacional = lazyComRecarga(() => import('./pages/IntegridadeOperacional').then(m => ({ default: m.IntegridadeOperacional })));
const GerenciamentoViagens = lazyComRecarga(() => import('./pages/GerenciamentoViagens').then(m => ({ default: m.GerenciamentoViagens })));
const ResumoMotorista = lazyComRecarga(() => import('./pages/ResumoMotorista').then(m => ({ default: m.ResumoMotorista })));
const Usuarios = lazyComRecarga(() => import('./pages/Usuarios').then(m => ({ default: m.Usuarios })));
const PerfisPermissoes = lazyComRecarga(() => import('./pages/PerfisPermissoes').then(m => ({ default: m.PerfisPermissoes })));
const Configuracoes = lazyComRecarga(() => import('./pages/Configuracoes').then(m => ({ default: m.Configuracoes })));
const MinhaConta = lazyComRecarga(() => import('./pages/MinhaConta').then(m => ({ default: m.MinhaConta })));
const EdicaoInterface = lazyComRecarga(() => import('./pages/EdicaoInterface').then(m => ({ default: m.EdicaoInterface })));
const Integracoes = lazyComRecarga(() => import('./pages/Integracoes').then(m => ({ default: m.Integracoes })));
const Operacional = lazyComRecarga(() => import('./pages/Operacional').then(m => ({ default: m.Operacional })));
const Frota = lazyComRecarga(() => import('./pages/Frota').then(m => ({ default: m.Frota })));
const OperationCampaigns = lazyComRecarga(() => import('./pages/OperationCampaigns').then(m => ({ default: m.OperationCampaigns })));
const RedeParceiros = lazyComRecarga(() => import('./pages/RedeParceiros').then(m => ({ default: m.RedeParceiros })));
const PainelEmpresas = lazyComRecarga(() => import('./pages/PainelEmpresas').then(m => ({ default: m.PainelEmpresas })));
const PainelEmpresaDetalhe = lazyComRecarga(() => import('./pages/PainelEmpresaDetalhe').then(m => ({ default: m.PainelEmpresaDetalhe })));
const PainelPlanos = lazyComRecarga(() => import('./pages/PainelPlanos').then(m => ({ default: m.PainelPlanos })));
const PainelFuncionalidades = lazyComRecarga(() => import('./pages/PainelFuncionalidades').then(m => ({ default: m.PainelFuncionalidades })));
const PainelContratos = lazyComRecarga(() => import('./pages/PainelContratos').then(m => ({ default: m.PainelContratos })));
const PainelBilling = lazyComRecarga(() => import('./pages/PainelBilling').then(m => ({ default: m.PainelBilling })));
const PainelPromocoes = lazyComRecarga(() => import('./pages/PainelPromocoes').then(m => ({ default: m.PainelPromocoes })));
const PainelMotoristas = lazyComRecarga(() => import('./pages/PainelMotoristas').then(m => ({ default: m.PainelMotoristas })));
const PainelFinanceiro = lazyComRecarga(() => import('./pages/PainelFinanceiro').then(m => ({ default: m.PainelFinanceiro })));
const PainelNotificacoes = lazyComRecarga(() => import('./pages/PainelNotificacoes').then(m => ({ default: m.PainelNotificacoes })));
const PainelTermosLGPD = lazyComRecarga(() => import('./pages/PainelTermosLGPD').then(m => ({ default: m.PainelTermosLGPD })));
const PlanosPublicos = lazyComRecarga(() => import('./pages/PlanosPublicos').then(m => ({ default: m.PlanosPublicos })));
const CadastroPublico = lazyComRecarga(() => import('./pages/CadastroPublico').then(m => ({ default: m.CadastroPublico })));
const EmailConfirmado = lazyComRecarga(() => import('./pages/EmailConfirmado').then(m => ({ default: m.EmailConfirmado })));
const MinhasFaturas = lazyComRecarga(() => import('./pages/MinhasFaturas').then(m => ({ default: m.MinhasFaturas })));
const ReformaTributaria = lazyComRecarga(() => import('./pages/ReformaTributaria').then(m => ({ default: m.ReformaTributaria })));
const FiscalOperacional = lazyComRecarga(() => import('./pages/FiscalOperacional').then(m => ({ default: m.FiscalOperacional })));
const SaudeOperacao = lazyComRecarga(() => import('./pages/SaudeOperacao').then(m => ({ default: m.SaudeOperacao })));
const Assinaturas = lazyComRecarga(() => import('./pages/Assinaturas').then(m => ({ default: m.Assinaturas })));
const AssinarDocumento = lazyComRecarga(() => import('./pages/Assinaturas').then(m => ({ default: m.AssinarDocumento })));
const Tickets = lazyComRecarga(() => import('./pages/Tickets').then(m => ({ default: m.Tickets })));
const Conversas = lazyComRecarga(() => import('./pages/Conversas').then(m => ({ default: m.Conversas })));
const RedefinirSenha = lazyComRecarga(() => import('./pages/RedefinirSenha').then(m => ({ default: m.RedefinirSenha })));
const TrocarSenhaObrigatoria = lazyComRecarga(() => import('./pages/TrocarSenhaObrigatoria').then(m => ({ default: m.TrocarSenhaObrigatoria })));
const PaginaNaoEncontrada = lazyComRecarga(() => import('./pages/PaginaNaoEncontrada').then(m => ({ default: m.PaginaNaoEncontrada })));
const TermosPendentes = lazyComRecarga(() => import('./pages/TermosPendentes').then(m => ({ default: m.TermosPendentes })));


// Rotas públicas não esperam a restauração de sessão: com token velho no
// navegador, o formulário de login (e planos/cadastro) aparece de imediato,
// sem aguardar /auth/me + refresh + retry. A invariante R1A continua intacta:
// rota protegida só renderiza após /auth/me autoritativo (ProtectedRoute).
const ROTAS_PUBLICAS = new Set([
  '/login', '/reset-password', '/planos', '/cadastro', '/confirmado',
]);

const AppRoutes = () => {
  const { inicializando } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    const hash = window.location.hash;
    if (hash.includes('type=recovery') && hash.includes('access_token=')) {
      navigate(`/reset-password${hash}`, { replace: true });
    }
  }, [navigate]);

  // Só a restauração inicial mostra splash — mesmo cartão suave do
  // index.html, nas cores do tema salvo (sem verde forte nem flash).
  // Pós-login/revalidação mantêm a tela atual montada.
  if (inicializando && !ROTAS_PUBLICAS.has(location.pathname)) return <SplashInicial />;

  return (
    <Suspense fallback={<CarregandoRota />}>
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/reset-password" element={<RedefinirSenha />} />
      {/* Troca obrigatória para usuário logado com senha_temporaria=true.
          Fica FORA do ProtectedRoute (alvo do redirecionamento); a guarda de
          sessão é feita dentro do próprio componente. */}
      <Route path="/trocar-senha" element={<TrocarSenhaObrigatoria />} />
      {/* Termos LGPD pendentes: fica FORA do ProtectedRoute para evitar loop.
          A guarda de sessão + redirecionamento é feita no ProtectedRoute e
          no próprio componente. */}
      <Route path="/termos-pendentes" element={<TermosPendentes />} />
      <Route path="/planos" element={<PlanosPublicos />} />
      <Route path="/cadastro" element={<CadastroPublico />} />
      <Route path="/assinar/:token" element={<AssinarDocumento />} />
      <Route path="/confirmado" element={<EmailConfirmado />} />
      {/* Motorista não acessa a plataforma: entrada só pelo app. Link antigo cai no login. */}
      <Route path="/motorista-codigo" element={<Navigate to="/login" replace />} />
      
      <Route path="/" element={
        <ProtectedRoute>
          <Layout />
        </ProtectedRoute>
      }>
        <Route index element={<Dashboard />} />
        <Route path="motoristas" element={<PermissionRoute permission="drivers.view"><Motoristas /></PermissionRoute>} />
        <Route path="relatorios" element={<PermissionRoute permission="reports.financial.view"><Relatorios /></PermissionRoute>} />
        {/* Auditoria de Operadores: audit.view (admin/gestor/gerentes);
            permissions.manage como transição pré-migration 106. Menu igual. */}
        <Route path="relatorios/auditoria-operadores" element={<PermissionRoute permissions={['audit.view', 'permissions.manage']}><AuditoriaOperadores /></PermissionRoute>} />
        <Route path="relatorios/viagens" element={<PermissionRoute permission="freight.view"><GerenciamentoViagens /></PermissionRoute>} />
        <Route path="relatorios/resumo" element={<PermissionRoute permission="reports.financial.view"><ResumoMotorista /></PermissionRoute>} />
        <Route path="relatorios/rentabilidade" element={<PermissionRoute permission="reports.financial.view"><Rentabilidade /></PermissionRoute>} />
        <Route path="relatorios/acerto-motoristas" element={<PermissionRoute permission="reports.financial.view"><AcertoMotoristas /></PermissionRoute>} />
        {/* BUG-003 — o menu escondia por permissão mas a ROTA ficava aberta: quem
            não tinha a capability via a tela (vazia, porque o backend nega os dados)
            em vez de um "acesso restrito" honesto. Guarda alinhada ao item de menu. */}
        <Route path="relatorios/torre-controle" element={<PermissionRoute permission="reports.operational.view"><TorreControle /></PermissionRoute>} />
        <Route path="mesa-frete" element={<PermissionRoute permission="freight.create"><MesaFrete /></PermissionRoute>} />
        <Route path="integridade-operacional" element={<PermissionRoute permission="compliance.view"><IntegridadeOperacional /></PermissionRoute>} />
        {/* Rota Inteligente virou etapa da Mesa de Frete; rota antiga redireciona. */}
        <Route path="rota" element={<Navigate to="/mesa-frete" replace />} />
        <Route path="admins" element={<PermissionRoute permission="users.view"><Usuarios /></PermissionRoute>} />
        <Route path="perfis-permissoes" element={<PermissionRoute permission="permissions.manage"><PerfisPermissoes /></PermissionRoute>} />
        <Route path="operacional" element={<PermissionRoute permission="estrutura_operacional.gerenciar"><Operacional /></PermissionRoute>} />
        <Route path="frota" element={<PermissionRoute permission="fleet.view"><Frota /></PermissionRoute>} />
        <Route path="campanhas-escoamento" element={<PermissionRoute permission="campaign.view"><OperationCampaigns /></PermissionRoute>} />
        <Route path="rede-parceiros" element={<PermissionRoute permission="partner_network.view"><RedeParceiros /></PermissionRoute>} />
        <Route
          path="solicitacoes-embarcadores"
          element={(
            <PermissionRoute permission="shipper_portal.requests.review">
              <SolicitacoesEmbarcador />
            </PermissionRoute>
          )}
        />
        <Route path="painel-administrativo">
          {/* Visão Geral era redundante com Dashboard/Financeiro/Empresas
              (decisão de Jordão, 2026-12-16): rota antiga e índice do painel
              redirecionam para o Dashboard, sem quebrar links salvos. */}
          <Route index element={<Navigate to="/" replace />} />
          <Route path="visao-geral" element={<Navigate to="/" replace />} />
          <Route path="empresas" element={<SuperAdminRoute><PainelEmpresas /></SuperAdminRoute>} />
          <Route path="empresas/:id" element={<SuperAdminRoute><PainelEmpresaDetalhe /></SuperAdminRoute>} />
          <Route path="operacional" element={<SuperAdminRoute><Operacional /></SuperAdminRoute>} />
          <Route path="planos" element={<SuperAdminRoute><ErrorBoundary><PainelPlanos /></ErrorBoundary></SuperAdminRoute>} />
          <Route path="funcionalidades" element={<SuperAdminRoute><ErrorBoundary><PainelFuncionalidades /></ErrorBoundary></SuperAdminRoute>} />
          <Route path="contratos" element={<SuperAdminRoute><ErrorBoundary><PainelContratos /></ErrorBoundary></SuperAdminRoute>} />
          <Route path="billing" element={<SuperAdminRoute><ErrorBoundary><PainelBilling /></ErrorBoundary></SuperAdminRoute>} />
          <Route path="promocoes" element={<SuperAdminRoute><ErrorBoundary><PainelPromocoes /></ErrorBoundary></SuperAdminRoute>} />
          <Route path="assinaturas" element={<Navigate to="../financeiro?aba=assinaturas" replace />} />
          <Route path="usuarios" element={<SuperAdminRoute><Usuarios /></SuperAdminRoute>} />
          <Route path="motoristas" element={<SuperAdminRoute><PainelMotoristas /></SuperAdminRoute>} />
          {/* PainelRelatorios era só 4 cartões para /relatorios e /relatorios/resumo,
              sem função própria nem item de menu: deep link redireciona (Frente A). */}
          <Route path="relatorios" element={<Navigate to="/relatorios" replace />} />
          <Route path="financeiro" element={<SuperAdminRoute><PainelFinanceiro /></SuperAdminRoute>} />
          {/* Config. Sistema virou a aba "Sistema" dentro de Configurações. Rota antiga
              redireciona para não quebrar links salvos. */}
          <Route path="configuracoes" element={<Navigate to="/configuracoes" replace />} />
          <Route path="notificacoes" element={<SuperAdminRoute><PainelNotificacoes /></SuperAdminRoute>} />
          <Route path="termos-lgpd" element={<SuperAdminRoute><PainelTermosLGPD /></SuperAdminRoute>} />
          <Route path="faturas" element={<Navigate to="../financeiro?aba=faturas" replace />} />
        </Route>
        <Route path="assinaturas" element={<PermissionRoute permissions={['documents.manage', 'company.settings.manage']}><Assinaturas /></PermissionRoute>} />
        <Route path="integracoes" element={<PermissionRoute permissions={['company.settings.manage', 'finance.tax.manage']}><Integracoes /></PermissionRoute>} />
        <Route path="contratacao" element={<Navigate to="/minhas-faturas?aba=contratacao" replace />} />
        {/* Hub com duas autoridades (useAreaAuthority): finanças OU contratação.
            Autônomo recebe finance.saas.view no resolver; super-admin passa e a
            própria página o redireciona ao Financeiro da plataforma. */}
        <Route path="minhas-faturas" element={<PermissionRoute permissions={['finance.saas.view', 'company.settings.manage']}><MinhasFaturas /></PermissionRoute>} />
        {/* Preparo da reforma tributária (jan/2027): permissão própria
            finance.tax.view, com fallback de leitura do financeiro
            operacional enquanto a migration 096 não é aplicada. */}
        <Route path="financeiro/fiscal" element={<PermissionRoute permissions={['finance.tax.view', 'finance.operational.view']}><FiscalOperacional /></PermissionRoute>} />
        <Route path="financeiro/reforma-tributaria" element={<PermissionRoute permissions={['finance.tax.view', 'finance.operational.view']}><ReformaTributaria /></PermissionRoute>} />
        <Route path="saude-operacao" element={<SuperAdminRoute><SaudeOperacao /></SuperAdminRoute>} />
        {/* Tickets/SLA (Lote 7): cliente abre/acompanha no próprio escopo;
            fila é do analista (tickets.view_all) e do super-admin — a API
            recorta, a rota só exige sessão. Modo trabalho (?modo=trabalho)
            abre em outra aba sem sidebar, mesmas permissões. */}
        <Route path="tickets" element={<Tickets />} />
        <Route path="tickets/:id" element={<Tickets />} />
        <Route path="conversas" element={<PermissionRoute permissions={['conversations.view', 'conversations.support', 'tickets.view_all']}><Conversas /></PermissionRoute>} />
        {/* Minha conta: próprio usuário, sem permissão extra (todos os perfis). */}
        <Route path="minha-conta" element={<MinhaConta />} />
        <Route path="configuracoes" element={<PermissionRoute permission="company.settings.view"><Configuracoes /></PermissionRoute>} />
        {/* Edição da Interface é exclusiva do super admin (dono da plataforma):
            cliente não vê a aba em Configurações nem acessa a rota direta. */}
        <Route path="configuracoes/interface" element={<SuperAdminRoute><EdicaoInterface /></SuperAdminRoute>} />
        <Route path="*" element={<PaginaNaoEncontrada />} />
      </Route>

      <Route path="/viagens" element={<Navigate to="/relatorios/viagens" replace />} />
      <Route path="/resumo" element={<Navigate to="/relatorios/resumo" replace />} />

      <Route path="*" element={<PaginaNaoEncontrada />} />
    </Routes>
    </Suspense>
  );
};

function App() {
  return (
    <Router>
      {/* ErrorBoundary na raiz: erro de chunk/renderização de qualquer página
          (inclusive portal/parceiro/login) mostra tela de erro com recarga,
          nunca página em branco. Dentro do Layout há outro, por rota. */}
      <ErrorBoundary>
      <Suspense fallback={<CarregandoRota />}>
      <Routes>
        {/* Portal do Embarcador (E3.5). Fica FORA do AuthProvider interno de
            propósito: o embarcador é um usuário externo e não deve nem disparar
            `/auth/me` da transportadora, muito menos herdar sessão/tenant dela.
            O portal traz o próprio provider de sessão e o próprio cliente HTTP.
            As duas árvores coexistem sem se misturar. */}
        <Route path="/portal/embarcador/*" element={<PortalApp />} />
        {/* Área do parceiro: mesma separação do portal do embarcador — sessão
            própria, cliente HTTP próprio, nenhuma navegação interna. */}
        <Route path="/portal/parceiro/*" element={<PartnerApp />} />
        <Route
          path="*"
          element={(
            <AuthProvider>
              <AppRoutes />
            </AuthProvider>
          )}
        />
      </Routes>
      </Suspense>
      </ErrorBoundary>
    </Router>
  );
}

export default App;
