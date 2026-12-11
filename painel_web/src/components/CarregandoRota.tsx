// Skeleton imediato enquanto o chunk da rota carrega (feedback sem tela branca).
export const CarregandoRota = () => (
  <div className="min-h-[60vh] p-6" role="status" aria-label="Carregando página">
    <div className="animate-pulse space-y-4">
      <div className="h-8 w-56 rounded-lg bg-black/10" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => <div key={i} className="h-28 rounded-2xl bg-black/10" />)}
      </div>
      <div className="h-64 rounded-2xl bg-black/10" />
    </div>
  </div>
);
