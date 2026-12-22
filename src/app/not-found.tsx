import Link from "next/link";

export default function NotFound() {
  return (
    <div className="card card-pad mx-auto mt-10 max-w-xl text-center">
      <h1 className="font-display text-xl font-bold text-white">Não encontrado</h1>
      <p className="mt-2 text-sm text-slate-400">Esta página ou missão não existe.</p>
      <Link href="/" className="btn-ghost mt-5">
        Voltar ao dashboard
      </Link>
    </div>
  );
}
