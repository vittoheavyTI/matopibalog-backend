import React from 'react';

/**
 * Indicador de carregamento único da plataforma.
 *
 * Trilha completa + arco (não é um "C" solto): mesmo parado, lê como
 * carregamento. A animação vive em `.spinner-matopiba` (index.css), que é
 * isenta do corte global de `prefers-reduced-motion` — lá ela apenas
 * desacelera, porque indicador de progresso não é decoração: sem movimento
 * o operador conclui que travou.
 */
export const Spinner: React.FC<{
  size?: number;
  className?: string;
  label?: string;
}> = ({ size = 24, className = '', label = 'Carregando' }) => (
  <span
    role="status"
    aria-label={label}
    className={`spinner-matopiba ${className}`}
    style={{ width: size, height: size }}
  />
);
