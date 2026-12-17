// Atalhos dos campos de mensagem (ticket e Conversas), pedido de Jordão
// em 2026-12-17: Enter envia; Ctrl+Enter (e Shift+Enter) quebra a linha
// sem enviar. O botão/ícone Enviar continua funcionando igual.
export type TeclaMensagem = {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
};

export type AcaoTeclaMensagem = 'enviar' | 'quebra' | 'nenhuma';

export function acaoTeclaMensagem(tecla: TeclaMensagem): AcaoTeclaMensagem {
  if (tecla.key !== 'Enter' || tecla.isComposing) return 'nenhuma';
  if (tecla.ctrlKey || tecla.metaKey || tecla.shiftKey || tecla.altKey) return 'quebra';
  return 'enviar';
}

// Ctrl+Enter não quebra linha sozinho no textarea: insere o \n na posição
// do cursor (substituindo a seleção, se houver) e devolve onde o cursor
// deve ficar.
export function inserirQuebraLinha(
  texto: string,
  inicio: number | null,
  fim: number | null,
): { texto: string; cursor: number } {
  const de = inicio ?? texto.length;
  const ate = fim ?? de;
  return {
    texto: `${texto.slice(0, de)}\n${texto.slice(ate)}`,
    cursor: de + 1,
  };
}
