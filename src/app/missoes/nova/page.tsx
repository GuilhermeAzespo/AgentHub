import { NewMissionForm } from "@/components/NewMissionForm";
import { PageHeader } from "@/components/ui";

export default function NewMissionPage() {
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Nova missão"
        subtitle="Descreva o objetivo. Atlas e Sofia montam o plano, delegam para a equipe, Vera revisa e você recebe o resultado final."
      />
      <NewMissionForm />
    </div>
  );
}
