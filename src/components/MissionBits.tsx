import type { MissionStatus, TaskStatus } from "@/domain/types";
import { missionStatusLabel, missionStatusTone, taskStatusLabel, taskStatusTone } from "@/domain/labels";
import { Badge } from "./ui";

export function MissionStatusBadge({ status }: { status: MissionStatus }) {
  return <Badge tone={missionStatusTone[status]}>{missionStatusLabel[status]}</Badge>;
}

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  return <Badge tone={taskStatusTone[status]}>{taskStatusLabel[status]}</Badge>;
}

/** Barra de progresso: fração de tarefas concluídas/canceladas. */
export function Progress({ tasks }: { tasks: { status: TaskStatus }[] }) {
  const total = tasks.length;
  const done = tasks.filter((t) => t.status === "DONE" || t.status === "CANCELLED").length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="flex items-center gap-3">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
        <div className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-violet-400 transition-all" style={{ width: `${pct}%` }} />
      </div>
      <span className="w-16 text-right text-xs tabular-nums text-slate-400">
        {done}/{total} · {pct}%
      </span>
    </div>
  );
}

export const LIVE_STATUSES: MissionStatus[] = ["PLANNING", "RUNNING", "PAUSED"];
