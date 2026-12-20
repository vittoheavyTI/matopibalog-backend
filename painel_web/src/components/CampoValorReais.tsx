import React from 'react';
import { exibicaoReaisDeNumerico, mascaraReaisDeDigitos } from '../utils/valorReais';

// Campo de valor em reais com máscara automática: o operador digita
// os números e o campo organiza em 1.234,56. `valor`/`aoMudar`
// trabalham com a string numérica ("1234.56"), igual aos campos
// antigos, então cálculo e backend não mudam.
export const CampoValorReais: React.FC<{
  id?: string;
  valor: string;
  aoMudar: (numerico: string) => void;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}> = ({ id, valor, aoMudar, className, placeholder = '0,00', disabled, ariaLabel }) => (
  <input
    id={id}
    className={className}
    value={exibicaoReaisDeNumerico(valor)}
    onChange={(e) => aoMudar(mascaraReaisDeDigitos(e.target.value).numerico)}
    placeholder={placeholder}
    disabled={disabled}
    aria-label={ariaLabel}
    inputMode="numeric"
    autoComplete="off"
  />
);
