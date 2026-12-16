# Conector WhatsApp isolado

Futuro serviço separado para cliente/campanha quando houver VPS. No piloto
de suporte (2026-12-16), Baileys roda dentro do backend atual por decisão
de Jordão. Este esqueleto continua sem dependência real, sessão ou número.

Regras: uma sessão por canal (suporte/empresa/campanha), segredo fora do
painel, webhook HMAC para o backend, fila com ritmo humano, pausa em
restrição/denúncia, quarentena de desconhecido e auditoria sem corpo em log.

<!-- CI: reexecutar SEC-1 apos flake -->
