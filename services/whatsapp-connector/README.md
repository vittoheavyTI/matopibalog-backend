# Conector WhatsApp isolado

Serviço separado do backend principal. Engine recomendada: Baileys atrás da
interface `WhatsAppEngine`, após gate de infra/custo e leitura do QR pelo dono.
Nenhuma dependência real, sessão ou número neste esqueleto.

Regras: uma sessão por canal (suporte/empresa/campanha), segredo fora do
painel, webhook HMAC para o backend, fila com ritmo humano, pausa em
restrição/denúncia, quarentena de desconhecido e auditoria sem corpo em log.
