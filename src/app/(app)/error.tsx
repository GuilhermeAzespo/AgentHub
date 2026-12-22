"use client";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="card card-pad mx-auto mt-10 max-w-xl border-rose-400/30">
      <h1 className="font-display text-xl font-bold text-white">Algo deu errado</h1>
      <p className="mt-2 text-sm text-slate-400">
        Não foi possível carregar esta tela. Verifique se o banco de dados está acessível (DATABASE_URL) e se as
        migrations foram aplicadas. Consulte <code>/api/health</code>.
      </p>
      {error.digest && <p className="mt-2 font-mono text-xs text-slate-600">ref: {error.digest}</p>}
      <button className="btn-ghost mt-5" onClick={reset}>
        Tentar de novo
      </button>
    </div>
  );
}
