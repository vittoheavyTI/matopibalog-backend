const mensagemSenha = 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.';
bool senhaValida(String senha) =>
    senha.length >= 8 && RegExp(r'[A-Za-zÀ-ÿ]').hasMatch(senha) && RegExp(r'\d').hasMatch(senha);
