"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Select, type SelectOption } from "./form/Select";

/** Filtros do quadro de tarefas, refletidos na URL (?missao=&status=&responsavel=). */
export function BoardFilters({ missions, agents }: { missions: SelectOption[]; agents: SelectOption[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
  };

  const hasFilter = ["missao", "status", "responsavel"].some((k) => params.get(k));

  return (
    <div className="mb-6 grid gap-3 sm:grid-cols-[1fr_220px_220px_auto] sm:items-end">
      <div className="grid gap-1.5">
        <span id="f-missao" className="label">Missão</span>
        <Select aria-labelledby="f-missao" value={params.get("missao") ?? ""} onChange={(v) => set("missao", v)}
          options={[{ value: "", label: "Todas as missões" }, ...missions]} />
      </div>
      <div className="grid gap-1.5">
        <span id="f-status" className="label">Status</span>
        <Select aria-labelledby="f-status" value={params.get("status") ?? ""} onChange={(v) => set("status", v)}
          options={[
            { value: "", label: "Todos os status" },
            { value: "TODO", label: "A fazer" },
            { value: "IN_PROGRESS", label: "Fazendo" },
            { value: "IN_REVIEW", label: "Em revisão" },
            { value: "AWAITING_APPROVAL", label: "Aguardando aprovação" },
            { value: "DONE", label: "Concluído" },
            { value: "FAILED", label: "Falhou" },
            { value: "CANCELLED", label: "Cancelado" },
          ]} />
      </div>
      <div className="grid gap-1.5">
        <span id="f-resp" className="label">Responsável</span>
        <Select aria-labelledby="f-resp" value={params.get("responsavel") ?? ""} onChange={(v) => set("responsavel", v)}
          options={[{ value: "", label: "Todos os agentes" }, ...agents]} />
      </div>
      <button type="button" className="btn-ghost h-[42px]" disabled={!hasFilter} onClick={() => router.replace(pathname, { scroll: false })}>
        Limpar filtros
      </button>
    </div>
  );
}
