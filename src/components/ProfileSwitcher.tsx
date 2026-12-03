"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface Info {
  canSwitch: boolean;
  viewingAs?: string | null;
  staff?: { id: string; name: string; roleLabel: string }[];
  doctors?: { id: string; name: string; specialty: string }[];
}

/**
 * Só aparece para o Master: botão fixo "Trocar perfil" para ver o sistema como atendente,
 * gestor, médico etc. com um clique, e faixa "Voltar ao Master" enquanto estiver em outro perfil.
 */
export default function ProfileSwitcher() {
  const [info, setInfo] = useState<Info | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/auth/impersonate", { cache: "no-store" }).catch(() => null);
    setInfo(res?.ok ? ((await res.json()) as Info) : { canSwitch: false });
  }, []);

  useEffect(() => {
    // Só consulta nas telas internas (o paciente nunca precisa disso).
    if (/^\/(admin|atendente|agendamento|medico)/.test(window.location.pathname)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      load();
    }
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  async function send(body: Record<string, string>) {
    setBusy(true);
    const res = await fetch("/api/auth/impersonate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (res?.ok && data.redirect) {
      window.location.href = data.redirect;
      return;
    }
    setBusy(false);
    alert(data.error ?? "Não foi possível trocar de perfil.");
  }

  // Abre espaço no topo para a faixa "Vendo como…" não cobrir o cabeçalho da tela.
  const viewing = !!info?.viewingAs;
  useEffect(() => {
    if (!viewing) return;
    document.body.style.paddingTop = "44px";
    return () => {
      document.body.style.paddingTop = "";
    };
  }, [viewing]);

  if (!info?.canSwitch) return null;

  return (
    <>
      {info.viewingAs && (
        <div className="fixed inset-x-0 top-0 z-[60] flex items-center justify-between gap-3 bg-amber-700 px-4 py-2 text-sm text-white shadow">
          <span className="min-w-0 truncate">
            Vendo como <b>{info.viewingAs}</b>
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => send({ action: "voltar" })}
            className="shrink-0 rounded-full bg-white px-3 py-1 text-xs font-bold text-amber-900 disabled:opacity-60"
          >
            ↩ Voltar ao Master
          </button>
        </div>
      )}
      <div ref={boxRef} className="fixed bottom-4 left-4 z-[60]">
        {open && (
          <div className="mb-2 max-h-[70vh] w-72 overflow-y-auto rounded-xl border border-zinc-200 bg-white text-sm shadow-2xl">
            {info.viewingAs && (
              <button
                type="button"
                disabled={busy}
                onClick={() => send({ action: "voltar" })}
                className="block w-full border-b border-zinc-100 px-4 py-3 text-left font-semibold text-brand-navy hover:bg-zinc-50"
              >
                ↩ Voltar ao Master
              </button>
            )}
            <p className="bg-zinc-50 px-4 py-1.5 text-[11px] font-bold uppercase text-zinc-500">Equipe</p>
            {(info.staff ?? []).length === 0 && <p className="px-4 py-2 text-xs text-zinc-400">Nenhum outro usuário ativo.</p>}
            {(info.staff ?? []).map((s) => (
              <button
                key={s.id}
                type="button"
                disabled={busy}
                onClick={() => send({ type: "staff", id: s.id })}
                className="block w-full border-b border-zinc-100 px-4 py-2.5 text-left hover:bg-zinc-50 disabled:opacity-60"
              >
                <b>{s.name}</b> <span className="text-zinc-500">· {s.roleLabel}</span>
              </button>
            ))}
            <p className="bg-zinc-50 px-4 py-1.5 text-[11px] font-bold uppercase text-zinc-500">Médicos</p>
            {(info.doctors ?? []).map((d) => (
              <button
                key={d.id}
                type="button"
                disabled={busy}
                onClick={() => send({ type: "doctor", id: d.id })}
                className="block w-full border-b border-zinc-100 px-4 py-2.5 text-left last:border-0 hover:bg-zinc-50 disabled:opacity-60"
              >
                <b>{d.name}</b>
                {d.specialty && <span className="text-zinc-500"> · {d.specialty}</span>}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={() => {
            setOpen((v) => !v);
            if (!open) load();
          }}
          className="rounded-full bg-brand-navy px-4 py-2.5 text-sm font-semibold text-white shadow-lg"
        >
          👤 Trocar perfil {open ? "▾" : "▴"}
        </button>
      </div>
    </>
  );
}
