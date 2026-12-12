import { useEffect, lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { SuperAdminRoute } from './components/SuperAdminRoute';
import { PermissionRoute } from './components/PermissionRoute';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { SplashInicial } from './components/SplashInicial';
import { CarregandoRota } from './components/CarregandoRota';
const PortalApp = lazy(() => import('./portal/PortalApp'));
const PartnerApp = lazy(() => import('./partner/PartnerApp'));
const SolicitacoesEmbarcador = lazy(() => import('./pages/SolicitacoesEmbarcador').then(m => ({ default: m.SolicitacoesEmbarcador })));
const Login = lazy(() => import('./pages/Login').then(m => ({ default: m.Login })));
const Dashboard = lazy(() => import('./pages/Dashboard').then(m => ({ default: m.Dashboard })));
const Motoristas = lazy(() => import('./pages/Motoristas').then(m => ({ default: m.Motoristas })));
const Relatorios = lazy(() => import('./pages/Relatorios').then(m => ({ default: m.Relatorios })));
const Rentabilidade = lazy(() => import('./pages/Rentabilidade'));
const AcertoMotoristas = lazy(() => import('./pages/AcertoMotoristas').then(m => ({ default: m.AcertoMotoristas })));
const TorreControle = lazy(() => import('./pages/TorreControle').then(m => ({ default: m.TorreControle })));
const MesaFrete = lazy(() => import('./pages/MesaFrete').then(m => ({ default: m.MesaFrete })));
const GerenciamentoViagens = lazy(() => import('./pages/GerenciamentoViagens').then(m => ({ default: m.GerenciamentoViagens })));
const ResumoMotorista = lazy(() => import('./pages/ResumoMotorista').then(m => ({ default: m.ResumoMotorista })));
const Usuarios = lazy(() => import('./pages/Usuarios').then(m => ({ default: m.Usuarios })));
const PerfisPermissoes = lazy(() => import('./pages/PerfisPermissoes').then(m => ({ default: m.PerfisPermissoes })));
const Configuracoes = lazy(() => import('./pages/Configuracoes').then(m => ({ default: m.Configuracoes })));
const EdicaoInterface = lazy(() => import('./pages/EdicaoInterface').then(m => ({ default: m.EdicaoInterface })));
const Integracoes = lazy(() => import('./pages/Integracoes').then(m => ({ default: m.Integracoes })));
const Operacional = lazy(() => import('./pages/Operacional').then(m => ({ default: m.Operacional })));
const Frota = lazy(() => import('./pages/Frota').then(m => ({ default: m.Frota })));
const OperationCampaigns = lazy(() => import('./pages/OperationCampaigns').then(m => ({ default: m.OperationCampaigns })));
const RedeParceiros = lazy(() => import('./pages/RedeParceiros').then(m => ({ default: m.RedeParceiros })));
const PainelVisaoGeral = lazy(() => import('./pages/PainelVisaoGeral').then(m => ({ default: m.PainelVisaoGeral })));
const PainelEmpresas = lazy(() => import('./pages/PainelEmpresas').then(m => ({ default: m.PainelEmpresas })));
const PainelPlanos = lazy(() => import('./pages/PainelPlanos').then(m => ({ default: m.PainelPlanos })));
const PainelFuncionalidades = lazy(() => import('./pages/PainelFuncionalidades').then(m => ({ default: m.PainelFuncionalidades })));
const PainelContratos = lazy(() => import('./pages/PainelContratos').then(m => ({ default: m.PainelContratos })));
const PainelBilling = lazy(() => import('./pages/PainelBilling').then(m => ({ default: m.PainelBilling })));
const PainelPromocoes = lazy(() => import('./pages/PainelPromocoes').then(m => ({ default: m.PainelPromocoes })));
const PainelMotoristas = lazy(() => import('./pages/PainelMotoristas').then(m => ({ default: m.PainelMotoristas })));
const PainelRelatorios = lazy(() => import('./pages/PainelRelatorios').then(m => ({ default: m.PainelRelatorios })));
const PainelFinanceiro = lazy(() => import('./pages/PainelFinanceiro').then(m => ({ default: m.PainelFinanceiro })));
const PainelNotificacoes = lazy(() => import('./pages/PainelNotificacoes').then(m => ({ default: m.PainelNotificacoes })));
const PainelTermosLGPD = lazy(() => import('./pages/PainelTermosLGPD').then(m => ({ default: m.PainelTermosLGPD })));
const PlanosPublicos = lazy(() => import('./pages/PlanosPublicos').then(m => ({ default: m.PlanosPublicos })));
const CadastroPublico = lazy(() => import('./pages/CadastroPublico').then(m => ({ default: m.CadastroPublico })));
const EmailConfirmado = lazy(() => import('./pages/EmailConfirmado').then(m => ({ default: m.EmailConfirmado })));
const MinhasFaturas = lazy(() => import('./pages/MinhasFaturas').then(m => ({ default: m.MinhasFaturas })));
const ReformaTributaria = lazy(() => import('./pages/ReformaTributaria').then(m => ({ default: m.ReformaTributaria })));
const RedefinirSenha = lazy(() => import('./pages/RedefinirSenha').then(m => ({ default: m.RedefinirSenha })));
const TrocarSenhaObrigatoria = lazy(() => import('./pages/TrocarSenhaObrigatoria').then(m => ({ default: m.TrocarSenhaObrigatoria })));
const TermosPendentes = lazy(() => import('./pages/TermosPendentes').then(m => ({ default: m.TermosPendentes })));


const AppRoutes = () => {
  const { inicializando } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    const hash = window.location.hash;
    if (hash.includes('type=recovery') && hash.includes('access_token=')) {
      navigate(`/reset-password${hash}`, { replace: true });
    }
  }, [navigate]);

  // Só a restauração inicial mostra splash — mesmo cartão suave do
  // index.html, nas cores do tema salvo (sem verde forte nem flash).
  // Pós-login/revalidação mantêm a tela atual montada.
  if (inicializando) return <SplashInicial />;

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
      <Route path="/confirmado" element={<EmailConfirmado />} />
      
      <Route path="/" element={
        <ProtectedRoute>
          <Layout />
        </ProtectedRoute>
      }>
        <Route index element={<Dashboard />} />
        <Route path="motoristas" element={<Motoristas />} />
        <Route path="relatorios" element={<Relatorios />} />
        <Route path="relatorios/viagens" element={<GerenciamentoViagens />} />
        <Route path="relatorios/resumo" element={<ResumoMotorista />} />
        <Route path="relatorios/rentabilidade" element={<PermissionRoute permission="reports.financial.view"><Rentabilidade /></PermissionRoute>} />
        <Route path="relatorios/acerto-motoristas" element={<PermissionRoute permission="reports.financial.view"><AcertoMotoristas /></PermissionRoute>} />
        {/* BUG-003 — o menu escondia por permissão mas a ROTA ficava aberta: quem
            não tinha a capability via a tela (vazia, porque o backend nega os dados)
            em vez de um "acesso restrito" honesto. Guarda alinhada ao item de menu. */}
        <Route path="relatorios/torre-controle" element={<PermissionRoute permission="reports.operational.view"><TorreControle /></PermissionRoute>} />
        <Route path="mesa-frete" element={<PermissionRoute permission="freight.create"><MesaFrete /></PermissionRoute>} />
        {/* Rota Inteligente virou etapa da Mesa de Frete; rota antiga redireciona. */}
        <Route path="rota" element={<Navigate to="/mesa-frete" replace />} />
        <Route path="admins" element={<Usuarios />} />
        <Route path="perfis-permissoes" element={<PermissionRoute permission="permissions.manage"><PerfisPermissoes /></PermissionRoute>} />
        <Route path="operacional" element={<Operacional />} />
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
          <Route index element={<Navigate to="visao-geral" replace />} />
          <Route path="visao-geral" element={<SuperAdminRoute><PainelVisaoGeral /></SuperAdminRoute>} />
          <Route path="empresas" element={<SuperAdminRoute><PainelEmpresas /></SuperAdminRoute>} />
          <Route path="operacional" element={<SuperAdminRoute><Operacional /></SuperAdminRoute>} />
          <Route path="planos" element={<SuperAdminRoute><ErrorBoundary><PainelPlanos /></ErrorBoundary></SuperAdminRoute>} />
          <Route path="funcionalidades" element={<SuperAdminRoute><ErrorBoundary><PainelFuncionalidades /></ErrorBoundary></SuperAdminRoute>} />
          <Route path="contratos" element={<SuperAdminRoute><ErrorBoundary><PainelContratos /></ErrorBoundary></SuperAdminRoute>} />
          <Route path="billing" element={<SuperAdminRoute><ErrorBoundary><PainelBilling /></ErrorBoundary></SuperAdminRoute>} />
          <Route path="promocoes" element={<SuperAdminRoute><ErrorBoundary><PainelPromocoes /></ErrorBoundary></SuperAdminRoute>} />
          <Route path="assinaturas" element={<Navigate to="../financeiro?aba=assinaturas" replace />} />
          <Route path="usuarios" element={<SuperAdminRoute><Usuarios /></SuperAdminRoute>} />
          <Route path="motoristas" element={<SuperAdminRoute><PainelMotoristas /></SuperAdminRoute>} />
          <Route path="relatorios" element={<SuperAdminRoute><PainelRelatorios /></SuperAdminRoute>} />
          <Route path="financeiro" element={<SuperAdminRoute><PainelFinanceiro /></SuperAdminRoute>} />
          {/* Config. Sistema virou a aba "Sistema" dentro de Configurações. Rota antiga
              redireciona para não quebrar links salvos. */}
          <Route path="configuracoes" element={<Navigate to="/configuracoes" replace />} />
          <Route path="notificacoes" element={<SuperAdminRoute><PainelNotificacoes /></SuperAdminRoute>} />
          <Route path="termos-lgpd" element={<SuperAdminRoute><PainelTermosLGPD /></SuperAdminRoute>} />
          <Route path="faturas" element={<Navigate to="../financeiro?aba=faturas" replace />} />
        </Route>
        <Route path="integracoes" element={<SuperAdminRoute><Integracoes /></SuperAdminRoute>} />
        <Route path="contratacao" element={<Navigate to="/minhas-faturas?aba=contratacao" replace />} />
        <Route path="minhas-faturas" element={<MinhasFaturas />} />
        {/* Preparo da reforma tributária (jan/2027): permissão própria
            finance.tax.view, com fallback de leitura do financeiro
            operacional enquanto a migration 096 não é aplicada. */}
        <Route path="financeiro/reforma-tributaria" element={<PermissionRoute permissions={['finance.tax.view', 'finance.operational.view']}><ReformaTributaria /></PermissionRoute>} />
        <Route path="configuracoes" element={<Configuracoes />} />
        <Route path="configuracoes/interface" element={<EdicaoInterface />} />
      </Route>

      <Route path="/viagens" element={<Navigate to="/relatorios/viagens" replace />} />
      <Route path="/resumo" element={<Navigate to="/relatorios/resumo" replace />} />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
  );
};

function App() {
  return (
    <Router>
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
    </Router>
  );
}

export default App;
