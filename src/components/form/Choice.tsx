"use client";
// Checkbox e radio com visual da marca. Usam o input nativo (visualmente oculto)
// por baixo, então mantêm semântica, teclado e envio de formulário nativos.
import type { InputHTMLAttributes, ReactNode } from "react";
import { CheckIcon } from "./Select";

type NativeProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className">;

export function Checkbox({ label, description, ...input }: NativeProps & { label: ReactNode; description?: ReactNode }) {
  return (
    <label className="group inline-flex cursor-pointer items-start gap-2.5 text-sm text-slate-300">
      <input type="checkbox" className="peer sr-only" {...input} />
      <span className="choice-box mt-0.5 rounded-md" aria-hidden>
        <CheckIcon className="h-3.5 w-3.5 text-navy-950 opacity-0 transition-opacity" />
      </span>
      <span>
        <span className="block">{label}</span>
        {description && <span className="block text-xs text-slate-500">{description}</span>}
      </span>
    </label>
  );
}

export function RadioCard({ label, description, ...input }: NativeProps & { label: ReactNode; description?: ReactNode }) {
  return (
    <label className="radio-card group">
      <input type="radio" className="peer sr-only" {...input} />
      <span className="choice-box mt-0.5 rounded-full" aria-hidden>
        <span className="h-2 w-2 rounded-full bg-navy-950 opacity-0 transition-opacity" />
      </span>
      <span>
        <span className="block text-sm font-semibold text-white">{label}</span>
        {description && <span className="block text-xs text-slate-400">{description}</span>}
      </span>
    </label>
  );
}
