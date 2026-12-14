// painel_web/src/utils/auditoriaOperadoresPdf.ts
// PDF padronizado da Auditoria de Operadores: mesmo cabeçalho de identidade
// dos demais relatórios (empresa do gerador × super-admin), tabela numerada
// e rodapé com página/total. Exporta só os eventos recebidos (a tela busca
// até o teto da API e avisa truncamento — nunca finge completude).

import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { desenharBrandingRelatorio } from './relatorioBranding';

export interface EventoAuditoriaPdf {
  created_at: string;
  empresa_id?: string | null;
  empresa_nome?: string | null;
  actor_name?: string | null;
  actor_user_id?: string | null;
  actor_role?: string | null;
  action: string;
  module: string;
  entity_type?: string | null;
  entity_id?: string | null;
  method: string;
  path: string;
  status_code: number;
  success: boolean;
  reason?: string | null;
  ip?: string | null;
}

export function formatarQuandoAuditoria(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export async function gerarPdfAuditoriaOperadores(input: {
  eventos: EventoAuditoriaPdf[];
  total: number;
  filtrosTexto: string;
  geradoPor?: string | null;
  isSuperAdmin?: boolean;
  empresaNome?: string | null;
}): Promise<void> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  await desenharBrandingRelatorio(doc, {
    geradoPor: input.geradoPor,
    isSuperAdmin: input.isSuperAdmin,
    empresaNome: input.empresaNome,
  });

  doc.setFontSize(15).setFont('helvetica', 'bold').setTextColor(0, 0, 0);
  doc.text('AUDITORIA DE OPERADORES', 148, 38, { align: 'center' });
  doc.setFontSize(9).setFont('helvetica', 'normal');
  doc.text(input.filtrosTexto, 14, 46);
  const truncado = input.eventos.length < input.total;
  doc.text(
    truncado
      ? `Registros neste PDF: ${input.eventos.length} de ${input.total} (truncado — refine o período ou os filtros).`
      : `Registros neste PDF: ${input.eventos.length} de ${input.total}.`,
    14, 52,
  );

  autoTable(doc, {
    startY: 56,
    head: [['#', 'Quando', 'Empresa', 'Quem', 'Papel', 'Ação', 'Módulo', 'Entidade', 'Rota', 'Status', 'Resultado', 'Motivo', 'IP']],
    body: input.eventos.map((e, i) => [
      String(i + 1),
      formatarQuandoAuditoria(e.created_at),
      e.empresa_nome || (e.empresa_id ? String(e.empresa_id).slice(0, 8) : 'Plataforma'),
      e.actor_name || e.actor_user_id || 'Sistema',
      e.actor_role || '-',
      e.action,
      e.module,
      e.entity_id ? `${e.entity_type || e.module} ${String(e.entity_id).slice(0, 8)}` : (e.entity_type || '-'),
      `${e.method} ${e.path}`,
      String(e.status_code),
      e.success ? 'Sucesso' : 'Falha',
      e.reason || '-',
      e.ip || '-',
    ]),
    headStyles: { fillColor: [23, 102, 58], textColor: 255, fontSize: 7.5 },
    bodyStyles: { fontSize: 7.5 },
    alternateRowStyles: { fillColor: [245, 247, 244] },
    didDrawPage: (data) => {
      const pagina = (doc as any).getNumberOfPages?.() || data.pageNumber;
      doc.setFontSize(7.5).setFont('helvetica', 'normal').setTextColor(107, 114, 128);
      doc.text(`Página ${data.pageNumber} de ${pagina} — Auditoria de Operadores — Matopiba Log`, 283, 202, { align: 'right' });
      doc.setTextColor(0, 0, 0);
    },
  });

  doc.save(`auditoria-operadores-${new Date().toISOString().split('T')[0]}.pdf`);
}
