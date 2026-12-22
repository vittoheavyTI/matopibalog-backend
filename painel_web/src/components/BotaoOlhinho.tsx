import { Eye, EyeOff } from 'lucide-react';
// Olhinho padrão acessível: só ícone visível, nome acessível por aria-label.
export default function BotaoOlhinho({ visivel, aoAlternar, className = '' }: { visivel: boolean; aoAlternar: () => void; className?: string }) {
  return (
    <button type="button" onClick={aoAlternar} aria-pressed={visivel}
      aria-label={visivel ? 'Ocultar senha' : 'Mostrar senha'} title={visivel ? 'Ocultar senha' : 'Mostrar senha'}
      className={`absolute inset-y-0 right-0 flex min-w-11 items-center justify-center px-3 text-slate-500 hover:text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600 ${className}`}>
      {visivel ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}
    </button>
  );
}
