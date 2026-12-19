import React from 'react';

// Mesmo desenho do splash estático do index.html (cartão suave nas cores do
// tema salvo), para a troca HTML → React não gerar flash nem verde forte.
const logoCompleta = (): string | null => {
  try {
    return localStorage.getItem('matopibalog_login_logo') || localStorage.getItem('matopibalog_logo');
  } catch { return null; }
};

export const SplashInicial: React.FC = () => {
  const logo = logoCompleta();
  return (
  <div
    role="status"
    aria-label="Carregando a página"
    style={{
      minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'var(--tema-fundo, #f6f4ef)', padding: '16px', boxSizing: 'border-box',
      fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    }}
  >
    <style>{`
      @keyframes splashDesliza { from { transform: translateX(-30%); } to { transform: translateX(175%); } }
      .splash-barra-inicial i { animation: splashDesliza 1.15s ease-in-out infinite alternate; }
      @media (prefers-reduced-motion: reduce) { .splash-barra-inicial i { animation: none; width: 100% !important; } }
    `}</style>
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px',
      background: 'var(--tema-card, #ffffff)', border: '1px solid var(--tema-borda, #ddd6c6)',
      borderRadius: '22px', padding: '32px 40px', boxShadow: '0 18px 45px rgba(28,43,34,.10)',
      maxWidth: 'min(92vw, 360px)', width: '100%', boxSizing: 'border-box', textAlign: 'center',
    }}>
      {logo ? (
        <img src={logo} alt="Matopiba Log" style={{ display: 'block', maxWidth: '260px', maxHeight: '120px', width: 'auto', height: 'auto', objectFit: 'contain' }} />
      ) : (
        <>
          <span aria-hidden="true" style={{
            display: 'grid', placeItems: 'center', width: '56px', height: '56px', borderRadius: '18px',
            background: 'var(--tema-botao, #185428)', color: 'var(--tema-botao-texto, #ffffff)',
            fontWeight: 800, fontSize: '18px', letterSpacing: '.02em',
          }}>ML</span>
          <p style={{ fontSize: '19px', fontWeight: 800, color: 'var(--tema-texto-titulo, #1c2b22)', margin: '2px 0 0' }}>Matopiba Log</p>
        </>
      )}
      <p style={{ fontSize: '13px', color: 'var(--tema-texto-suave, #57503f)', margin: 0 }}>Carregando a página</p>
      <span className="splash-barra-inicial" aria-hidden="true" style={{
        width: '160px', maxWidth: '70%', height: '4px', borderRadius: '999px',
        background: 'var(--tema-borda, #ddd6c6)', overflow: 'hidden', marginTop: '8px', display: 'block',
      }}>
        <i style={{ display: 'block', height: '100%', width: '42%', borderRadius: '999px', background: 'var(--tema-acento, #1f6630)' }} />
      </span>
    </div>
  </div>
);
};
