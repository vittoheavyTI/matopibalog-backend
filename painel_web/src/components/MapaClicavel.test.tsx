import { describe, expect, it } from 'vitest';
import { act, render } from '@testing-library/react';
import { MapaClicavel } from './MapaClicavel';

describe('MapaClicavel — Ctrl + rodinha', () => {
  it('amplia e reduz com Ctrl, prevenindo o zoom da página; sem Ctrl não mexe', () => {
    const { container } = render(
      <MapaClicavel pontos={[{ latitude: -12.15, longitude: -45.8, rotulo: 'Origem' }]} />,
    );
    const mapa = container.querySelector('[data-mapa-zoom]') as HTMLElement;
    expect(mapa).not.toBeNull();
    const zoomInicial = Number(mapa.dataset.mapaZoom);

    // Sem Ctrl: rolagem normal da página, zoom do mapa intacto.
    const semCtrl = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
    act(() => { mapa.dispatchEvent(semCtrl); });
    expect(semCtrl.defaultPrevented).toBe(false);
    expect(Number(mapa.dataset.mapaZoom)).toBe(zoomInicial);

    // Ctrl + rodinha para cima: amplia e impede o zoom do navegador
    // (listener nativo passive:false — regressão de produção 2026-12-20).
    const ampliar = new WheelEvent('wheel', {
      deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true, clientX: 400, clientY: 160,
    });
    act(() => { mapa.dispatchEvent(ampliar); });
    expect(ampliar.defaultPrevented).toBe(true);
    expect(Number(mapa.dataset.mapaZoom)).toBe(zoomInicial + 1);
    expect(container.querySelector('img')?.getAttribute('src')).toContain(`/${zoomInicial + 1}/`);

    // Ctrl + rodinha para baixo: volta ao zoom anterior.
    const reduzir = new WheelEvent('wheel', {
      deltaY: 100, ctrlKey: true, bubbles: true, cancelable: true, clientX: 400, clientY: 160,
    });
    act(() => { mapa.dispatchEvent(reduzir); });
    expect(reduzir.defaultPrevented).toBe(true);
    expect(Number(mapa.dataset.mapaZoom)).toBe(zoomInicial);
  });
});
