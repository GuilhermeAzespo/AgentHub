"use client";
// Hora local do usuário para o ciclo do dia. Um único timer, alinhado à virada
// do minuto (a animação continua no ticker compartilhado). ?hora=HH:MM força
// uma hora fixa, para testar as fases sem esperar o relógio.
import { useEffect, useLayoutEffect, useState } from "react";
import { localMinutes, parseHora } from "@/office/daycycle";

export interface DayClock {
  /** minutos desde 00:00 no fuso do navegador (ou a hora forçada) */
  minutes: number;
  /** true quando a hora vem de ?hora= */
  forced: boolean;
  ready: boolean;
}

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function useDayClock(): DayClock {
  // Antes de montar no navegador não se sabe a hora do usuário: começa na
  // noite (visual original) e ajusta antes da primeira pintura.
  const [clock, setClock] = useState<DayClock>({ minutes: 22 * 60, forced: false, ready: false });

  useIsoLayoutEffect(() => {
    const forced = parseHora(new URLSearchParams(window.location.search).get("hora"));
    if (forced != null) {
      setClock({ minutes: forced, forced: true, ready: true });
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      const now = new Date();
      setClock({ minutes: Math.floor(localMinutes(now)), forced: false, ready: true });
      clearTimeout(timer);
      timer = setTimeout(update, 60_000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
    };
    update();
    // Ao voltar para a aba (ou acordar o notebook), corrige na hora.
    const onVisible = () => {
      if (!document.hidden) update();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return clock;
}
