"use client";

import AddressFields from "./AddressFields";
import { useCallback, useEffect, useState } from "react";
import LogoutButton from "./LogoutButton";
import CabineStatus from "./CabineStatus";
import { uploadPatientDocuments as uploadPatientDocumentsDirect } from "@/lib/uploadPatientDocument";
import { printFile, printPdf } from "@/lib/printPdf";
import PatientTimeline from "./PatientTimeline";
import TipoConsultaBadge, { TipoConsultaChoice, tipoSuffix } from "./TipoConsultaBadge";
import VitalSignsPanel from "./VitalSigns";
import type { TimelineAppointment, TimelineDoc } from "@/lib/patientTimeline";
import { publicOrigin } from "@/lib/format";

interface Doctor {
  id: string;
  name: string;
  specialty_id: string | null;
  active: boolean;
  last_seen_at?: string | null;
  specialties: { name: string } | null;
}

interface Specialty {
  id: string;
  name: string;
  monthly_quota: number;
}

interface DocFile {
  path: string;
  name: string;
  uploaded_at: string;
  kind?: "receita" | "exame" | "atestado" | "apac";
  signed?: boolean;
  author?: string;
  needs_print?: boolean;
}

const DOC_KIND_LABELS = { receita: "Receita", exame: "Exame", atestado: "Atestado", apac: "Laudo APAC" } as const;

interface PrintItem {
  patientId: string;
  patientName: string;
  path: string;
  name: string;
  uploaded_at: string;
  url: string | null;
  kind?: "receita" | "exame" | "atestado" | "apac";
  author?: string;
}

const PRINT_POLL_INTERVAL_MS = 8000;

interface Patient {
  id: string;
  cep?: string | null;
  address?: string | null;
  address_number?: string | null;
  address_complement?: string | null;
  neighborhood?: string | null;
  full_name: string;
  cpf: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  state: string | null;
  birth_date?: string | null;
  created_at?: string;
  documents: DocFile[];
}

interface QueueItem {
  id: string;
  scheduled_at: string;
  status: string;
  access_token: string;
  queue_position: number | null;
  called_at: string | null;
  booth_rejected_at: string | null;
  tipo_consulta?: string | null;
  patients: { id: string; full_name: string; documents: DocFile[]; created_at?: string } | null;
  doctors: { id: string; name: string } | null;
  specialties: { id: string; name: string } | null;
}

type Tab = "fila" | "pacientes";

// ------------------------------------------------------------
// Ícones
// ------------------------------------------------------------
function IconMenu() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5">
      <path d="M4 7h16M4 12h16M4 17h16" strokeLinecap="round" />
    </svg>
  );
}

function IconQueue() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4">
      <path d="M4 6h11M4 12h11M4 18h7" strokeLinecap="round" />
      <circle cx="19" cy="12" r="2.2" />
    </svg>
  );
}

function IconUsers() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4">
      <circle cx="9" cy="8" r="3" />
      <path d="M2.5 19c.5-3 3-5 6.5-5s6 2 6.5 5" strokeLinecap="round" />
      <circle cx="17" cy="8.5" r="2.3" />
      <path d="M15.5 14.2c2.6.4 4.3 2 4.7 4.3" strokeLinecap="round" />
    </svg>
  );
}

const NAV_ITEMS: { key: Tab; label: string; icon: React.ReactNode }[] = [
  { key: "fila", label: "Fila de atendimento", icon: <IconQueue /> },
  { key: "pacientes", label: "Pacientes", icon: <IconUsers /> },
];

function todayIso() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

interface BoothAlert {
  id: string;
  patients: { full_name: string } | null;
  doctors: { name: string } | null;
}

const ALERT_POLL_INTERVAL_MS = 5000;

export default function StaffPanel({ staffName }: { staffName: string }) {
  const [tab, setTab] = useState<Tab>("fila");
  const [navOpen, setNavOpen] = useState(false);
  const [alerts, setAlerts] = useState<BoothAlert[]>([]);
  const [toPrint, setToPrint] = useState<PrintItem[]>([]);

  // Documentos emitidos pelos médicos que ainda não foram impressos.
  useEffect(() => {
    let cancelled = false;
    async function pollPrint() {
      try {
        const res = await fetch("/api/admin/patients/print-queue");
        if (res.ok && !cancelled) {
          const data = await res.json();
          setToPrint(data.pending ?? []);
        }
      } catch {
        // silencioso — tenta de novo no próximo ciclo
      }
    }
    pollPrint();
    const interval = setInterval(pollPrint, PRINT_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  async function markPrinted(item: PrintItem) {
    setToPrint((prev) => prev.filter((p) => p.path !== item.path));
    await fetch(`/api/admin/patients/${item.patientId}/documents/printed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: item.path }),
    }).catch(() => {});
  }

  async function printNow(item: PrintItem) {
    if (!item.url) {
      alert("Link do arquivo indisponível. Abra pelo cadastro da paciente.");
      return;
    }
    await printPdf(item.url);
    await markPrinted(item);
  }

  useEffect(() => {
    let cancelled = false;

    async function poll() {
      try {
        const res = await fetch("/api/admin/appointments/booth-alerts");
        if (res.ok && !cancelled) {
          const data = await res.json();
          setAlerts(data.alerts ?? []);
        }
      } catch {
        // silencioso — só tenta de novo no próximo ciclo
      }
    }

    poll();
    const interval = setInterval(poll, ALERT_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  async function dismissAlert(id: string) {
    setAlerts((prev) => prev.filter((a) => a.id !== id));
    await fetch(`/api/admin/appointments/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clearBoothRejected: true }),
    });
  }

  return (
    <div className="flex h-screen w-full overflow-hidden bg-brand-bg">
      <nav
        className={`fixed inset-y-0 left-0 z-40 flex h-full w-64 shrink-0 -translate-x-full flex-col border-r border-zinc-200 bg-white transition-transform duration-200 md:static md:z-auto md:w-56 md:translate-x-0 ${
          navOpen ? "translate-x-0" : ""
        }`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-zinc-100 px-4 py-4">
          <div className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icon-facilitta.png" alt="Facilitta Saúde" className="h-7 w-7 rounded-md" />
            <span className="text-sm font-semibold leading-none text-brand-navy">
              facilitta<span className="text-brand-teal-dark"> saúde</span>
            </span>
          </div>
          <button
            type="button"
            onClick={() => setNavOpen(false)}
            aria-label="Fechar menu"
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 md:hidden"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-4">
          <p className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            Atendimento
          </p>
          <ul className="space-y-0.5">
            {NAV_ITEMS.map((item) => (
              <li key={item.key}>
                <button
                  type="button"
                  onClick={() => {
                    setTab(item.key);
                    setNavOpen(false);
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm font-medium transition-colors ${
                    tab === item.key
                      ? "bg-brand-teal/15 text-brand-teal-dark"
                      : "text-zinc-600 hover:bg-zinc-50"
                  }`}
                >
                  {item.icon}
                  {item.label}
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="border-t border-zinc-100 px-4 py-3">
          <p className="mb-2 truncate text-xs font-medium text-zinc-500">{staffName}</p>
          <LogoutButton redirectTo="/equipe/login" />
        </div>
      </nav>

      {navOpen && (
        <div className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={() => setNavOpen(false)} />
      )}

      <div className="flex h-full flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 items-center gap-3 border-b border-brand-navy bg-brand-navy px-4 py-3 sm:px-6">
          <button
            type="button"
            onClick={() => setNavOpen(true)}
            aria-label="Abrir menu"
            className="rounded-md p-1 text-white hover:bg-white/10 md:hidden"
          >
            <IconMenu />
          </button>
          <h1 className="text-sm font-semibold text-white">Atendimento — Facilitta Telemedicina</h1>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
          <div className="mx-auto max-w-3xl">
            {alerts.length > 0 && (
              <div className="mb-4 space-y-2">
                {alerts.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm"
                  >
                    <p className="text-amber-800">
                      <strong>{a.patients?.full_name ?? "Paciente"}</strong> disse &quot;Não sou
                      eu&quot; na cabine
                      {a.doctors?.name ? ` (fila de ${a.doctors.name})` : ""}. Confira quem chegou e
                      envie o paciente certo.
                    </p>
                    <button
                      onClick={() => dismissAlert(a.id)}
                      className="shrink-0 rounded-md border border-amber-300 px-2.5 py-1 text-xs font-medium text-amber-700 hover:bg-amber-100"
                    >
                      OK
                    </button>
                  </div>
                ))}
              </div>
            )}
            {toPrint.length > 0 && (
              <div className="mb-4 space-y-2">
                {toPrint.map((item) => (
                  <div
                    key={item.path}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand-teal-dark/40 bg-brand-teal/10 px-4 py-3 text-sm"
                  >
                    <div>
                      <p className="font-semibold text-brand-navy">
                        {item.kind ? DOC_KIND_LABELS[item.kind] : "Documento"} novo para imprimir
                      </p>
                      <p className="text-xs text-zinc-600">
                        {item.patientName}
                        {item.author ? ` · emitido por ${item.author}` : ""} às{" "}
                        {new Date(item.uploaded_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <button
                        onClick={() => printNow(item)}
                        className="rounded-md bg-brand-teal-dark px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90"
                      >
                        Imprimir agora
                      </button>
                      <button
                        onClick={() => markPrinted(item)}
                        className="rounded-md px-2.5 py-1.5 text-xs font-medium text-brand-teal-dark hover:bg-brand-teal/15"
                      >
                        Marcar como impresso
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {tab === "fila" && <FilaTab />}
            {tab === "pacientes" && <PacientesTab />}
          </div>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------
// Fila de atendimento
// ------------------------------------------------------------
/** Situação do médico pelo último sinal da tela dele: online (< 3 min), ausente (< 30 min) ou offline. */
function presenceOf(lastSeen: string | null | undefined, now: number): "on" | "away" | "off" {
  if (!lastSeen || !now) return "off";
  const min = (now - new Date(lastSeen).getTime()) / 60000;
  return min < 3 ? "on" : min < 30 ? "away" : "off";
}

const PRESENCE_TEXT = { on: "● Online", away: "◐ Ausente", off: "○ Offline" } as const;

const STATUS_LABELS: Record<string, string> = {
  agendado: "Aguardando",
  em_andamento: "Em atendimento",
  concluido: "Concluído",
  cancelado: "Cancelado",
  faltou: "Faltou",
};

export function FilaTab() {
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [specialties, setSpecialties] = useState<Specialty[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [doctorId, setDoctorId] = useState("");
  const [date, setDate] = useState(todayIso());
  const [agendaEncerrada, setAgendaEncerrada] = useState(false);
  const [confirmEncerrar, setConfirmEncerrar] = useState(false);
  const [encerrando, setEncerrando] = useState(false);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [now, setNow] = useState(0);

  const [showAddForm, setShowAddForm] = useState(false);
  const [addForm, setAddForm] = useState({ patientId: "", specialtyId: "", tipo: "" });
  const [patientHasHistory, setPatientHasHistory] = useState(false);
  const [adding, setAdding] = useState(false);
  const [examFilesToUpload, setExamFilesToUpload] = useState<File[]>([]);
  const [expandedDocsPatientId, setExpandedDocsPatientId] = useState<string | null>(null);
  const [expandedVitalsId, setExpandedVitalsId] = useState<string | null>(null);
  const [patientQuery, setPatientQuery] = useState("");
  const [patientDropdownOpen, setPatientDropdownOpen] = useState(false);
  const [boothCopied, setBoothCopied] = useState(false);
  const [scheduledPatientIds, setScheduledPatientIds] = useState<Set<string>>(new Set());
  // Filtros da fila (só na tela; não mudam a ordem nem o banco).
  const FFIL0 = { q: "", status: "", docs: "", tipo: "", esp: "", novo: false };
  const [ffil, setFfil] = useState(FFIL0);
  const [ffilOpen, setFfilOpen] = useState(false);
  const hojeSp = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const normTxt = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const shown = queue
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => {
      if (ffil.q && !normTxt(item.patients?.full_name ?? "").includes(normTxt(ffil.q))) return false;
      if (ffil.status && item.status !== ffil.status) return false;
      const nDocs = item.patients?.documents?.length ?? 0;
      if (ffil.docs === "com" && nDocs === 0) return false;
      if (ffil.docs === "sem" && nDocs > 0) return false;
      if (ffil.tipo === "nenhum") {
        if (item.tipo_consulta) return false;
      } else if (ffil.tipo && item.tipo_consulta !== ffil.tipo) return false;
      if (ffil.esp && (item.specialties?.name ?? "") !== ffil.esp) return false;
      if (ffil.novo) {
        const c = item.patients?.created_at;
        if (!c || new Date(c).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) !== hojeSp) return false;
      }
      return true;
    });
  const especialidadesFila = Array.from(new Set(queue.map((i) => i.specialties?.name ?? "").filter(Boolean)));
  const ffChips: { k: string; label: string; clear: () => void }[] = [];
  if (ffil.q) ffChips.push({ k: "q", label: "Busca: " + ffil.q, clear: () => setFfil((f) => ({ ...f, q: "" })) });
  if (ffil.status) ffChips.push({ k: "s", label: "Status: " + (STATUS_LABELS[ffil.status] ?? ffil.status), clear: () => setFfil((f) => ({ ...f, status: "" })) });
  if (ffil.docs) ffChips.push({ k: "d", label: ffil.docs === "com" ? "Com documentos" : "Sem documentos", clear: () => setFfil((f) => ({ ...f, docs: "" })) });
  if (ffil.tipo) ffChips.push({ k: "t", label: ffil.tipo === "rotina" ? "Rotina" : ffil.tipo === "retorno" ? "Retorno" : "Tipo não informado", clear: () => setFfil((f) => ({ ...f, tipo: "" })) });
  if (ffil.esp) ffChips.push({ k: "e", label: "Especialidade: " + ffil.esp, clear: () => setFfil((f) => ({ ...f, esp: "" })) });
  if (ffil.novo) ffChips.push({ k: "n", label: "Paciente novo (hoje)", clear: () => setFfil((f) => ({ ...f, novo: false })) });
  const filtrando = ffChips.length > 0;
  const nFiltros = ffChips.filter((c) => c.k !== "q").length;

  function copyBoothLink() {
    const url = `${publicOrigin()}/atendimento`;
    navigator.clipboard.writeText(url).then(() => {
      setBoothCopied(true);
      setTimeout(() => setBoothCopied(false), 2000);
    });
  }

  const loadBase = useCallback(async () => {
    const [dRes, sRes, pRes] = await Promise.all([
      fetch("/api/admin/doctors"),
      fetch("/api/admin/specialties"),
      fetch("/api/admin/patients"),
    ]);
    if (dRes.ok) {
      const data = ((await dRes.json()).doctors as Doctor[]).filter((d) => d.active);
      setDoctors(data);
      if (!doctorId && data.length > 0) {
        // Abre sempre na médica online (ou, na falta, ausente); só cai na primeira se todas estiverem offline.
        const agora = Date.now();
        const first = data.find((d) => presenceOf(d.last_seen_at, agora) === "on") ?? data.find((d) => presenceOf(d.last_seen_at, agora) === "away") ?? data[0];
        setDoctorId(first.id);
        if (first.specialty_id) {
          setAddForm((f) => ({ ...f, specialtyId: first.specialty_id as string }));
        }
      }
    }
    if (sRes.ok) setSpecialties((await sRes.json()).specialties);
    if (pRes.ok) setPatients((await pRes.json()).patients);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadQueue = useCallback(async (docId: string, day: string) => {
    if (!docId || !day) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/appointments/queue?doctorId=${docId}&date=${day}`);
      if (res.ok) setQueue((await res.json()).appointments);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timeout = setTimeout(loadBase, 0);
    return () => clearTimeout(timeout);
  }, [loadBase]);

  // Atualiza a situação online/offline dos médicos a cada minuto.
  useEffect(() => {
    async function refreshPresence() {
      const res = await fetch("/api/admin/doctors");
      if (res.ok) setDoctors(((await res.json()).doctors as Doctor[]).filter((d) => d.active));
      setNow(Date.now());
    }
    const first = setTimeout(refreshPresence, 0);
    const timer = setInterval(refreshPresence, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const timeout = setTimeout(() => loadQueue(doctorId, date), 0);
    return () => clearTimeout(timeout);
  }, [doctorId, date, loadQueue]);

  // Atualiza a fila sozinha (concluídas, pendentes, em atendimento) enquanto a
  // tela está aberta: a cada 15 s, e na hora em que a aba volta a ficar visível.
  useEffect(() => {
    if (!doctorId || !date) return;
    let vivo = true;
    const silent = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/api/admin/appointments/queue?doctorId=${doctorId}&date=${date}`, { cache: "no-store" });
        if (vivo && res.ok) setQueue((await res.json()).appointments);
      } catch {
        /* sem rede: tenta de novo no próximo ciclo */
      }
    };
    const timer = setInterval(silent, 15_000);
    document.addEventListener("visibilitychange", silent);
    return () => {
      vivo = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", silent);
    };
  }, [doctorId, date]);

  // Quem já está agendado nessa especialidade/data não deve aparecer na
  // busca de "adicionar à fila" (evita duplicar o mesmo paciente).
  useEffect(() => {
    if (!addForm.specialtyId || !date) {
      const timeout = setTimeout(() => setScheduledPatientIds(new Set()), 0);
      return () => clearTimeout(timeout);
    }
    let cancelled = false;
    fetch(`/api/admin/appointments/scheduled-patients?date=${date}&specialtyId=${addForm.specialtyId}`)
      .then((res) => (res.ok ? res.json() : { patientIds: [] }))
      .then((data) => {
        if (!cancelled) setScheduledPatientIds(new Set(data.patientIds ?? []));
      })
      .catch(() => {
        if (!cancelled) setScheduledPatientIds(new Set());
      });
    return () => {
      cancelled = true;
    };
  }, [addForm.specialtyId, date]);

  async function saveOrder(newQueue: QueueItem[]) {
    setQueue(newQueue);
    await fetch("/api/admin/appointments/queue", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doctorId, date, orderedIds: newQueue.map((q) => q.id) }),
    });
  }

  function moveUp(index: number) {
    if (index === 0) return;
    const next = [...queue];
    [next[index - 1], next[index]] = [next[index], next[index - 1]];
    saveOrder(next);
  }

  function moveDown(index: number) {
    if (index === queue.length - 1) return;
    const next = [...queue];
    [next[index], next[index + 1]] = [next[index + 1], next[index]];
    saveOrder(next);
  }

  async function setTipo(item: QueueItem, tipo: string) {
    const res = await fetch(`/api/admin/appointments/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tipoConsulta: tipo }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error ?? "Falha ao salvar o tipo de consulta");
      return;
    }
    setQueue((prev) => prev.map((q) => (q.id === item.id ? { ...q, tipo_consulta: tipo } : q)));
  }

  async function markCalled(item: QueueItem) {
    const nome = item.patients?.full_name ?? "este paciente";
    if (!confirm(`Enviar ${nome} para a cabine de atendimento agora?`)) return;
    await fetch(`/api/admin/appointments/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markCalled: true, status: "em_andamento" }),
    });
    await loadQueue(doctorId, date);
  }

  async function dismissBoothRejected(item: QueueItem) {
    await fetch(`/api/admin/appointments/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clearBoothRejected: true }),
    });
    await loadQueue(doctorId, date);
  }

  async function removeFromQueue(item: QueueItem) {
    if (!confirm(`Remover "${item.patients?.full_name}" da fila? A consulta continua agendada, mas sem posição na fila.`)) return;
    await fetch(`/api/admin/appointments/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ queuePosition: null }),
    });
    await loadQueue(doctorId, date);
  }

  async function cancelAppointment(item: QueueItem) {
    if (!confirm(`Cancelar a consulta de "${item.patients?.full_name}"?`)) return;
    await fetch(`/api/admin/appointments/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "cancelado" }),
    });
    await loadQueue(doctorId, date);
  }

  function copyLink(item: QueueItem) {
    const url = `${publicOrigin()}/paciente/${item.access_token}`;
    navigator.clipboard.writeText(url).then(() => {
      setCopiedId(item.id);
      setTimeout(() => setCopiedId(null), 2000);
    });
  }

  useEffect(() => {
    if (!doctorId || !date) return;
    let vivo = true;
    fetch(`/api/admin/agenda-encerrada?doctorId=${doctorId}&date=${date}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => { if (vivo) setAgendaEncerrada(!!d.encerrada); })
      .catch(() => {});
    return () => { vivo = false; };
  }, [doctorId, date]);

  async function alterarAgenda(acao: "encerrar" | "reabrir") {
    setEncerrando(true);
    try {
      const res = await fetch("/api/admin/agenda-encerrada", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doctorId, date, acao }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "Não foi possível alterar a agenda.");
        return;
      }
      setAgendaEncerrada(acao === "encerrar");
      setShowAddForm(false);
      setConfirmEncerrar(false);
    } finally {
      setEncerrando(false);
    }
  }

  const selectedDoctor = doctors.find((d) => d.id === doctorId);
  const selectedPatient = patients.find((p) => p.id === addForm.patientId);

  const onlyDigits = (s: string) => s.replace(/\D/g, "");
  const normalizedQuery = patientQuery.trim().toLowerCase();
  const queryDigits = onlyDigits(patientQuery);
  const selectablePatients = patients.filter(
    (p) => p.id === addForm.patientId || !scheduledPatientIds.has(p.id)
  );
  const filteredPatients =
    normalizedQuery.length === 0
      ? selectablePatients
      : selectablePatients.filter((p) => {
          const nameMatch = p.full_name.toLowerCase().includes(normalizedQuery);
          const cpfMatch = queryDigits.length > 0 && (p.cpf ?? "").replace(/\D/g, "").includes(queryDigits);
          return nameMatch || cpfMatch;
        });

  function selectPatient(p: Patient) {
    setAddForm((f) => ({ ...f, patientId: p.id }));
    setPatientQuery(p.full_name);
    setPatientDropdownOpen(false);
    setPatientHasHistory(false);
    // Já teve consulta antes? Mostra um lembrete de que pode ser retorno.
    fetch(`/api/admin/patients/${p.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const past = (d?.appointments ?? []).filter(
          (a: { status: string }) => a.status !== "cancelado"
        );
        setPatientHasHistory(past.length > 0);
      })
      .catch(() => {});
  }

  async function handleAddToQueue(e: React.FormEvent) {
    e.preventDefault();
    if (!doctorId || !date) return;
    if (!addForm.patientId) {
      alert("Selecione um paciente na busca antes de confirmar.");
      return;
    }
    if (!addForm.tipo) {
      alert("Marque se é primeiro atendimento (rotina) ou retorno.");
      return;
    }
    setAdding(true);
    try {
      const res = await fetch("/api/admin/appointments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId: addForm.patientId,
          doctorId,
          specialtyId: addForm.specialtyId,
          scheduledDate: date,
          tipoConsulta: addForm.tipo,
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        alert(err.error);
        return;
      }
      const created = await res.json().catch(() => ({}));
      if (examFilesToUpload.length > 0) {
        // Liga os exames a essa consulta (aparecem nela no histórico do paciente).
        await uploadPatientDocuments(addForm.patientId, examFilesToUpload, created?.appointment?.id);
      }
      setAddForm({ patientId: "", specialtyId: addForm.specialtyId, tipo: "" });
      setPatientQuery("");
      setExamFilesToUpload([]);
      setShowAddForm(false);
      await loadQueue(doctorId, date);
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="space-y-6">
      <CabineStatus />
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand-teal-dark bg-brand-teal/10 px-4 py-3">
        <div>
          <p className="text-xs font-semibold text-brand-navy">Link fixo da cabine de atendimento</p>
          <p className="text-[11px] text-zinc-500">
            Mesmo link sempre — deixe aberto no computador da cabine.
          </p>
        </div>
        <button
          type="button"
          onClick={copyBoothLink}
          className="shrink-0 rounded-md border border-brand-teal-dark bg-white px-3 py-1.5 text-xs font-medium text-brand-teal-dark hover:bg-brand-teal/10"
        >
          {boothCopied ? "Copiado!" : "Copiar link /atendimento"}
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-zinc-200 bg-white p-4">
        <label className="text-xs">
          <span className="mb-1 block font-medium text-zinc-600">Médico</span>
          <div className="flex items-center gap-2">
          <select
            value={doctorId}
            onChange={(e) => {
              const newDoctorId = e.target.value;
              setDoctorId(newDoctorId);
              const doc = doctors.find((d) => d.id === newDoctorId);
              if (doc?.specialty_id) {
                setAddForm((f) => ({ ...f, specialtyId: doc.specialty_id as string }));
              }
            }}
            className="w-full min-w-[12rem] rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
          >
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} {d.specialties?.name ? `— ${d.specialties.name}` : ""} · {PRESENCE_TEXT[presenceOf(d.last_seen_at, now)]}
              </option>
            ))}
          </select>
          {doctorId && (() => {
            const st = presenceOf(doctors.find((d) => d.id === doctorId)?.last_seen_at, now);
            const cls = st === "on" ? "bg-green-100 text-green-800 font-semibold" : st === "away" ? "bg-yellow-100 text-yellow-800" : "bg-zinc-100 text-zinc-500";
            return <span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] ${cls}`}>{PRESENCE_TEXT[st]}</span>;
          })()}
          </div>
        </label>
        <label className="text-xs">
          <span className="mb-1 block font-medium text-zinc-600">Data</span>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
          />
        </label>
        <button
          type="button"
          onClick={() => setDate(todayIso())}
          className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50"
        >
          Hoje
        </button>
        <button
          type="button"
          onClick={() => {
            setShowAddForm((s) => !s);
            const doc = doctors.find((d) => d.id === doctorId);
            setAddForm({ patientId: "", specialtyId: doc?.specialty_id ?? "", tipo: "" });
            setPatientQuery("");
            setPatientDropdownOpen(false);
            setExamFilesToUpload([]);
          }}
          className="ml-auto rounded-md bg-brand-navy px-4 py-1.5 text-sm font-medium text-white"
        >
          {showAddForm ? "Cancelar" : "+ Adicionar à fila"}
        </button>
        {doctorId && (
          <div className="flex w-full items-center gap-3">
            {agendaEncerrada ? (
              <>
                <span className="rounded-md bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700">🔒 Agenda encerrada neste dia</span>
                <button
                  type="button"
                  disabled={encerrando}
                  onClick={() => alterarAgenda("reabrir")}
                  className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50 disabled:opacity-60"
                >
                  Reabrir agenda
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmEncerrar(true)}
                className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
              >
                🔒 Encerrar agenda do dia
              </button>
            )}
          </div>
        )}
      </div>

      {confirmEncerrar && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <h2 className="text-lg font-bold text-slate-900">Encerrar a agenda de hoje?</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              {selectedDoctor?.name ?? "Médico"} — {date.split("-").reverse().join("/")}
              <br />
              Nenhum novo paciente poderá ser agendado para este dia.
            </p>
            <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              A médica verá um aviso na tela dela até clicar em &quot;Fechar&quot;.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmEncerrar(false)} className="rounded-lg border border-zinc-300 px-4 py-2 text-sm">
                Cancelar
              </button>
              <button
                type="button"
                disabled={encerrando}
                onClick={() => alterarAgenda("encerrar")}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                Encerrar agenda
              </button>
            </div>
          </div>
        </div>
      )}


      {showAddForm && (
        <form
          onSubmit={handleAddToQueue}
          className="grid gap-3 rounded-lg border border-brand-teal-dark bg-white p-4 sm:grid-cols-2"
        >
          <label className="relative text-xs">
            <span className="mb-1 block font-medium text-zinc-600">Paciente (nome ou CPF)</span>
            <input
              type="text"
              required
              autoComplete="off"
              value={patientQuery}
              onChange={(e) => {
                setPatientQuery(e.target.value);
                setAddForm((f) => ({ ...f, patientId: "" }));
                setPatientDropdownOpen(true);
              }}
              onFocus={() => setPatientDropdownOpen(true)}
              onBlur={() => setTimeout(() => setPatientDropdownOpen(false), 150)}
              placeholder="Digite pra buscar..."
              className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
            />
            {selectedPatient && !patientDropdownOpen && (
              <span className="mt-1 block text-[11px] text-brand-teal-dark">
                Selecionado: {selectedPatient.full_name}
              </span>
            )}
            {!selectedPatient && addForm.specialtyId && selectablePatients.length < patients.length && (
              <span className="mt-1 block text-[11px] text-zinc-400">
                Pacientes já agendados nessa especialidade/data não aparecem na busca.
              </span>
            )}
            {patientDropdownOpen && (
              <ul className="absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-zinc-200 bg-white text-sm shadow-lg">
                {filteredPatients.length === 0 ? (
                  <li className="px-3 py-2 text-xs text-zinc-400">
                    Nenhum paciente encontrado. Cadastre em &quot;Pacientes&quot; primeiro.
                  </li>
                ) : (
                  filteredPatients.slice(0, 30).map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => selectPatient(p)}
                        className="flex w-full flex-col items-start px-3 py-2 text-left hover:bg-zinc-50"
                      >
                        <span className="font-medium text-zinc-800">{p.full_name}</span>
                        <span className="text-[11px] text-zinc-500">
                          {p.cpf ? `CPF ${p.cpf}` : "sem CPF cadastrado"}
                        </span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            )}
          </label>
          <label className="text-xs">
            <span className="mb-1 block font-medium text-zinc-600">Especialidade</span>
            <select
              required
              value={addForm.specialtyId}
              onChange={(e) => setAddForm((f) => ({ ...f, specialtyId: e.target.value }))}
              className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
            >
              <option value="">Selecione...</option>
              {specialties.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <div className="text-xs sm:col-span-2">
            <span className="mb-1 block font-medium text-zinc-600">Tipo de consulta</span>
            <TipoConsultaChoice value={addForm.tipo} onChange={(v) => setAddForm((f) => ({ ...f, tipo: v }))} />
            {selectedPatient && patientHasHistory && !addForm.tipo && (
              <span className="mt-1 block text-[11px] text-violet-700">
                Esse paciente já teve consulta antes — confira se é retorno.
              </span>
            )}
          </div>
          <label className="text-xs sm:col-span-2">
            <span className="mb-1 block font-medium text-zinc-600">
              Exames (opcional)
            </span>
            <input
              type="file"
              multiple
              onChange={(e) => setExamFilesToUpload(Array.from(e.target.files ?? []))}
              className="block w-full text-xs text-zinc-600 file:mr-3 file:rounded-md file:border-0 file:bg-brand-teal/15 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-brand-teal-dark hover:file:bg-brand-teal/25"
            />
            {examFilesToUpload.length > 0 && (
              <span className="mt-1 block text-[11px] text-brand-teal-dark">
                {examFilesToUpload.length} arquivo(s) selecionado(s) — {examFilesToUpload.map((f) => f.name).join(", ")}
              </span>
            )}
            <span className="mt-1 block text-[11px] text-zinc-400">
              Aceita fotos ou PDFs dos exames do paciente. Também dá pra anexar depois, direto na fila.
            </span>
          </label>
          <div className="sm:col-span-2">
            <button
              disabled={adding}
              className="rounded-md bg-brand-navy px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            >
              Entrar na fila de {selectedDoctor?.name ?? "médico"}
            </button>
            <p className="mt-1 text-[11px] text-zinc-400">
              Não encontrou o paciente? Cadastre em &quot;Pacientes&quot; primeiro.
            </p>
          </div>
        </form>
      )}

      <div>
        <div className="mb-3 rounded-xl border border-zinc-200 bg-white p-4">
          {(() => {
            const total = queue.length;
            const concl = queue.filter((i) => i.status === "concluido").length;
            const cancel = queue.filter((i) => i.status === "cancelado").length;
            const andam = queue.filter((i) => i.status === "em_andamento").length;
            const pend = total - concl - cancel;
            const aguard = pend - andam;
            const pct = total ? Math.round((concl / total) * 100) : 0;
            return (
              <>
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-700">
          Fila de {selectedDoctor?.name ?? "—"} em{" "}
          {new Date(`${date}T12:00:00.000Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" })}
        </h2>
                    <p className="text-xs text-zinc-400">{total} na fila</p>
                  </div>
                  <div className="flex gap-2">
                    <div className="min-w-[6.5rem] rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-center">
                      <div className="text-2xl font-extrabold leading-none text-emerald-700">{concl}</div>
                      <div className="mt-1 text-[11px] font-semibold text-emerald-700">✓ Concluídas</div>
                    </div>
                    <div className="min-w-[6.5rem] rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-center">
                      <div className="text-2xl font-extrabold leading-none text-amber-700">{pend}</div>
                      <div className="mt-1 text-[11px] font-semibold text-amber-700">⏳ Pendentes</div>
                    </div>
                  </div>
                </div>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-zinc-200">
                  <div className="h-full bg-emerald-500" style={{ width: pct + "%" }} />
                </div>
                <div className="mt-1 flex flex-wrap justify-between gap-2 text-[11px] text-zinc-500">
                  <span>{concl} de {total} concluídas ({pct}%)</span>
                  <span>{andam} em atendimento · {aguard} aguardando · {cancel} canceladas</span>
                </div>
              </>
            );
          })()}
        </div>

        <div className="relative mb-3 flex flex-wrap items-center gap-2">
          <input
            value={ffil.q}
            onChange={(e) => setFfil((f) => ({ ...f, q: e.target.value }))}
            placeholder="Buscar paciente na fila..."
            className="w-full max-w-[14rem] rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
          />
          <button
            type="button"
            onClick={() => setFfilOpen((o) => !o)}
            className={"rounded-md border bg-white px-3 py-1.5 text-sm font-medium " + (nFiltros ? "border-brand-teal-dark text-brand-teal-dark" : "border-zinc-300 text-zinc-600")}
          >
            Filtros
            {nFiltros > 0 && <span className="ml-1.5 rounded-full bg-brand-teal-dark px-1.5 text-[11px] text-white">{nFiltros}</span>} ▾
          </button>
          {ffChips.map((c) => (
            <button key={c.k} type="button" onClick={c.clear} className="rounded-full bg-brand-teal/15 px-2.5 py-0.5 text-xs text-brand-navy">
              {c.label} ✕
            </button>
          ))}
          {filtrando && (
            <button type="button" onClick={() => setFfil(FFIL0)} className="px-1.5 text-xs text-zinc-500 underline">
              Limpar
            </button>
          )}
          <span className="ml-auto text-xs text-zinc-500">
            {shown.length} de {queue.length} na fila
          </span>
          {ffilOpen && (
            <div className="absolute left-0 top-full z-20 mt-2 w-full max-w-sm space-y-3 rounded-xl border border-zinc-200 bg-white p-4 text-sm shadow-xl">
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs">
                  <span className="mb-1 block font-semibold text-brand-navy">Status</span>
                  <select value={ffil.status} onChange={(e) => setFfil((f) => ({ ...f, status: e.target.value }))} className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark">
                    <option value="">Todos</option>
                    <option value="agendado">Aguardando</option>
                    <option value="em_andamento">Em atendimento</option>
                    <option value="concluido">Concluído</option>
                    <option value="faltou">Faltou</option>
                  </select>
                </label>
                <label className="text-xs">
                  <span className="mb-1 block font-semibold text-brand-navy">Documentos</span>
                  <select value={ffil.docs} onChange={(e) => setFfil((f) => ({ ...f, docs: e.target.value }))} className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark">
                    <option value="">Todos</option>
                    <option value="com">Com anexo</option>
                    <option value="sem">Sem anexo</option>
                  </select>
                </label>
                <label className="text-xs">
                  <span className="mb-1 block font-semibold text-brand-navy">Tipo de consulta</span>
                  <select value={ffil.tipo} onChange={(e) => setFfil((f) => ({ ...f, tipo: e.target.value }))} className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark">
                    <option value="">Todos</option>
                    <option value="rotina">Rotina</option>
                    <option value="retorno">Retorno</option>
                    <option value="nenhum">Não informado</option>
                  </select>
                </label>
                <label className="text-xs">
                  <span className="mb-1 block font-semibold text-brand-navy">Especialidade</span>
                  <select value={ffil.esp} onChange={(e) => setFfil((f) => ({ ...f, esp: e.target.value }))} className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark">
                    <option value="">Todas</option>
                    {especialidadesFila.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="flex items-center gap-2 text-xs text-zinc-700">
                <input type="checkbox" checked={ffil.novo} onChange={(e) => setFfil((f) => ({ ...f, novo: e.target.checked }))} />
                Paciente novo (cadastrado hoje)
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setFfil(FFIL0)} className="rounded-md border border-zinc-300 px-2.5 py-1 text-xs text-zinc-700 hover:bg-zinc-50">
                  Limpar
                </button>
                <button type="button" onClick={() => setFfilOpen(false)} className="rounded-md bg-brand-teal px-3 py-1 text-xs font-semibold text-brand-navy">
                  Aplicar
                </button>
              </div>
            </div>
          )}
        </div>

        {loading ? (
          <p className="text-xs text-zinc-400">Carregando...</p>
        ) : queue.length === 0 ? (
          <p className="text-xs text-zinc-400">Nenhum paciente na fila desse dia ainda.</p>
        ) : shown.length === 0 ? (
          <p className="text-xs text-zinc-400">Nenhum paciente na fila com esses filtros.</p>
        ) : (
          <ul className="space-y-2">
            {shown.map(({ item, index }) => (
              <li
                key={item.id}
                className={`flex min-w-0 max-w-full flex-wrap items-center justify-between gap-2 rounded-md border px-4 py-3 text-sm ${
                  item.status === "concluido"
                    ? "bg-gradient-to-r from-green-200 via-green-50 to-white"
                    : item.status === "em_andamento"
                      ? "bg-gradient-to-r from-yellow-200 via-yellow-50 to-white"
                      : item.status === "agendado"
                        ? "bg-gradient-to-r from-sky-200 via-sky-50 to-white"
                        : item.status === "faltou"
                          ? "bg-gradient-to-r from-zinc-200 via-zinc-50 to-white"
                          : "bg-white"
                } ${
                  item.booth_rejected_at
                    ? "border-amber-400 ring-2 ring-amber-300"
                    : index === 0 && item.status === "agendado"
                      ? "border-brand-teal-dark ring-1 ring-brand-teal/40"
                      : item.status === "concluido"
                        ? "border-green-300"
                        : item.status === "em_andamento"
                          ? "border-yellow-300"
                          : item.status === "agendado"
                            ? "border-sky-200"
                            : "border-zinc-200"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold text-white ${
                      item.booth_rejected_at
                        ? "bg-amber-500 ring-4 ring-amber-300"
                        : "bg-brand-navy"
                    }`}
                  >
                    {index + 1}º
                  </span>
                  <div className="min-w-0">
                    <p
                      className={`truncate font-medium ${
                        item.booth_rejected_at ? "text-amber-800" : "text-zinc-800"
                      }`}
                    >
                      {item.patients?.full_name}
                    </p>
                    <p className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
                      <span>
                        {item.specialties?.name ?? ""}
                        {index === 0 && item.status === "agendado" ? " · próximo da fila" : ""}
                      </span>
                      {item.tipo_consulta ? (
                        <button
                          type="button"
                          title="Clique para trocar entre rotina e retorno"
                          onClick={() => setTipo(item, item.tipo_consulta === "rotina" ? "retorno" : "rotina")}
                        >
                          <TipoConsultaBadge tipo={item.tipo_consulta} />
                        </button>
                      ) : (
                        <select
                          value=""
                          onChange={(e) => e.target.value && setTipo(item, e.target.value)}
                          className="rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 outline-none"
                        >
                          <option value="">Primeiro atendimento ou retorno?</option>
                          <option value="rotina">Rotina (primeiro atendimento)</option>
                          <option value="retorno">Retorno</option>
                        </select>
                      )}
                    </p>
                    {item.booth_rejected_at && (
                      <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-amber-700">
                        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                        Disse &quot;não sou eu&quot; na cabine — confira antes de reenviar
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-1.5 sm:w-auto sm:shrink-0">
                  {item.booth_rejected_at && (
                    <button
                      onClick={() => dismissBoothRejected(item)}
                      className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] font-medium text-amber-700 hover:bg-amber-100"
                    >
                      OK, entendi
                    </button>
                  )}
                  <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-600">
                    {STATUS_LABELS[item.status] ?? item.status}
                  </span>
                  <button
                    onClick={() => moveUp(index)}
                    disabled={index === 0 || filtrando}
                    className="rounded-md border border-zinc-300 px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-50 disabled:opacity-30"
                    title="Mover pra cima"
                  >
                    ↑
                  </button>
                  <button
                    onClick={() => moveDown(index)}
                    disabled={index === queue.length - 1 || filtrando}
                    className="rounded-md border border-zinc-300 px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-50 disabled:opacity-30"
                    title="Mover pra baixo"
                  >
                    ↓
                  </button>
                  <button
                    onClick={() => copyLink(item)}
                    className="rounded-md border border-zinc-300 px-2 py-1 text-[10px] font-medium text-zinc-600 hover:bg-zinc-50"
                  >
                    {copiedId === item.id ? "Copiado!" : "Copiar link"}
                  </button>
                  {item.patients?.id && (
                    <button
                      onClick={() => setExpandedVitalsId((cur) => (cur === item.id ? null : item.id))}
                      title="Registrar e ver as aferições de sinais vitais"
                      className={`rounded-md border px-2 py-1 text-[10px] font-medium hover:bg-zinc-50 ${
                        expandedVitalsId === item.id
                          ? "border-brand-teal-dark bg-brand-teal/10 text-brand-teal-dark"
                          : "border-zinc-300 text-zinc-600"
                      }`}
                    >
                      ❤ Sinais vitais
                    </button>
                  )}
                  {item.patients?.id && (
                    <button
                      onClick={() =>
                        setExpandedDocsPatientId((cur) => (cur === item.patients!.id ? null : item.patients!.id))
                      }
                      className={`rounded-md border px-2 py-1 text-[10px] font-medium hover:bg-zinc-50 ${
                        item.patients?.documents?.length > 0
                          ? "border-brand-teal-dark text-brand-teal-dark"
                          : "border-zinc-300 text-zinc-600"
                      }`}
                    >
                      📎 Histórico e documentos
                      {item.patients?.documents?.length > 0 ? ` (${item.patients.documents.length})` : ""}
                    </button>
                  )}
                  {item.status === "agendado" && (
                    <button
                      onClick={() => markCalled(item)}
                      title="Manda esse paciente pra tela da cabine de atendimento, mesmo que não seja o primeiro da fila"
                      className="rounded-md bg-brand-teal-dark px-2.5 py-1 text-[10px] font-medium text-white hover:opacity-90"
                    >
                      Enviar para atendimento
                    </button>
                  )}
                  <button
                    onClick={() => removeFromQueue(item)}
                    className="rounded-md border border-zinc-300 px-2 py-1 text-[10px] font-medium text-zinc-600 hover:bg-zinc-50"
                  >
                    Remover da fila
                  </button>
                  <button
                    onClick={() => cancelAppointment(item)}
                    className="rounded-md border border-red-200 px-2 py-1 text-[10px] font-medium text-red-600 hover:bg-red-50"
                  >
                    Cancelar
                  </button>
                </div>
                {item.patients?.id && expandedVitalsId === item.id && (
                  <VitalSignsPanel
                    patientId={item.patients.id}
                    appointmentId={item.id}
                    appointmentLabel={`hoje${item.specialties?.name ? ` · ${item.specialties.name}` : ""}${
                      item.doctors?.name ? ` · ${item.doctors.name}` : ""
                    }`}
                  />
                )}
                {item.patients?.id && expandedDocsPatientId === item.patients.id && (
                  <DocumentsPanel
                    patientId={item.patients.id}
                    appointmentId={item.id}
                    onChange={(files) =>
                      setQueue((prev) =>
                        prev.map((q) =>
                          q.patients?.id === item.patients!.id
                            ? { ...q, patients: { ...q.patients!, documents: files } }
                            : q
                        )
                      )
                    }
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------
// Exames/documentos do paciente (upload, listagem e remoção) —
// ficam ligados ao paciente, então aparecem tanto no cadastro dele
// quanto em qualquer consulta já colocada na fila, e o médico vê
// tudo que existir do paciente, não só o que entrou junto de um
// agendamento específico.
// ------------------------------------------------------------
interface DocFileWithUrl extends DocFile {
  url: string | null;
}

/**
 * Envia arquivos direto pro cadastro do paciente (usado no formulário
 * de agendamento) — direto pro Storage, sem passar pelo nosso
 * servidor, pra PDFs grandes não serem recusados.
 */
async function uploadPatientDocuments(patientId: string, files: File[], appointmentId?: string) {
  try {
    await uploadPatientDocumentsDirect(`/api/admin/patients/${patientId}/documents`, files, appointmentId);
  } catch (err) {
    alert(
      `Consulta agendada, mas houve um problema ao anexar os documentos: ${
        err instanceof Error ? err.message : "erro desconhecido"
      }. Tente anexar de novo pelo cadastro do paciente ou pela fila.`
    );
  }
}

interface StaffHistoryItem {
  tipo_consulta?: string | null;
  id: string;
  scheduled_at: string;
  status: string;
  doctors: { name: string } | null;
  specialties: { name: string } | null;
}

/**
 * Histórico do paciente na tela da atendente: consultas por data, com os
 * anexos separados entre o que é do médico e o que o paciente trouxe.
 * Na fila, `appointmentId` liga os novos anexos à consulta daquele dia.
 */
function DocumentsPanel({
  patientId,
  appointmentId,
  onChange,
}: {
  patientId: string;
  appointmentId?: string;
  onChange: (files: DocFile[]) => void;
}) {
  const [files, setFiles] = useState<DocFileWithUrl[]>([]);
  const [history, setHistory] = useState<TimelineAppointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [docsRes, histRes] = await Promise.all([
        fetch(`/api/admin/patients/${patientId}/documents`),
        fetch(`/api/admin/patients/${patientId}/history`),
      ]);
      if (docsRes.ok) {
        const data = await docsRes.json();
        setFiles(data.files);
        onChange(data.files);
      }
      if (histRes.ok) {
        const data = (await histRes.json()) as { history: StaffHistoryItem[] };
        setHistory(
          (data.history ?? []).map((h) => ({
            id: h.id,
            scheduled_at: h.scheduled_at,
            status: h.status,
            doctorName: h.doctors?.name ?? null,
            specialty: (h.specialties?.name ?? "") + tipoSuffix(h.tipo_consulta) || null,
          }))
        );
      }
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(e.target.files ?? []);
    if (selected.length === 0) return;
    setUploading(`Enviando ${selected.length} arquivo(s)...`);
    try {
      // Envia direto pro Storage (sem passar pelo nosso servidor), pra
      // PDFs grandes (ex: todos os exames juntos) não serem recusados.
      const updated = await uploadPatientDocumentsDirect<DocFileWithUrl>(
        `/api/admin/patients/${patientId}/documents`,
        selected,
        appointmentId
      );
      setFiles(updated);
      onChange(updated);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Falha ao anexar documento");
      await load();
    } finally {
      setUploading(null);
      e.target.value = "";
    }
  }

  async function handleRemove(doc: TimelineDoc) {
    if (!confirm(`Remover "${doc.name}"?`)) return;
    const res = await fetch(`/api/admin/patients/${patientId}/documents`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: doc.path }),
    });
    if (res.ok) {
      const data = await res.json();
      setFiles(data.files);
      onChange(data.files);
    }
  }

  return (
    <div className="mt-2 rounded-md border border-zinc-200 bg-zinc-50 p-3">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold text-brand-navy">Histórico do paciente</p>
        <label className="inline-block cursor-pointer text-xs">
          <span className="rounded-md bg-brand-teal/15 px-2.5 py-1 text-[11px] font-medium text-brand-teal-dark hover:bg-brand-teal/25">
            {uploading ?? (appointmentId ? "+ Anexar exames desta consulta" : "+ Anexar exame/documento")}
          </span>
          <input type="file" multiple onChange={handleUpload} disabled={!!uploading} className="hidden" />
        </label>
      </div>
      {loading ? (
        <p className="text-[11px] text-zinc-400">Carregando histórico...</p>
      ) : (
        <PatientTimeline
          appointments={history}
          documents={files as TimelineDoc[]}
          currentAppointmentId={appointmentId}
          onPrint={(d) => d.url && printFile(d.url, d.name)}
          onRemove={handleRemove}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------
// Pacientes (cadastro rápido, mesmo endpoint usado no admin)
// ------------------------------------------------------------
function PacientesTab() {
  const [patients, setPatients] = useState<Patient[]>([]);
  const [search, setSearch] = useState("");
  const [form, setForm] = useState({
    fullName: "",
    cpf: "",
    birthDate: "",
    phone: "",
    email: "",
    city: "",
    state: "",
    cep: "",
    address: "",
    addressNumber: "",
    addressComplement: "",
    neighborhood: "",
  });
  const [saving, setSaving] = useState(false);
  const [newPatientDocs, setNewPatientDocs] = useState<File[]>([]);
  const [expandedDocsPatientId, setExpandedDocsPatientId] = useState<string | null>(null);
  const [expandedVitalsId, setExpandedVitalsId] = useState<string | null>(null);
  // Paciente que já existe com o CPF digitado no formulário de cadastro.
  const [cpfMatch, setCpfMatch] = useState<Patient | null>(null);
  const [allPatients, setAllPatients] = useState<Patient[]>([]);
  const [merging, setMerging] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({
    cpf: "",
    birthDate: "",
    phone: "",
    email: "",
    cep: "",
    address: "",
    addressNumber: "",
    addressComplement: "",
    neighborhood: "",
    city: "",
    state: "",
  });
  const [editSaving, setEditSaving] = useState(false);

  const load = useCallback(async (q?: string) => {
    const res = await fetch(`/api/admin/patients${q ? `?q=${encodeURIComponent(q)}` : ""}`);
    if (res.ok) {
      const list = (await res.json()).patients as Patient[];
      setPatients(list);
      if (!q) setAllPatients(list);
    }
  }, []);

  async function checkCpf(value: string) {
    const digits = value.replace(/\D/g, "");
    if (digits.length !== 11) {
      setCpfMatch(null);
      return;
    }
    const res = await fetch(`/api/admin/patients?cpf=${digits}`);
    const data = res.ok ? await res.json() : { matches: [] };
    setCpfMatch((data.matches?.[0] as Patient) ?? null);
  }

  /** Abre o cadastro existente na lista, já com os sinais vitais abertos. */
  function openExisting(p: Patient, withVitals = true) {
    const digits = (p.cpf ?? "").replace(/\D/g, "");
    const q = digits || p.full_name;
    setSearch(q);
    load(q);
    if (withVitals) setExpandedVitalsId(p.id);
    setForm({ fullName: "", cpf: "", birthDate: "", phone: "", email: "", city: "", state: "", cep: "", address: "", addressNumber: "", addressComplement: "", neighborhood: "" });
    setCpfMatch(null);
    setTimeout(() => document.getElementById(`paciente-${p.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 400);
  }

  // Cadastros com o mesmo CPF (o mais antigo é o original).
  const duplicateGroups = (() => {
    const groups = new Map<string, Patient[]>();
    for (const p of allPatients) {
      const d = (p.cpf ?? "").replace(/\D/g, "");
      if (d.length !== 11) continue;
      groups.set(d, [...(groups.get(d) ?? []), p]);
    }
    return [...groups.values()]
      .filter((g) => g.length > 1)
      .map((g) => [...g].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? "")));
  })();

  async function mergeInto(original: Patient, duplicate: Patient) {
    const sameName = original.full_name.trim().toLowerCase() === duplicate.full_name.trim().toLowerCase();
    const msg =
      `Unificar os cadastros?\n\nFICA (original): ${original.full_name}\nSAI (repetido): ${duplicate.full_name}\n\n` +
      "Consultas, sinais vitais e documentos do repetido passam para o original, e o repetido é apagado." +
      (sameName ? "" : "\n\nATENÇÃO: os nomes são diferentes. Confira se é mesmo a mesma pessoa.");
    if (!confirm(msg)) return;
    setMerging(duplicate.id);
    try {
      const res = await fetch(`/api/admin/patients/${original.id}/merge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ duplicateId: duplicate.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error ?? "Falha ao unificar");
        return;
      }
      await load();
      if (search) await load(search);
    } finally {
      setMerging(null);
    }
  }

  useEffect(() => {
    const timeout = setTimeout(load, 0);
    return () => clearTimeout(timeout);
  }, [load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/admin/patients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (!res.ok) {
        const err = await res.json();
        if (res.status === 409 && err.existing) {
          setCpfMatch(err.existing as Patient);
          return;
        }
        alert(err.error);
        return;
      }
      const { patient } = await res.json();
      if (newPatientDocs.length > 0 && patient?.id) {
        await uploadPatientDocuments(patient.id, newPatientDocs);
      }
      setForm({ fullName: "", cpf: "", birthDate: "", phone: "", email: "", city: "", state: "", cep: "", address: "", addressNumber: "", addressComplement: "", neighborhood: "" });
      setNewPatientDocs([]);
      await load(search);
    } finally {
      setSaving(false);
    }
  }

  function startEdit(p: Patient) {
    setEditId(p.id);
    setEditForm({
      cpf: "",
      birthDate: p.birth_date ?? "",
      phone: p.phone ?? "",
      email: p.email ?? "",
      cep: p.cep ?? "",
      address: p.address ?? "",
      addressNumber: p.address_number ?? "",
      addressComplement: p.address_complement ?? "",
      neighborhood: p.neighborhood ?? "",
      city: p.city ?? "",
      state: p.state ?? "",
    });
  }

  async function saveEdit(id: string) {
    if (!confirm("Confirmar a alteração dos dados deste paciente?")) return;
    setEditSaving(true);
    try {
      const res = await fetch(`/api/admin/patients/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editForm.cpf.trim() ? editForm : { ...editForm, cpf: undefined }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error ?? "Não foi possível salvar.");
        return;
      }
      setEditId(null);
      await load(search);
    } finally {
      setEditSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={handleCreate} className="grid gap-3 rounded-lg border border-zinc-200 bg-white p-4 sm:grid-cols-2">
        <label className="text-xs">
          <span className="mb-1 block font-medium text-zinc-600">CPF</span>
          <input
            value={form.cpf}
            onChange={(e) => {
              setForm((f) => ({ ...f, cpf: e.target.value }));
              checkCpf(e.target.value);
            }}
            placeholder="Digite primeiro o CPF"
            className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
          />
        </label>
        {cpfMatch && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 sm:col-span-2">
            <p className="text-xs font-semibold text-amber-800">Paciente já cadastrado com esse CPF</p>
            <p className="mt-0.5 text-sm font-medium text-zinc-800">{cpfMatch.full_name}</p>
            <p className="text-[11px] text-zinc-600">
              CPF {cpfMatch.cpf}
              {cpfMatch.birth_date
                ? ` · nasc. ${new Date(`${cpfMatch.birth_date}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" })}`
                : ""}
              {cpfMatch.city ? ` · ${cpfMatch.city}${cpfMatch.state ? `/${cpfMatch.state}` : ""}` : ""}
            </p>
            <p className="mt-1 text-[11px] text-amber-800">
              Não crie outro cadastro: use o original para registrar os sinais vitais de hoje e colocar na fila.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => openExisting(cpfMatch, true)}
                className="rounded-md bg-brand-navy px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90"
              >
                ❤ Abrir cadastro e registrar sinais vitais
              </button>
              <button
                type="button"
                onClick={() => openExisting(cpfMatch, false)}
                className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
              >
                Só abrir o cadastro
              </button>
            </div>
          </div>
        )}
        <label className="text-xs sm:col-span-2">
          <span className="mb-1 block font-medium text-zinc-600">Nome completo</span>
          <input
            required
            value={form.fullName}
            onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))}
            className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
          />
        </label>
        <label className="text-xs">
          <span className="mb-1 block font-medium text-zinc-600">Nascimento</span>
          <input
            type="date"
            value={form.birthDate}
            onChange={(e) => setForm((f) => ({ ...f, birthDate: e.target.value }))}
            className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
          />
        </label>
        <label className="text-xs">
          <span className="mb-1 block font-medium text-zinc-600">Telefone</span>
          <input
            value={form.phone}
            onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
            className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
          />
        </label>
        <label className="text-xs">
          <span className="mb-1 block font-medium text-zinc-600">E-mail</span>
          <input
            type="email"
            value={form.email}
            onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
            className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
          />
        </label>
        <div className="sm:col-span-2"><AddressFields value={form} onChange={(e) => setForm((f) => ({ ...f, ...e }))} labelCls="mb-1 mt-2 block text-xs font-medium text-zinc-600" inputCls="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark" /></div>
        <label className="text-xs sm:col-span-2">
          <span className="mb-1 block font-medium text-zinc-600">Exames/documentos (opcional)</span>
          <input
            type="file"
            multiple
            onChange={(e) => setNewPatientDocs(Array.from(e.target.files ?? []))}
            className="block w-full text-xs text-zinc-600 file:mr-3 file:rounded-md file:border-0 file:bg-brand-teal/15 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-brand-teal-dark hover:file:bg-brand-teal/25"
          />
          {newPatientDocs.length > 0 && (
            <span className="mt-1 block text-[11px] text-brand-teal-dark">
              {newPatientDocs.length} arquivo(s) selecionado(s) — {newPatientDocs.map((f) => f.name).join(", ")}
            </span>
          )}
        </label>
        <div className="sm:col-span-2">
          <button
            disabled={saving || !!cpfMatch}
            className="rounded-md bg-brand-navy px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          >
            Cadastrar paciente
          </button>
        </div>
      </form>

      {duplicateGroups.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50/60 p-4">
          <p className="text-sm font-semibold text-amber-900">
            Cadastros repetidos ({duplicateGroups.length} {duplicateGroups.length === 1 ? "CPF" : "CPFs"})
          </p>
          <p className="mb-3 text-[11px] text-amber-800">
            O cadastro mais antigo é mantido como original. Unificar passa consultas, sinais vitais e documentos
            do repetido para o original e apaga o repetido.
          </p>
          <div className="space-y-2">
            {duplicateGroups.map((g) => {
              const [original, ...dups] = g;
              return (
                <div key={original.id} className="rounded-md border border-amber-200 bg-white p-3 text-xs">
                  <p className="text-zinc-500">CPF {original.cpf}</p>
                  <p className="mt-1">
                    <span className="mr-1.5 rounded bg-brand-teal/15 px-1.5 py-0.5 text-[10px] font-semibold text-brand-teal-dark">
                      ORIGINAL
                    </span>
                    <b className="text-zinc-800">{original.full_name}</b>
                    <span className="text-zinc-400">
                      {" "}
                      · criado em {original.created_at ? new Date(original.created_at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—"}
                    </span>
                  </p>
                  {dups.map((d) => {
                    const sameName = d.full_name.trim().toLowerCase() === original.full_name.trim().toLowerCase();
                    return (
                      <div key={d.id} className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                        <p>
                          <span className="mr-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                            REPETIDO
                          </span>
                          <b className="text-zinc-800">{d.full_name}</b>
                          <span className="text-zinc-400">
                            {" "}
                            · criado em {d.created_at ? new Date(d.created_at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—"}
                          </span>
                          {!sameName && (
                            <span className="ml-1.5 font-semibold text-red-600">nome diferente — confira</span>
                          )}
                        </p>
                        <button
                          type="button"
                          disabled={merging === d.id}
                          onClick={() => mergeInto(original, d)}
                          className="rounded-md border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                        >
                          {merging === d.id ? "Unificando..." : "Unificar no original"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex items-center gap-2">
        <input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            load(e.target.value);
          }}
          placeholder="Buscar por nome ou CPF..."
          className="w-full max-w-sm rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
        />
      </div>

      <ul className="space-y-2">
        {patients.map((p) => (
          <li key={p.id} id={`paciente-${p.id}`} className="scroll-mt-4 rounded-md border border-zinc-200 bg-white px-4 py-2.5 text-sm">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium text-zinc-800">{p.full_name}</p>
                <p className="text-xs text-zinc-500">
                  {p.cpf ? `CPF ${p.cpf} · ` : ""}
                  {p.phone ?? p.email ?? ""}
                  {p.city ? ` · ${p.city}${p.state ? `/${p.state}` : ""}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 gap-1.5">
              <button onClick={() => startEdit(p)} title="Editar celular, e-mail, nascimento e endereço" className="shrink-0 rounded-md border border-zinc-300 px-2 py-1 text-[10px] font-medium text-zinc-600 hover:bg-zinc-50">✎ Editar cadastro</button>
              <button
                onClick={() => setExpandedVitalsId((cur) => (cur === p.id ? null : p.id))}
                title="Registrar e ver as aferições de sinais vitais"
                className={`shrink-0 rounded-md border px-2 py-1 text-[10px] font-medium hover:bg-zinc-50 ${
                  expandedVitalsId === p.id
                    ? "border-brand-teal-dark bg-brand-teal/10 text-brand-teal-dark"
                    : "border-zinc-300 text-zinc-600"
                }`}
              >
                ❤ Sinais vitais
              </button>
              <button
                onClick={() => setExpandedDocsPatientId((cur) => (cur === p.id ? null : p.id))}
                className={`shrink-0 rounded-md border px-2 py-1 text-[10px] font-medium hover:bg-zinc-50 ${
                  p.documents?.length > 0
                    ? "border-brand-teal-dark text-brand-teal-dark"
                    : "border-zinc-300 text-zinc-600"
                }`}
              >
                📎 Histórico e documentos{p.documents?.length > 0 ? ` (${p.documents.length})` : ""}
              </button>
              </div>
            </div>
            {editId === p.id && (
              <div className="mt-3 rounded-md border border-zinc-200 bg-zinc-50 p-3">
                <p className="mb-2 text-xs text-zinc-500">O nome não pode ser alterado aqui. O CPF só pode ser preenchido quando estiver em branco.</p>
                <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                  <label className="text-xs">
                    <span className="mb-1 block font-medium text-zinc-600">Nome</span>
                    <input value={p.full_name} disabled className="w-full rounded-md border border-zinc-200 bg-zinc-100 px-3 py-1.5 text-sm text-zinc-500" />
                  </label>
                  <label className="text-xs">
                    <span className="mb-1 block font-medium text-zinc-600">CPF</span>
                    {p.cpf ? (
                      <input value={p.cpf} disabled className="w-full rounded-md border border-zinc-200 bg-zinc-100 px-3 py-1.5 text-sm text-zinc-500" />
                    ) : (
                      <input value={editForm.cpf} onChange={(e) => setEditForm((f) => ({ ...f, cpf: e.target.value }))} placeholder="Preencher CPF (só números)" inputMode="numeric" className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark" />
                    )}
                  </label>
                  <label className="text-xs">
                    <span className="mb-1 block font-medium text-zinc-600">Data de nascimento</span>
                    <input type="date" value={editForm.birthDate} onChange={(e) => setEditForm((f) => ({ ...f, birthDate: e.target.value }))} className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark" />
                  </label>
                  <label className="text-xs">
                    <span className="mb-1 block font-medium text-zinc-600">Celular</span>
                    <input value={editForm.phone} onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))} className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark" />
                  </label>
                  <label className="text-xs sm:col-span-2">
                    <span className="mb-1 block font-medium text-zinc-600">E-mail</span>
                    <input value={editForm.email} onChange={(e) => setEditForm((f) => ({ ...f, email: e.target.value }))} className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark" />
                  </label>
                  <div className="sm:col-span-2">
                    <AddressFields value={editForm} onChange={(e) => setEditForm((f) => ({ ...f, ...e }))} labelCls="mb-1 mt-2 block text-xs font-medium text-zinc-600" inputCls="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand-teal-dark" />
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button onClick={() => saveEdit(p.id)} disabled={editSaving} className="rounded-md bg-brand-navy px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50">
                    {editSaving ? "Salvando…" : "Salvar"}
                  </button>
                  <button onClick={() => setEditId(null)} className="rounded-md border border-zinc-300 px-4 py-1.5 text-sm text-zinc-600">Cancelar</button>
                </div>
              </div>
            )}
            {expandedVitalsId === p.id && <VitalSignsPanel patientId={p.id} />}
            {expandedDocsPatientId === p.id && (
              <DocumentsPanel
                patientId={p.id}
                onChange={(files) =>
                  setPatients((prev) => prev.map((q) => (q.id === p.id ? { ...q, documents: files } : q)))
                }
              />
            )}
          </li>
        ))}
        {patients.length === 0 && <p className="text-xs text-zinc-400">Nenhum paciente encontrado.</p>}
      </ul>
    </div>
  );
}
