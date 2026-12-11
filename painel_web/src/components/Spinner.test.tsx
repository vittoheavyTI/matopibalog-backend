import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Spinner } from './Spinner';
import fs from 'node:fs';
import path from 'node:path';

// Leitura do CSS global para travar a regressão do reduced-motion.
const cssGlobal = fs.readFileSync(path.resolve(__dirname, '..', 'index.css'), 'utf8');

describe('Spinner', () => {
  it('expõe status acessível e usa a classe isenta do corte de movimento', () => {
    render(<Spinner size={18} label="Carregando notificações" />);
    const spinner = screen.getByRole('status', { name: 'Carregando notificações' });
    expect(spinner.className).toContain('spinner-matopiba');
    expect(spinner.style.width).toBe('18px');
  });

  it('reduced-motion desacelera o indicador em vez de cortá-lo para 0.01ms', () => {
    // Regressão: o corte global fazia a "rodinha" girar estranha/parecer
    // travada nas notificações e no login (Windows com animações reduzidas).
    expect(cssGlobal).toContain('.spinner-matopiba');
    expect(cssGlobal).toMatch(/\.animate-spin,\s*\.animate-pulse\s*\{\s*animation-duration: 2\.4s !important;/);
    expect(cssGlobal).toContain('@keyframes spinner-matopiba-girar');
  });
});
