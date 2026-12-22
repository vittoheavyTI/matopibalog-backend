// Um card por cadeia de re-chamadas (Chamadas recentes e acompanhamento
// do gestor). O backend já agrupa (listarChamadas e recentes do gestor);
// esta é a mesma regra no cliente, como defesa: se a API devolver cada
// tentativa como item (backend antigo, janela cortada), a tela continua
// mostrando um card só — o da tentativa vigente, com estado/contadores/
// ações dela — e as anteriores dentro de historico_tentativas +
// total_tentativas, sem perder auditoria.
//
// Ligação robusta pré/pós-migration 145: coluna chamada_anterior_id,
// marcador na observação de lançamento ou ids do historico_tentativas
// já montado pelo backend. Ramificação (duas filhas da mesma anterior)
// colapsa igual: vigente é a maior tentativa (desempate: cabeça da
// cadeia, depois a mais recente).

export type TentativaHistorico = {
  id?: string | null;
  tentativa_numero: number;
  chamada_anterior_id?: string | null;
  resultado_anterior?: string | null;
  created_at?: string | null;
  decidida_em?: string | null;
  expires_at?: string | null;
  status_efetivo: string | null;
  necessarios: number;
  confirmados: number;
  pendentes?: number | null;
  recusadas?: number | null;
  expirada_sem_resposta?: boolean;
};

export type ItemCadeia = {
  id: string;
  tipo?: string | null;
  tentativa_numero?: number | null;
  chamada_anterior_id?: string | null;
  resultado_anterior?: string | null;
  observacao_lancamento?: string | null;
  historico_tentativas?: TentativaHistorico[] | null;
  total_tentativas?: number | null;
  tentativas_expiradas_sem_resposta?: number | null;
  status?: string | null;
  status_efetivo?: string | null;
  caminhoes_necessarios?: number | null;
  confirmados?: number | null;
  pendentes?: number | null;
  recusadas?: number | null;
  aguardando_resposta?: number | null;
  recusados?: number | null;
  created_at?: string | null;
  decidida_em?: string | null;
  expires_at?: string | null;
};

export type ComCadeia<T extends ItemCadeia> = T & {
  cadeia_id: string;
  vigente_id: string;
  total_tentativas: number;
  tentativas_ids: string[];
  historico_tentativas: TentativaHistorico[];
  tentativas_expiradas_sem_resposta: number;
};

const num = (v: unknown): number | null =>
  v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const texto = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null;

export function ligacaoDaChamada(item: ItemCadeia): {
  tentativa_numero: number;
  chamada_anterior_id: string | null;
  resultado_anterior: string | null;
} {
  const m = /\[rechamada tentativa:(\d+) anterior:([\w-]+) resultado_anterior:([\w-]+)\]/
    .exec(String(item.observacao_lancamento || ''));
  return {
    tentativa_numero: num(item.tentativa_numero) || (m ? Number(m[1]) : 1),
    chamada_anterior_id: texto(item.chamada_anterior_id) || (m ? m[2] : null),
    resultado_anterior: texto(item.resultado_anterior) || (m ? m[3] : null),
  };
}

function entradaHistorico(item: ItemCadeia): TentativaHistorico {
  const ligacao = ligacaoDaChamada(item);
  const necessarios = num(item.caminhoes_necessarios) ?? 1;
  const confirmados = num(item.confirmados) ?? 0;
  const statusEfetivo = texto(item.status_efetivo) || texto(item.status);
  return {
    id: item.id,
    tentativa_numero: ligacao.tentativa_numero,
    chamada_anterior_id: ligacao.chamada_anterior_id,
    resultado_anterior: ligacao.resultado_anterior,
    created_at: item.created_at || null,
    decidida_em: item.decidida_em || null,
    expires_at: item.expires_at || null,
    status_efetivo: statusEfetivo,
    necessarios,
    confirmados,
    pendentes: num(item.pendentes) ?? num(item.aguardando_resposta),
    recusadas: num(item.recusadas) ?? num(item.recusados),
    expirada_sem_resposta:
      ['expirada', 'sem_motoristas'].includes(statusEfetivo || '') && confirmados < necessarios,
  };
}

export function agruparCadeiasChamadas<T extends ItemCadeia>(
  itens: T[],
  { ehChamada = () => true }: { ehChamada?: (item: T) => boolean } = {},
): Array<T | ComCadeia<T>> {
  const lista = Array.isArray(itens) ? itens : [];
  const indicePorId = new Map<string, number>();
  lista.forEach((item, i) => {
    if (item?.id && ehChamada(item) && !indicePorId.has(item.id)) indicePorId.set(item.id, i);
  });
  const pai = lista.map((_, i) => i);
  const raiz = (i: number): number => (pai[i] === i ? i : (pai[i] = raiz(pai[i])));
  const unir = (a: number, b: number) => {
    const ra = raiz(a); const rb = raiz(b);
    if (ra !== rb) pai[rb] = ra;
  };
  lista.forEach((item, i) => {
    if (!item?.id || !ehChamada(item)) return;
    const anterior = ligacaoDaChamada(item).chamada_anterior_id;
    if (anterior && indicePorId.has(anterior)) unir(i, indicePorId.get(anterior)!);
    for (const t of Array.isArray(item.historico_tentativas) ? item.historico_tentativas : []) {
      if (t?.id && indicePorId.has(t.id)) unir(i, indicePorId.get(t.id)!);
      if (t?.chamada_anterior_id && indicePorId.has(t.chamada_anterior_id)) {
        unir(i, indicePorId.get(t.chamada_anterior_id)!);
      }
    }
  });

  const grupos = new Map<string, Array<{ item: T; indice: number }>>();
  lista.forEach((item, i) => {
    const chave = item?.id && ehChamada(item) ? `cadeia-${raiz(i)}` : `solo-${i}`;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave)!.push({ item, indice: i });
  });

  const resultado: Array<{ ordem: number; item: T | ComCadeia<T> }> = [];
  for (const membros of grupos.values()) {
    const primeiro = membros[0];
    if (!primeiro.item?.id || !ehChamada(primeiro.item)) {
      resultado.push({ ordem: primeiro.indice, item: primeiro.item });
      continue;
    }
    const referenciados = new Set(membros
      .map(({ item }) => ligacaoDaChamada(item).chamada_anterior_id)
      .filter(Boolean));
    const instante = (item: T) => {
      const t = new Date(item.created_at || item.decidida_em || 0).getTime();
      return Number.isFinite(t) ? t : 0;
    };
    const vigente = [...membros].sort((a, b) => {
      const la = ligacaoDaChamada(a.item); const lb = ligacaoDaChamada(b.item);
      if (lb.tentativa_numero !== la.tentativa_numero) return lb.tentativa_numero - la.tentativa_numero;
      const cabecaA = referenciados.has(a.item.id) ? 0 : 1;
      const cabecaB = referenciados.has(b.item.id) ? 0 : 1;
      if (cabecaB !== cabecaA) return cabecaB - cabecaA;
      if (instante(b.item) !== instante(a.item)) return instante(b.item) - instante(a.item);
      return a.indice - b.indice;
    })[0].item;

    const historicoPorChave = new Map<string, TentativaHistorico>();
    const membrosAsc = [...membros].sort((a, b) =>
      ligacaoDaChamada(a.item).tentativa_numero - ligacaoDaChamada(b.item).tentativa_numero);
    for (const { item } of membrosAsc) {
      historicoPorChave.set(item.id, { ...historicoPorChave.get(item.id), ...entradaHistorico(item) });
      for (const t of Array.isArray(item.historico_tentativas) ? item.historico_tentativas : []) {
        if (!t || (t.id == null && t.tentativa_numero == null)) continue;
        const chave = t.id || `tentativa:${t.tentativa_numero}`;
        const anteriorEntrada = historicoPorChave.get(chave);
        historicoPorChave.set(chave, {
          ...anteriorEntrada,
          ...t,
          pendentes: t.pendentes ?? anteriorEntrada?.pendentes ?? null,
          recusadas: t.recusadas ?? anteriorEntrada?.recusadas ?? null,
          expirada_sem_resposta: t.expirada_sem_resposta === true
            || anteriorEntrada?.expirada_sem_resposta === true
            || (['expirada', 'sem_motoristas'].includes(t.status_efetivo || '')
              && (num(t.confirmados) ?? 0) < (num(t.necessarios) ?? 1)),
        });
      }
    }
    const historico = [...historicoPorChave.values()].sort((a, b) =>
      (num(a.tentativa_numero) ?? 0) - (num(b.tentativa_numero) ?? 0)
      || String(a.created_at || '').localeCompare(String(b.created_at || '')));
    const maiorTentativa = Math.max(1,
      ...historico.map((t) => num(t.tentativa_numero) ?? 1),
      ...membros.map(({ item }) => ligacaoDaChamada(item).tentativa_numero),
      // Backend já agrupou: total_tentativas pode contar anteriores que
      // não vieram como item nem no histórico conhecido.
      ...membros.map(({ item }) => num(item.total_tentativas) ?? 1));
    const expiradasHistorico = historico.filter((t) => t.expirada_sem_resposta).length;
    resultado.push({
      ordem: Math.min(...membros.map((m) => m.indice)),
      item: {
        ...vigente,
        cadeia_id: historico[0]?.id || vigente.id,
        vigente_id: vigente.id,
        total_tentativas: Math.max(historico.length, maiorTentativa),
        tentativas_ids: historico.map((t) => t.id).filter(Boolean) as string[],
        historico_tentativas: historico,
        tentativas_expiradas_sem_resposta: Math.max(
          num(vigente.tentativas_expiradas_sem_resposta) ?? 0, expiradasHistorico),
      },
    });
  }
  return resultado.sort((a, b) => a.ordem - b.ordem).map(({ item }) => item);
}
