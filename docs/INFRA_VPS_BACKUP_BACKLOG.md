# Infraestrutura futura e backup — backlog

Registro de decisão do Jordão (2026-12-11). Este documento é backlog/planejamento:
não autoriza contratação, migração ou implementação imediata.

## VPS futura

- Hoje o sistema roda em vários serviços separados.
- Migrar para uma VPS é o destino considerado correto, mas somente quando o
  sistema começar a gerar receita que sustente o custo e a operação.
- Antes de migrar: comparar custo total, latência, região, backup, monitoramento,
  atualizações de segurança e plano de retorno; migrar com janela planejada e
  validação em produção, sem regressão.

## Backup PostgreSQL organizado

- Enquanto o Supabase estiver no plano gratuito, sem backup utilizável do
  provedor, organizar backup próprio do PostgreSQL, preferencialmente com
  cópia em Drive.
- Requisitos mínimos da implementação futura:
  - dump consistente e agendado, com registro de sucesso/falha e alerta;
  - retenção definida (diários/semanais/mensais) e rotação automática;
  - criptografia do arquivo antes do envio e checksum de integridade;
  - credenciais e chaves fora do repositório, em cofre/variáveis de ambiente;
  - restauração testada periodicamente em ambiente descartável, nunca direto
    em produção, com tempo e resultado registrados;
  - cobertura complementar de Storage e variáveis de ambiente no cofre,
    conforme `registro_backups.md` e `backup_storage_env_vars.md`.
- Nenhum dump, senha, token ou caminho sensível entra no Git; no repositório
  ficam apenas metadados e o procedimento.

## Critério de conclusão

Backup só é considerado pronto depois de uma restauração real testada a partir
da cópia remota, com dados conferidos. VPS só é considerada pronta depois de
deploy, health, fluxos principais e rollback validados.
