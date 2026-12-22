import 'package:flutter/material.dart';

/// Tokens visuais do app do motorista, herdados da plataforma
/// (direção B aprovada em 2026-12-14: sidebar verde-sálvia, fundo areia,
/// cartão branco quente, ação verde escura, foco mostarda).
///
/// Plataforma primeiro, app depois: mesma marca, mesmos estados e mesma
/// geometria — painel e app parecem o mesmo produto. Cor comunica estado
/// ou ação, nunca enfeita item de menu.
abstract final class AppTokens {
  // --- Cores da plataforma (tema claro) ---
  /// Fundo da tela: claro quente (`gray-50` da plataforma).
  static const Color fundo = Color(0xFFE9E1CF);

  /// Superfície/card: branco sobre o fundo quente.
  static const Color superficie = Color(0xFFFFFCF4);

  /// Borda de card/campo (`gray-200`).
  static const Color borda = Color(0xFFD8CDB4);

  /// Texto principal (`gray-900` quente).
  static const Color texto = Color(0xFF232A24);

  /// Texto secundário (`gray-600`).
  static const Color textoSecundario = Color(0xFF47524A);

  /// Ação primária/ativo (`green-700` da marca).
  static const Color primario = Color(0xFF175C3A);

  /// Superfície escura âncora: sidebar do painel / menu do app
  /// (`emerald-800`, verde-petróleo).
  static const Color superficieEscura = Color(0xFF4E6253);

  /// Link/informação: petróleo (`blue-600` remapeado).
  static const Color link = Color(0xFF175C3A);

  /// Campo rebaixado da direção B e foco mostarda.
  static const Color campo = Color(0xFFF2EAD8);
  static const Color foco = Color(0xFF9A6206);

  /// Erro/vencido/pendência que exige ação.
  static const Color erro = Color(0xFFB42318);

  // --- Tema escuro (mesma família quente, sem cinza-azulado) ---
  static const Color fundoEscuro = Color(0xFF141A16);
  static const Color superficieEscuraTema = Color(0xFF1E2821);
  static const Color bordaEscura = Color(0xFF36443A);
  static const Color textoEscuro = Color(0xFFF2EFE4);
  static const Color erroEscuro = Color(0xFFF2B8B5);

  // --- Geometria ---
  /// Raio de botão/campo (`rounded-lg` = 0.625rem da plataforma).
  static const double raio = 10;

  /// Raio de card no app: um pouco maior que no painel, alvo e leitura
  /// em movimento pedem respiro; a família visual é a mesma.
  static const double raioCard = 16;

  /// Raio do menu inferior flutuante (pílula consagrada).
  static const double raioMenu = 28;

  /// Alvo mínimo de toque no app (motorista em movimento, com luva).
  static const double alvoMinimo = 48;

  /// Altura do menu inferior flutuante.
  static const double alturaMenu = 68;

  /// Espaçamento base 8pt.
  static const double espaco = 8;
}

// Tipografia central com fontes maiores para legibilidade — pensado em
// motoristas com baixa visão de perto. Sem cor (o ColorScheme aplica
// onSurface), só tamanhos/pesos.
const TextTheme _appTextTheme = TextTheme(
  titleLarge: TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
  titleMedium: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
  bodyLarge: TextStyle(fontSize: 17),
  bodyMedium: TextStyle(fontSize: 15),
  bodySmall: TextStyle(fontSize: 13),
  labelLarge: TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
);

/// Tema do app a partir dos tokens da plataforma, claro ou escuro.
ThemeData buildAppTheme(Brightness brightness) {
  final isDark = brightness == Brightness.dark;
  final scheme = ColorScheme(
    brightness: brightness,
    primary: isDark ? const Color(0xFF8FD0A8) : AppTokens.primario,
    onPrimary: isDark ? AppTokens.texto : Colors.white,
    onSurfaceVariant: isDark ? const Color(0xFFC8D8CC) : AppTokens.textoSecundario,
    surfaceContainerHighest: isDark ? const Color(0xFF2A382E) : AppTokens.campo,
    errorContainer: isDark ? const Color(0xFF4A2A28) : const Color(0xFFF9DEDC),
    onErrorContainer: isDark ? const Color(0xFFF2B8B5) : AppTokens.erro,
    secondary: AppTokens.link,
    onSecondary: Colors.white,
    error: isDark ? AppTokens.erroEscuro : AppTokens.erro,
    onError: isDark ? AppTokens.texto : Colors.white,
    surface: isDark ? AppTokens.superficieEscuraTema : AppTokens.superficie,
    onSurface: isDark ? AppTokens.textoEscuro : AppTokens.texto,
    outline: isDark ? AppTokens.bordaEscura : AppTokens.borda,
  );

  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    scaffoldBackgroundColor:
        isDark ? AppTokens.fundoEscuro : AppTokens.fundo,
    textTheme: _appTextTheme,
    // Barra superior na superfície escura da marca, como a sidebar.
    appBarTheme: AppBarTheme(
      backgroundColor:
          isDark ? AppTokens.superficieEscuraTema : AppTokens.superficieEscura,
      foregroundColor: Colors.white,
      elevation: 0,
    ),
    elevatedButtonTheme: ElevatedButtonThemeData(
      style: ElevatedButton.styleFrom(
        backgroundColor: AppTokens.primario,
        foregroundColor: Colors.white,
        minimumSize: const Size(0, 52),
        textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppTokens.raio),
        ),
      ),
    ),
    // Links/botões de texto legíveis nos dois temas.
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        foregroundColor: isDark ? Colors.white : AppTokens.primario,
        textStyle: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
        minimumSize: const Size(0, AppTokens.alvoMinimo),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(AppTokens.raio),
        borderSide: BorderSide(color: scheme.outline),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(AppTokens.raio),
        borderSide: const BorderSide(color: AppTokens.primario, width: 2),
      ),
    ),
    cardTheme: CardThemeData(
      color: scheme.surface,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppTokens.raioCard),
        side: BorderSide(color: scheme.outline),
      ),
    ),
    snackBarTheme: const SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: AppTokens.superficieEscura,
      contentTextStyle: TextStyle(color: Colors.white),
    ),
    drawerTheme: DrawerThemeData(backgroundColor: scheme.surface),
    listTileTheme: const ListTileThemeData(
      minTileHeight: AppTokens.alvoMinimo,
    ),
  );
}
