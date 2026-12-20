import { readFileSync } from 'fs';
import { describe, expect, test } from 'vitest';
const src = readFileSync('src/pages/GerenciamentoViagens.tsx', 'utf8');
describe('Gerenciamento: busca única', () => {
  test('sem seletor duplicado de motorista, busca ampla + status', () => {
    expect(src).not.toContain('rotuloTodos="Todos os Motoristas"');
    expect(src).toContain('Buscar por origem, destino, motorista ou placa...');
    expect(src).toContain('f.motoristaNome, f.placa');
    expect(src).toContain('aria-label="Status"');
  });
});
