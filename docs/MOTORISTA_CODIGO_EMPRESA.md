# Entrada do motorista pelo código da empresa

## Como era

- Cada empresa já tinha um código (`empresas.codigo_convite`, formato
  `MATO-XXXXXX`), visível/copiável/regenerável em Configurações somente por
  quem tem `company.settings.manage` (Administrador/Gestor).
- O código só servia no **autocadastro do app** (motorista vinculado):
  criava uma conta nova já vinculada e autoaprovada.
- Motorista **já cadastrado pela empresa** (painel → Motoristas, conta com
  senha temporária) não tinha onde colocar o código: login web e app só
  pediam e-mail/senha, e tentar o autocadastro com o mesmo e-mail caía em
  "e-mail já cadastrado", sem caminho guiado. Risco de duplicidade se
  usasse outro e-mail.

## Fluxo atual

### Operador (empresa)
1. Cadastra o motorista em **Motoristas** (nome, e-mail, CPF, senha
   temporária). O vínculo com a empresa já nasce feito.
2. Em **Configurações**, copia o **código da empresa** e envia ao motorista
   (WhatsApp etc.). Regenerar o código invalida o anterior na hora —
   só Administrador/Gestor (`company.settings.manage`).

### Motorista
1. Na tela de entrada **do app** (motorista não acessa a plataforma/painel
   web), toca em **"Sou motorista — tenho código da empresa"**.
2. Digita o código; o sistema identifica e mostra o nome da empresa para
   ele confirmar.
3. Informa o **e-mail que a empresa cadastrou + CPF** e define a própria
   senha. O cadastro prévio é ativado (senha temporária limpa), sem criar
   conta duplicada.
4. Faz login normalmente. Termos pendentes seguem o fluxo existente.

Quem ainda **não** foi cadastrado pela empresa continua podendo se
autocadastrar no app com o código (fluxo anterior, inalterado).

## Segurança

- O código sozinho não dá acesso: a reivindicação exige código + e-mail +
  CPF do cadastro prévio.
- Conta já ativada (`senha_temporaria=false`) nunca é tomada por este
  fluxo — login normal ou recuperação de senha. Repetir a reivindicação
  não duplica nada (409 "já ativado").
- Empresa suspensa/cancelada/arquivada não aceita vínculo; motorista
  inativo é barrado; CPF divergente não ativa.
- Rate-limit estrito por IP nas duas etapas (10 falhas/15 min).
- Geração do código com CSPRNG (`crypto.randomInt`), antes `Math.random`.
- Notificação ao motorista e aos responsáveis (`drivers.view`) na ativação.
- Sem migration: usa `codigo_convite` e `senha_temporaria` existentes.

## Endpoints

- `POST /auth/motorista/codigo` `{ codigo_convite }` → `{ empresa_nome }`
- `POST /auth/motorista/reivindicar`
  `{ codigo_convite, email, cpf, senha }` → ativa o cadastro prévio

## Plataforma sem entrada de motorista (2026-12-15)

- A opção "Sou motorista — tenho código da empresa" saiu da página de
  login da plataforma e a rota web `/motorista-codigo` só redireciona ao
  login. A ativação pelo código continua **somente no app**, pelos mesmos
  endpoints abaixo.
- Login de conta `tipo='motorista'` vindo do painel web
  (`client_type='web'` ou Origin do painel) é recusado com 403 orientando
  usar o aplicativo, antes de emitir sessão. App atual (`android`/`ios`) e
  APK legado (sem `client_type` e sem Origin de navegador) não são
  afetados. O `ProtectedRoute` do painel já barrava não-admin na UI.
