"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Checkbox } from "./form/Choice";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginForm({ next }: { next?: string }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; password?: string; form?: string }>({});

  function validate() {
    const e: typeof errors = {};
    if (!email.trim()) e.email = "Informe seu e-mail.";
    else if (!EMAIL_RE.test(email.trim())) e.email = "E-mail em formato inválido.";
    if (!password) e.password = "Informe sua senha.";
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function onSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    if (busy || !validate()) return;
    setBusy(true);
    setErrors({});
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password, remember, next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrors({ form: data.error ?? "Não foi possível entrar. Tente novamente." });
        setBusy(false);
        return;
      }
      router.replace(data.redirect ?? "/escritorio");
      router.refresh();
    } catch {
      setErrors({ form: "Sem conexão com o servidor. Verifique sua rede e tente novamente." });
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="mt-7 grid gap-5">
      {errors.form && (
        <div role="alert" className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-3 text-sm text-rose-200">
          {errors.form}
        </div>
      )}
      <div className="grid gap-2">
        <label htmlFor="email" className="label">E-mail</label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          inputMode="email"
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={!!errors.email || undefined}
          aria-describedby={errors.email ? "email-error" : undefined}
          className={`input ${errors.email ? "field-invalid" : ""}`}
          placeholder="voce@empresa.com"
        />
        {errors.email && <p id="email-error" className="text-xs text-rose-300">{errors.email}</p>}
      </div>
      <div className="grid gap-2">
        <label htmlFor="password" className="label">Senha</label>
        <div className={`field-trigger p-0 ${errors.password ? "field-invalid" : ""}`}>
          <input
            id="password"
            type={show ? "text" : "password"}
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!errors.password || undefined}
            aria-describedby={errors.password ? "password-error" : undefined}
            className="min-w-0 flex-1 bg-transparent px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 outline-none"
            placeholder="••••••••••"
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? "Ocultar senha" : "Mostrar senha"}
            aria-pressed={show}
            className="mr-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-400 transition hover:bg-white/[0.06] hover:text-cyan-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50"
          >
            {show ? "Ocultar" : "Mostrar"}
          </button>
        </div>
        {errors.password && <p id="password-error" className="text-xs text-rose-300">{errors.password}</p>}
      </div>
      <Checkbox
        checked={remember}
        onChange={(e) => setRemember(e.target.checked)}
        label="Lembrar de mim"
        description="Mantém a sessão por 30 dias neste dispositivo."
      />
      <button type="submit" className="btn-primary mt-1 h-11" disabled={busy}>
        {busy ? (
          <>
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-navy-950/30 border-t-navy-950" aria-hidden />
            Entrando…
          </>
        ) : (
          "Entrar"
        )}
      </button>
    </form>
  );
}
