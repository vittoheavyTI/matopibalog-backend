import { useEffect, useState } from 'react';
import api from '../api';

type Caso = { id: string; titulo: string; fato: string; padrao: string; estado: string; proximo_passo: string;
  score: { total: number; nivel: string; componentes: { rotulo: string; pontos: number }[] } };

export function IntegridadeOperacional() {
  const [casos, setCasos] = useState<Caso[]>([]);
  const [aviso, setAviso] = useState('');
  const [erro, setErro] = useState('');
  const carregar = () => api.get('/integridade/casos')
    .then((r) => { setCasos(r.data.casos || []); setAviso(r.data.aviso || ''); })
    .catch(() => setErro('Não foi possível carregar os casos.'));
  useEffect(() => { carregar(); }, []);
  const decidir = async (c: Caso, estado: string) => {
    const justificativa = window.prompt('Justificativa da decisão (obrigatória):') || '';
    if (justificativa.trim().length < 5) return;
    try { await api.post(`/integridade/casos/${encodeURIComponent(c.id)}/decidir`, { estado, justificativa }); carregar(); }
    catch (e: any) { setErro(e?.response?.data?.message || 'Erro ao registrar decisão.'); }
  };
  return (<div style={{ padding: 24 }}>
    <h1>Integridade Operacional</h1>
    <p>Compliance, prevenção de irregularidades e rastreabilidade operacional. {aviso}</p>
    {erro && <p role="alert">{erro}</p>}
    {casos.length === 0 && !erro && <p>Nenhum caso para conferência.</p>}
    {casos.map((c) => (<article key={c.id} style={{ border: '1px solid #ccc', borderRadius: 12, padding: 16, marginBottom: 12 }}>
      <h2>{c.titulo}</h2>
      <p><strong>O que conferir:</strong> {c.fato}</p>
      <p><strong>Por que:</strong> {c.padrao}</p>
      <p><strong>Procedimento:</strong> {c.proximo_passo}</p>
      <p>Prioridade de conferência: {c.score.total} ({c.score.nivel}) — {c.score.componentes.map((x) => `${x.rotulo} ${x.pontos > 0 ? '+' : ''}${x.pontos}`).join(' · ')}</p>
      <p>Estado: {c.estado}</p>
      <button onClick={() => decidir(c, 'esclarecido')}>Esclarecer</button>{' '}
      <button onClick={() => decidir(c, 'arquivado')}>Arquivar</button>{' '}
      <button onClick={() => decidir(c, 'reaberto')}>Reabrir</button>
    </article>))}
  </div>);
}
