// Login independente por aparelho: sanitização das diferenças tablet/celular.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizarLoginDispositivos } = require('../utils/configDispositivos');

test('mantém só campos conhecidos e primitivos, por aparelho', () => {
  assert.deepEqual(
    sanitizarLoginDispositivos({
      celular: { loginTemplate: 'minimalista', cardOpacity: 80, loginLogo: 'data:x', foo: 1, cardOffsetX: { a: 1 } },
      tablet: { footerText: 'Oi' },
      desktop: { cardOpacity: 10 },
    }),
    { celular: { loginTemplate: 'minimalista', cardOpacity: 80 }, tablet: { footerText: 'Oi' } },
  );
});

test('entrada inválida vira objeto vazio (herda tudo do Computador)', () => {
  assert.deepEqual(sanitizarLoginDispositivos(null), {});
  assert.deepEqual(sanitizarLoginDispositivos('lixo'), {});
  assert.deepEqual(sanitizarLoginDispositivos({ celular: {} }), {});
});
