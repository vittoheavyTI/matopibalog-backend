import { describe, expect, it } from 'vitest';
import { acaoTeclaMensagem, inserirQuebraLinha } from './mensagemTeclado';

describe('atalhos do campo de mensagem', () => {
  it('Enter sozinho envia', () => {
    expect(acaoTeclaMensagem({ key: 'Enter' })).toBe('enviar');
  });

  it('Ctrl+Enter quebra a linha sem enviar', () => {
    expect(acaoTeclaMensagem({ key: 'Enter', ctrlKey: true })).toBe('quebra');
  });

  it('Shift+Enter e Cmd+Enter também quebram sem enviar', () => {
    expect(acaoTeclaMensagem({ key: 'Enter', shiftKey: true })).toBe('quebra');
    expect(acaoTeclaMensagem({ key: 'Enter', metaKey: true })).toBe('quebra');
  });

  it('outras teclas e composição IME não fazem nada', () => {
    expect(acaoTeclaMensagem({ key: 'a' })).toBe('nenhuma');
    expect(acaoTeclaMensagem({ key: 'Enter', isComposing: true })).toBe('nenhuma');
  });

  it('insere a quebra na posição do cursor e posiciona depois dela', () => {
    expect(inserirQuebraLinha('antes depois', 5, 5)).toEqual({
      texto: 'antes\n depois',
      cursor: 6,
    });
    expect(inserirQuebraLinha('abcXYZdef', 3, 6)).toEqual({
      texto: 'abc\ndef',
      cursor: 4,
    });
    expect(inserirQuebraLinha('fim', null, null)).toEqual({
      texto: 'fim\n',
      cursor: 4,
    });
  });
});
