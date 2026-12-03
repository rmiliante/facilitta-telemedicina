"use client";

import { useEffect, useId, useRef, useState } from "react";
import ControlledPrescription from "@/components/ControlledPrescription";
import { SIGNING_CHANGED_EVENT } from "@/lib/signingEvents";
import { searchExams, findExam, type ExamHit } from "@/lib/examSearch";
import { EXAM_PACKAGES } from "@/data/exames";
import { CATEGORY_LABEL, checkPrescription } from "@/lib/controlledMeds";
import EnmgFormFields, { ApacModelTabs } from "@/components/EnmgFormFields";
import BasicPharmacyPicker from "@/components/BasicPharmacyPicker";
import { EMPTY_ENMG, type ApacModel, type EnmgData } from "@/lib/enmgForm";
import ImagemFormFields from "@/components/ImagemFormFields";
import ApacOficialFields from "@/components/ApacOficialFields";
import { EMPTY_OFICIAL, OFICIAL_MUNICIPIO_PADRAO, procedimentoPar, type OficialData } from "@/lib/apacOficial";
import { EMPTY_IMAGEM, imagemProcedureName, type ImagemData } from "@/lib/imagemForm";

/**
 * Receita digital na tela de consulta: o médico monta a receita / pedido
 * de exame / atestado aqui mesmo, autoriza a assinatura no app do certificado (VIDaaS, BirdID...)
 * (uma vez vale até 8h) e o PDF assinado vai direto pro cadastro do
 * paciente, marcado pra atendente imprimir. Nada é enviado ao paciente.
 */

type Kind = "receita" | "exame" | "atestado" | "apac";

interface Item {
  name: string;
  quantity: string;
  instructions: string;
}

export interface IssuedDocument {
  path: string;
  name: string;
  uploaded_at: string;
  url: string | null;
  kind?: Kind;
  signed?: boolean;
}

interface SigningState {
  ready: boolean;
  missing: string[];
  status: "none" | "awaiting_approval" | "active" | "expired";
  expiresAt: string | null;
  message?: string;
  error?: string;
  accountEmail?: string;
  provider?: { id: string; label: string; appName: string; approval: "push" | "otp" } | null;
}

type Credentials = { email: string; password: string };
type CredChoice = Credentials | null | "cancel";
const SIGN_EMAIL_KEY = "facilitta_sign_email";

const KIND_LABELS: Record<Kind, string> = {
  receita: "Receita",
  exame: "Pedido de exame",
  atestado: "Atestado",
  apac: "Laudo APAC",
};

const EMPTY_ITEM: Item = { name: "", quantity: "", instructions: "" };

interface Template {
  id: string;
  kind: Kind;
  name: string;
  items: Item[];
  notes: string | null;
}
const POLL_MS = 3000;
const APPROVAL_TIMEOUT_MS = 3 * 60 * 1000;

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function PrescriptionPanel({
  appointmentId,
  patientName,
  onIssued,
}: {
  appointmentId: string;
  patientName: string;
  onIssued: (doc: IssuedDocument) => void;
}) {
  const [signing, setSigning] = useState<SigningState | null>(null);
  // Avisa o selo do topo (tempo restante da assinatura) quando a sessão muda.
  useEffect(() => {
    if (signing) window.dispatchEvent(new Event(SIGNING_CHANGED_EVENT));
  }, [signing?.status, signing?.expiresAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>("receita");
  // Cada aba (receita, pedido de exame, atestado) tem a sua própria lista,
  // pra trocar de aba sem levar exames pra receita e vice-versa.
  const [itemsByKind, setItemsByKind] = useState<Record<Kind, Item[]>>(() => ({
    receita: [{ ...EMPTY_ITEM }],
    exame: [{ ...EMPTY_ITEM }],
    atestado: [{ ...EMPTY_ITEM }],
    apac: [{ ...EMPTY_ITEM }],
  }));
  const [notesByKind, setNotesByKind] = useState<Record<Kind, string>>({
    receita: "",
    exame: "",
    atestado: "",
    apac: "",
  });
  const items = itemsByKind[kind];
  const notes = notesByKind[kind];
  // Medicamentos controlados / antimicrobianos na receita (aviso ou bloqueio).
  const controlled = checkPrescription(itemsByKind.receita.map((it) => it.name).filter((n) => n.trim()));
  // Com o fluxo SNCR ligado e a conta da Prescreve vinculada, controle especial e retenção saem digitais.
  const [sncrAtivo, setSncrAtivo] = useState(false);
  useEffect(() => {
    fetch("/api/doctor/prescreve")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setSncrAtivo(!!d?.sncr))
      .catch(() => {});
  }, []);
  const viaSncr = (c: { category: string }) => sncrAtivo && c.category !== "notificacao";
  const controlledBlocked = controlled.some((c) => c.blocked && !viaSncr(c));
  const setItems = (next: Item[] | ((prev: Item[]) => Item[])) =>
    setItemsByKind((all) => ({
      ...all,
      [kind]: typeof next === "function" ? next(all[kind]) : next,
    }));
  const setNotes = (next: string) =>
    setNotesByKind((all) => ({ ...all, [kind]: next }));
  const [phase, setPhase] = useState<
    "edit" | "credentials" | "authorizing" | "emitting"
  >("edit");
  const [signEmail, setSignEmail] = useState("");
  const [signPassword, setSignPassword] = useState("");
  const [signOtp, setSignOtp] = useState("");
  const [credError, setCredError] = useState<string | null>(null);
  const credResolver = useRef<((choice: CredChoice) => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  /** Documentos da última emissão (um ou vários), pra confirmação na coluna. */
  const [lastBatch, setLastBatch] = useState<IssuedDocument[]>([]);
  const cancelledRef = useRef(false);
  /** Modelos salvos pelo médico (ex.: "Hipertensão padrão"). */
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateMsg, setTemplateMsg] = useState<string | null>(null);
  /** Exames digitados à mão por qualquer médico e salvos pra sugerir de novo. */
  const [customExams, setCustomExams] = useState<string[]>([]);
  async function loadCustomExams() {
    const res = await fetch("/api/doctor/exames-personalizados").catch(() => null);
    const data = res?.ok ? await res.json().catch(() => ({})) : {};
    if (Array.isArray(data.names)) setCustomExams(data.names);
  }
  useEffect(() => {
    loadCustomExams();
  }, []);
  /** Laudo de APAC: dados extras do paciente + procedimentos já usados. */
  const [apacExtra, setApacExtra] = useState({ cns: "", motherName: "", sex: "", address: "", cep: "", cid: "", cid2: "" });
  const [apacProcs, setApacProcs] = useState<string[]>([]);
  const apacLoaded = useRef(false);
  const [apacModel, setApacModel] = useState<ApacModel>("livre");
  const [enmg, setEnmg] = useState<EnmgData>(EMPTY_ENMG);
  const [imagem, setImagem] = useState<ImagemData>(EMPTY_IMAGEM);
  const [oficial, setOficial] = useState<OficialData>(EMPTY_OFICIAL);
  const [emitirPar, setEmitirPar] = useState(true);
  const [apacBirth, setApacBirth] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => {
    if (!open || kind !== "apac" || apacLoaded.current) return;
    apacLoaded.current = true;
    fetch(`/api/doctor/appointments/${appointmentId}/apac`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setApacProcs(Array.isArray(d.procedures) ? d.procedures : []);
        if (d.patient) {
          setApacExtra((prev) => ({
            ...prev,
            cns: d.patient.cns ?? "",
            motherName: d.patient.mother_name ?? "",
            sex: d.patient.sex ?? "",
            address: d.patient.address ?? "",
            cep: d.patient.cep ?? "",
          }));
          setApacBirth(d.patient.birth_date ?? null);
          setEnmg((prev) => ({
            ...prev,
            municipality: prev.municipality || d.patient.city || "",
            phoneMobile: prev.phoneMobile || d.patient.phone || "",
          }));
          setImagem((prev) => ({
            ...prev,
            municipality: prev.municipality || d.patient.city || "",
            phoneMobile: prev.phoneMobile || d.patient.phone || "",
          }));
          setOficial((prev) => {
            const city = String(d.patient.city ?? "").trim();
            const outra = city !== "" && city.toUpperCase() !== OFICIAL_MUNICIPIO_PADRAO.municipality;
            return {
              ...prev,
              // Jacobina já vem preenchida; paciente de outra cidade troca município/UF e limpa o IBGE.
              ...(outra ? { municipality: city.toUpperCase(), ibge: "", uf: String(d.patient.state ?? "").toUpperCase().slice(0, 2) } : {}),
              telefone: prev.telefone || d.patient.phone || "",
            };
          });
          setApacExtra((prev) => ({ ...prev, cep: prev.cep || (String(d.patient.city ?? "").trim() === "" || String(d.patient.city).toUpperCase() === OFICIAL_MUNICIPIO_PADRAO.municipality ? OFICIAL_MUNICIPIO_PADRAO.cep : "") }));
        }
      })
      .catch(() => {
        apacLoaded.current = false;
      });
  }, [open, kind, appointmentId]);

  async function loadTemplates() {
    const res = await fetch("/api/doctor/modelos").catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (res?.ok) setTemplates(data.templates ?? []);
  }

  function applyTemplate(t: Template) {
    const hasContent =
      t.kind === "atestado" ? notesByKind.atestado.trim() : itemsByKind[t.kind].some((it) => it.name.trim());
    if (hasContent && !confirm(`Substituir o que já está preenchido pelo modelo "${t.name}"?`)) return;
    setItemsByKind((all) => ({
      ...all,
      [t.kind]: t.items.length ? t.items.map((it) => ({ ...EMPTY_ITEM, ...it })) : [{ ...EMPTY_ITEM }],
    }));
    setNotesByKind((all) => ({ ...all, [t.kind]: t.notes ?? "" }));
    setTemplateMsg(null);
  }

  async function saveTemplate() {
    const clean = items.filter((it) => it.name.trim());
    if (kind === "atestado" ? !notes.trim() : clean.length === 0) {
      setTemplateMsg("Preencha antes de salvar como modelo.");
      return;
    }
    const name = prompt(`Nome do modelo de ${KIND_LABELS[kind].toLowerCase()} (ex.: Hipertensão padrão):`)?.trim();
    if (!name) return;
    const res = await fetch("/api/doctor/modelos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, name, items: kind === "atestado" ? [] : clean, notes }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) {
      setTemplateMsg(data.error ?? "Não foi possível salvar o modelo.");
      return;
    }
    setTemplates((all) => [...all, data.template].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")));
    setTemplateMsg(`Modelo "${name}" salvo.`);
  }

  async function deleteTemplate(t: Template) {
    if (!confirm(`Excluir o modelo "${t.name}"?`)) return;
    const res = await fetch(`/api/doctor/modelos/${t.id}`, { method: "DELETE" }).catch(() => null);
    if (res?.ok) setTemplates((all) => all.filter((x) => x.id !== t.id));
  }

  async function loadSigning(): Promise<SigningState | null> {
    const res = await fetch("/api/doctor/signing-session").catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    if (!res?.ok) {
      setSigning(null);
      if (data?.error) setError(data.error);
      return null;
    }
    setSigning(data);
    return data;
  }

  useEffect(() => {
    const t = setTimeout(() => {
      fetch("/api/doctor/signing-session")
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => data && setSigning(data))
        .catch(() => {});
    }, 0);
    // Renovação feita pelo selo do topo ou por outra tela: recarrega o estado.
    const onChanged = () => {
      fetch("/api/doctor/signing-session")
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => data && setSigning(data))
        .catch(() => {});
    };
    window.addEventListener(SIGNING_CHANGED_EVENT, onChanged);
    return () => {
      clearTimeout(t);
      window.removeEventListener(SIGNING_CHANGED_EVENT, onChanged);
    };
  }, []);

  function openModal(k: Kind) {
    setKind(k);
    setItemsByKind({
      receita: [{ ...EMPTY_ITEM }],
      exame: [{ ...EMPTY_ITEM }],
      atestado: [{ ...EMPTY_ITEM }],
    apac: [{ ...EMPTY_ITEM }],
    });
    setNotesByKind({ receita: "", exame: "", atestado: "", apac: "" });
    setEnmg((p) => ({ ...p, procedures: [], comorbidities: [], hypotheses: "" }));
    setError(null);
    setTemplateMsg(null);
    setPhase("edit");
    setOpen(true);
    loadTemplates();
  }

  function closeModal() {
    cancelledRef.current = true;
    credResolver.current?.("cancel");
    credResolver.current = null;
    setOpen(false);
    setPhase("edit");
  }

  function updateItem(index: number, patch: Partial<Item>) {
    setItems((prev) =>
      prev.map((it, i) => (i === index ? { ...it, ...patch } : it)),
    );
  }

  /** Garante sessão de assinatura ativa: dispara a aprovação no app do certificado e espera a aprovação. */
  async function ensureAuthorized(): Promise<boolean> {
    const current = await loadSigning();
    if (current?.status === "active") return true;

    let state = current;
    if (!state || state.status !== "awaiting_approval") {
      // Passo 1 (tela 7): conta de assinatura (CRM na assinatura) ou só VIDaaS.
      let savedEmail = "";
      try {
        savedEmail = localStorage.getItem(SIGN_EMAIL_KEY) ?? "";
      } catch {
        // sem armazenamento local: usa o e-mail do login
      }
      setSignEmail(savedEmail || current?.accountEmail || "");
      setSignPassword("");
      setCredError(null);

      for (;;) {
        setPhase("credentials");
        const choice = await new Promise<CredChoice>((resolve) => {
          credResolver.current = resolve;
        });
        credResolver.current = null;
        if (choice === "cancel" || cancelledRef.current) {
          setPhase("edit");
          return false;
        }

        setPhase("authorizing");
        const res = await fetch("/api/doctor/signing-session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...(choice ?? {}), ...(signing?.provider?.approval === "otp" ? { otp: signOtp } : {}) }),
        }).catch(() => null);
        const data = res ? await res.json().catch(() => ({})) : {};
        setSignPassword("");
        if (!res?.ok) {
          if (choice && res?.status === 401) {
            setCredError(
              data.error ?? "E-mail ou senha da conta de assinatura inválidos.",
            );
            continue; // volta pro passo 1
          }
          setError(
            data.error ?? "Não foi possível pedir a autorização no app do certificado.",
          );
          setPhase("edit");
          return false;
        }
        if (choice) {
          try {
            localStorage.setItem(SIGN_EMAIL_KEY, choice.email);
          } catch {
            // ignora
          }
        }
        state = data as SigningState;
        setSigning(state);
        if (state.status === "active") return true;
        break;
      }
    } else {
      setPhase("authorizing");
    }

    const started = Date.now();
    while (
      !cancelledRef.current &&
      Date.now() - started < APPROVAL_TIMEOUT_MS
    ) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      const s = await loadSigning();
      if (s?.status === "active") return true;
      if (!s || s.status === "expired" || s.status === "none") {
        setError(
          s?.message ??
            "A autorização não foi aprovada a tempo. Tente de novo.",
        );
        setPhase("edit");
        return false;
      }
    }
    if (!cancelledRef.current)
      setError("A autorização não foi aprovada a tempo. Tente de novo.");
    setPhase("edit");
    return false;
  }

  /**
   * API de Prescrições: garante a sessão do certificado (VIDaaS) na conta Prescreve da médica.
   * true = sessão ativa (emitir por essa via) · false = cancelou ou falhou · null = não usa essa via.
   */
  async function ensurePrescricoes(): Promise<boolean | null> {
    if (signing?.provider?.approval === "otp") return null;
    const info = await fetch("/api/doctor/prescreve")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!info?.ativo || !info.vinculado) return null;
    if (info.conectado) return true;

    setPhase("authorizing");
    const chamar = (body: Record<string, unknown>) =>
      fetch("/api/doctor/prescreve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
        .then((r) => r.json())
        .catch(() => null);

    const ini = await chamar({ action: "vidaas_iniciar" });
    if (!ini?.ok || !ini.code) {
      setError(ini?.error ?? "Não foi possível pedir a autorização no app do certificado.");
      setPhase("edit");
      return false;
    }
    const started = Date.now();
    while (!cancelledRef.current && Date.now() - started < APPROVAL_TIMEOUT_MS) {
      const st = await chamar({ action: "vidaas_aguardar", code: ini.code });
      if (st?.conectado) return true;
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    if (!cancelledRef.current) setError("A autorização não foi aprovada a tempo. Tente de novo.");
    setPhase("edit");
    return false;
  }

  /** Itens de cada aba (no laudo ENMG o procedimento vem das caixinhas marcadas). */
  const itemsFor = (k: Kind): Item[] =>
    k === "apac" && apacModel === "imagem"
      ? imagem.regiao
        ? [{ name: imagemProcedureName(imagem), quantity: "1", instructions: "" }]
        : []
      : k === "apac" && apacModel === "enmg"
      ? enmg.procedures.length
        ? [{ name: "Eletroneuromiografia", quantity: "1", instructions: "" }]
        : []
      : itemsByKind[k];

  /** Abre o PDF do formulário ENMG sem assinar (só pra conferir). */
  async function previewEnmg() {
    setError(null);
    setPreviewing(true);
    const w = window.open("", "_blank");
    try {
      const res = await fetch(`/api/doctor/appointments/${appointmentId}/prescription`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "apac",
          preview: true,
          items: apacModel === "livre" ? itemsByKind.apac : [],
          notes: notesByKind.apac,
          apac:
            apacModel === "imagem"
              ? { ...apacExtra, model: "imagem", imagem }
              : apacModel === "livre"
                ? { ...apacExtra, model: "livre", oficial }
                : { ...apacExtra, model: "enmg", enmg },
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        w?.close();
        setError(d.error ?? "Não foi possível gerar a pré-visualização.");
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      if (w) w.location.href = url;
      else window.open(url, "_blank");
    } catch {
      w?.close();
      setError("Falha ao gerar a pré-visualização. Verifique a conexão.");
    } finally {
      setPreviewing(false);
    }
  }

  /** Abas com conteúdo pra emitir (receita/exame com item, atestado com texto). */
  const filledKinds = (Object.keys(KIND_LABELS) as Kind[]).filter((k) =>
    k === "atestado"
      ? notesByKind[k].trim() !== ""
      : itemsFor(k).some((it) => it.name.trim()),
  );

  /**
   * Assina e emite um ou mais documentos — cada um vira um PDF separado
   * (a receita vai pra farmácia, o pedido pro laboratório...). A aprovação
   * no VIDaaS vale pro plantão, então não pede de novo entre um e outro.
   */
  async function emitKinds(kinds: Kind[]) {
    setError(null);
    cancelledRef.current = false;

    if (kinds.includes("receita") && controlledBlocked) {
      setKind("receita");
      setError("A receita tem medicamento que não pode sair em receita digital comum. Veja o aviso acima da lista.");
      return;
    }
    for (const k of kinds) {
      const clean = itemsFor(k).filter((it) => it.name.trim());
      if (k === "atestado" ? !notesByKind[k].trim() : clean.length === 0) {
        setKind(k);
        setError(
          k === "atestado"
            ? "Escreva o texto do atestado."
            : k === "receita"
              ? "Inclua pelo menos um medicamento."
              : k === "apac"
                ? "Informe o procedimento solicitado."
                : "Inclua pelo menos um exame.",
        );
        return;
      }
    }

    const done: Kind[] = [];
    const batch: IssuedDocument[] = [];
    // Cintilografia de miocárdio: a regulação pede 2 laudos (estresse e repouso), um para cada código.
    const par = apacModel === "livre" && emitirPar ? procedimentoPar(oficial.procCode) : null;
    const jobs: { k: Kind; par: boolean }[] = kinds.flatMap((k): { k: Kind; par: boolean }[] => (k === "apac" && par ? [{ k, par: false }, { k, par: true }] : [{ k, par: false }]));
    for (const [idx, job] of jobs.entries()) {
      const k = job.k;
      const clean = job.par && par ? [{ name: par.name, quantity: "1", instructions: "" }] : itemsFor(k).filter((it) => it.name.trim());
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        // Exame, atestado e receita simples saem pela API de Prescrições (sessão do certificado na
        // conta Prescreve); APAC/laudo seguem pela assinatura do plantão.
        const viaNova = k === "apac" ? null : await ensurePrescricoes();
        if (viaNova === false) return;
        if (viaNova !== true && !(await ensureAuthorized())) return;
        if (cancelledRef.current) return;

        setPhase("emitting");
        setProgress(
          jobs.length > 1
            ? `Assinando ${idx + 1} de ${jobs.length} (${KIND_LABELS[k]})...`
            : null,
        );
        const res = await fetch(
          `/api/doctor/appointments/${appointmentId}/prescription`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kind: k,
              items: k === "atestado" ? [] : clean,
              notes: notesByKind[k],
              apac:
                k === "apac"
                  ? {
                      ...apacExtra,
                      model: apacModel,
                      enmg: apacModel === "enmg" ? enmg : undefined,
                      imagem: apacModel === "imagem" ? imagem : undefined,
                      oficial: apacModel === "livre" ? (job.par && par ? { ...oficial, procCode: par.code, secundarios: [] } : oficial) : undefined,
                    }
                  : undefined,
            }),
          },
        ).catch(() => null);
        const data = res ? await res.json().catch(() => ({})) : {};

        if (res?.ok) {
          // Pedido de exame sai com uma página por exame: data.documents traz todas.
          const docs = ((data.documents as IssuedDocument[] | undefined) ?? [data.document as IssuedDocument]);
          for (const doc of docs) {
            onIssued(doc);
            batch.push(doc);
          }
          done.push(k);
          setLastBatch([...batch]);
          // Limpa a aba emitida: se outra falhar, tentar de novo não duplica esta.
          setItemsByKind((all) => ({ ...all, [k]: [{ ...EMPTY_ITEM }] }));
          setNotesByKind((all) => ({ ...all, [k]: "" }));
          if (k === "apac") setEnmg((p) => ({ ...p, procedures: [], comorbidities: [], hypotheses: "" }));
          if (k === "apac") setImagem((p) => ({ ...p, regiao: "", contraste: "", detalhe: "", safety: [], hypotheses: "" }));
          ok = true;
          if (k === "exame") loadCustomExams();
        } else if (res?.status === 409 && data.needsSession && attempt === 0) {
          setSigning((st) => (st ? { ...st, status: "none" } : st));
          // pede nova autorização e tenta de novo
        } else {
          setKind(k);
          setError(
            `${KIND_LABELS[k]}: ${data.error ?? "falha ao emitir. Verifique a conexão e tente de novo."}` +
              (done.length
                ? ` (${done.map((d) => KIND_LABELS[d]).join(" e ")} já emitido${done.length > 1 ? "s" : ""}.)`
                : ""),
          );
          setPhase("edit");
          setProgress(null);
          return;
        }
      }
      if (!ok) {
        setPhase("edit");
        setProgress(null);
        return;
      }
    }

    setOpen(false);
    setPhase("edit");
    setProgress(null);
  }

  function handleEmit() {
    return emitKinds([kind]);
  }

  /** Adiciona os exames do pacote que ainda não estão no pedido (aproveita linhas vazias). */
  function addExamPackage(names: string[]) {
    setItems((prev) => {
      const have = new Set(prev.map((it) => it.name.trim().toLowerCase()));
      const kept = prev.filter(
        (it) => it.name.trim() || it.instructions.trim(),
      );
      const added = names
        .filter((n) => !have.has(n.toLowerCase()))
        .map((n) => ({
          ...EMPTY_ITEM,
          name: n,
          instructions: findExam(n)?.prep ?? "",
        }));
      const next = [...kept, ...added];
      return next.length > 0 ? next : [{ ...EMPTY_ITEM }];
    });
  }

  const statusLine =
    signing?.status === "active" && signing.expiresAt
      ? `Assinatura ativa até ${formatTime(signing.expiresAt)}`
      : signing && !signing.ready
        ? `Falta no cadastro: ${signing.missing.join(", ")}`
        : `Assinatura inativa · aprova no ${signing?.provider?.label ?? "app do certificado"} ao emitir`;

  const last = lastBatch[lastBatch.length - 1];
  const btn =
    "flex h-8 items-center justify-center gap-1 rounded-md px-2 text-xs font-semibold transition-colors";

  return (
    <div className="border-b border-zinc-200 px-3 py-2.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wide text-zinc-500">
          Emitir documento
        </span>
        <span
          className={`truncate text-[10px] font-medium ${
            signing?.status === "active"
              ? "text-brand-teal-dark"
              : signing && !signing.ready
                ? "text-amber-700"
                : "text-zinc-500"
          }`}
        >
          {statusLine}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        <button
          type="button"
          onClick={() => openModal("receita")}
          className={`${btn} bg-brand-navy text-white hover:opacity-90`}
        >
          Receita
        </button>
        <button
          type="button"
          onClick={() => openModal("exame")}
          className={`${btn} border border-zinc-300 text-brand-navy hover:bg-zinc-50`}
        >
          Pedido de exame
        </button>
        <button
          type="button"
          onClick={() => openModal("atestado")}
          className={`${btn} border border-zinc-300 text-brand-navy hover:bg-zinc-50`}
        >
          Atestado
        </button>
        <button
          type="button"
          onClick={() => openModal("apac")}
          className={`${btn} col-span-3 border border-zinc-300 text-brand-navy hover:bg-zinc-50`}
        >
          Laudo APAC
        </button>
      </div>
      {last && (
        <div className="mt-2 rounded-md bg-brand-teal/10 px-2.5 py-1.5 text-[11px] text-brand-navy">
          <p className="mb-0.5">
            {lastBatch.length > 1
              ? `${lastBatch.length} documentos emitidos`
              : "Documento emitido"}{" "}
            às {formatTime(last.uploaded_at)} ·{" "}
            {lastBatch.length > 1 ? "foram" : "foi"} pra impressão
          </p>
          <ul className="flex flex-wrap gap-x-3 gap-y-0.5">
            {lastBatch.map((d) => (
              <li key={d.path}>
                <strong>{KIND_LABELS[d.kind ?? "receita"]}</strong>
                {d.url && (
                  <a
                    href={d.url}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-1 font-semibold text-brand-teal-dark underline"
                  >
                    Ver PDF
                  </a>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-brand-navy/55 p-4">
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3">
              <div>
                <p className="text-base font-semibold text-brand-navy">
                  Novo documento
                </p>
                <p className="text-[11px] text-zinc-500">
                  {patientName} · assinado com seu certificado ICP-Brasil
                  (VIDaaS) · vai pro cadastro da paciente
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Fechar"
                className="h-10 w-10 rounded-md bg-zinc-100 text-lg text-brand-navy hover:bg-zinc-200"
              >
                ×
              </button>
            </div>

            {phase === "credentials" ? (
              <div className="grid gap-0 md:grid-cols-2">
                <form
                  className="flex flex-col gap-3 border-b border-zinc-200 px-6 py-6 md:border-b-0 md:border-r"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!signPassword) return;
                    credResolver.current?.({
                      email: signEmail.trim(),
                      password: signPassword,
                    });
                  }}
                >
                  <p className="text-[11px] font-bold uppercase tracking-wide text-brand-teal-dark">
                    Autorizar assinatura de hoje · vale até 8 horas
                  </p>
                  <p className="text-base font-semibold text-brand-navy">
                    1. Entrar na conta de assinatura
                  </p>
                  <label className="text-xs">
                    <span className="mb-1 block font-medium text-zinc-600">
                      E-mail da conta
                    </span>
                    <input
                      type="email"
                      value={signEmail}
                      onChange={(e) => setSignEmail(e.target.value)}
                      autoComplete="username"
                      className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-brand-teal-dark"
                    />
                  </label>
                  <label className="text-xs">
                    <span className="mb-1 block font-medium text-zinc-600">
                      Senha da conta de assinatura
                    </span>
                    <input
                      type="password"
                      value={signPassword}
                      onChange={(e) => setSignPassword(e.target.value)}
                      autoComplete="current-password"
                      autoFocus
                      className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-brand-teal-dark"
                    />
                  </label>
                  {signing?.provider?.approval === "otp" && (
                    <label className="text-xs">
                      <span className="mb-1 block font-medium text-zinc-600">
                        Código do app {signing.provider.label}
                      </span>
                      <input
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        value={signOtp}
                        onChange={(e) => setSignOtp(e.target.value.replace(/[^\d\s]/g, ""))}
                        placeholder="6 dígitos"
                        className="w-40 rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-brand-teal-dark"
                      />
                    </label>
                  )}
                  <p className="text-[11px] text-zinc-500">
                    Com a conta, o seu CRM vai gravado dentro da assinatura. A
                    senha não fica guardada no sistema.
                  </p>
                  {credError && (
                    <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
                      {credError}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={!signPassword || !signEmail.trim()}
                    className="mt-1 rounded-md bg-brand-navy px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    Continuar
                  </button>
                </form>
                <div className="flex flex-col gap-3 bg-zinc-50 px-6 py-6">
                  <p className="text-base font-semibold text-zinc-600">
                    2. Aprovar no app {signing?.provider?.label ?? "do certificado"}
                  </p>
                  <p className="text-sm text-zinc-600">
                    {signing?.provider?.approval === "otp"
                      ? "Depois do passo 1, digite o código do app abaixo e pronto."
                      : "Depois do passo 1, chega o pedido no celular. Toque em Autorizar e pronto."}
                  </p>
                  <div className="mt-auto rounded-md border border-zinc-200 bg-white p-3 text-xs text-zinc-600">
                    <p className="font-semibold text-brand-navy">
                      Sem conta de assinatura?
                    </p>
                    <p className="mt-1">
                      Dá para seguir só com o {signing?.provider?.label ?? "certificado"}: a receita continua com
                      validade legal, só sem o CRM gravado dentro da assinatura.
                      Crie a conta em <strong>Minha assinatura</strong>, no
                      menu.
                    </p>
                    <button
                      type="button"
                      onClick={() => credResolver.current?.(null)}
                      className="mt-2 font-semibold text-brand-teal-dark underline"
                    >
                      Pular e usar só o {signing?.provider?.label ?? "certificado"}
                    </button>
                  </div>
                </div>
              </div>
            ) : phase === "authorizing" ? (
              <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
                <span className="h-10 w-10 animate-spin rounded-full border-4 border-brand-teal/30 border-t-brand-teal-dark" />
                <p className="text-lg font-semibold text-brand-navy">
                  Confirme a assinatura no seu celular
                </p>
                <p className="max-w-md text-sm text-zinc-600">
                  Enviamos um pedido para o app <strong>{signing?.provider?.label ?? "do seu certificado"}</strong>. Toque
                  em Autorizar. Essa autorização vale por até 8 horas: nas
                  próximas receitas de hoje não vai precisar de novo.
                </p>
                <button
                  type="button"
                  onClick={closeModal}
                  className="mt-2 rounded-md border border-zinc-300 px-4 py-2 text-xs text-zinc-600 hover:bg-zinc-50"
                >
                  Cancelar
                </button>
              </div>
            ) : (
              <>
                <ControlledPrescription appointmentId={appointmentId} onIssued={onIssued} />
<div className="flex gap-1 border-b border-zinc-100 px-5 pt-3">
                  {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => {
                        setKind(k);
                        setError(null);
                      }}
                      disabled={phase === "emitting"}
                      className={`rounded-t-md px-3 py-2 text-xs font-medium ${
                        kind === k
                          ? "bg-brand-navy text-white"
                          : "text-zinc-600 hover:bg-zinc-100"
                      }`}
                    >
                      {KIND_LABELS[k]}
                      {filledKinds.includes(k) && (
                        <span
                          className={`ml-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle ${kind === k ? "bg-brand-teal" : "bg-brand-teal-dark"}`}
                          title="Preenchido"
                        />
                      )}
                    </button>
                  ))}
                </div>

                <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-zinc-500">Meus modelos:</span>
                    {templates.filter((t) => t.kind === kind).length === 0 && (
                      <span className="text-[11px] text-zinc-400">nenhum ainda</span>
                    )}
                    {templates
                      .filter((t) => t.kind === kind)
                      .map((t) => (
                        <span key={t.id} className="inline-flex items-center rounded-full border border-brand-navy/30 bg-white text-[11px] font-medium text-brand-navy">
                          <button type="button" onClick={() => applyTemplate(t)} className="rounded-l-full py-0.5 pl-2.5 pr-1 hover:bg-brand-teal/10" title="Usar este modelo">
                            {t.name}
                          </button>
                          <button type="button" onClick={() => deleteTemplate(t)} className="rounded-r-full px-1.5 py-0.5 text-zinc-400 hover:text-red-600" title="Excluir modelo" aria-label={`Excluir modelo ${t.name}`}>
                            ×
                          </button>
                        </span>
                      ))}
                    <button type="button" onClick={saveTemplate} className="rounded-full px-2 py-0.5 text-[11px] font-semibold text-brand-teal-dark hover:bg-brand-teal/10">
                      + Salvar como modelo
                    </button>
                    {templateMsg && <span className="text-[11px] text-zinc-500">{templateMsg}</span>}
                  </div>
                  {kind === "apac" && apacModel === "imagem" ? (
                    <div className="space-y-3">
                      <ApacModelTabs model={apacModel} onChange={setApacModel} />
                      <ImagemFormFields
                        patientName={patientName}
                        birthDate={apacBirth}
                        apac={apacExtra}
                        setApac={setApacExtra}
                        imagem={imagem}
                        setImagem={setImagem}
                        notes={notes}
                        setNotes={setNotes}
                        onPreview={previewEnmg}
                        previewing={previewing}
                      />
                    </div>
                  ) : kind === "apac" && apacModel === "enmg" ? (
                    <div className="space-y-3">
                      <ApacModelTabs model={apacModel} onChange={setApacModel} />
                      <EnmgFormFields
                        patientName={patientName}
                        birthDate={apacBirth}
                        apac={apacExtra}
                        setApac={setApacExtra}
                        enmg={enmg}
                        setEnmg={setEnmg}
                        notes={notes}
                        setNotes={setNotes}
                        onPreview={previewEnmg}
                        previewing={previewing}
                      />
                    </div>
                  ) : kind === "apac" ? (
                    <div className="space-y-3">
                      <ApacModelTabs model={apacModel} onChange={setApacModel} />
                      <p className="text-[11px] text-zinc-500">
                        Laudo para Solicitação/Autorização de Procedimento Ambulatorial (modelo do Ministério da Saúde). Campos com * são obrigatórios; o cadastro do paciente é atualizado ao emitir.
                      </p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {(
                          [
                            ["cns", "CNS (Cartão SUS) *"],
                            ["motherName", "Nome da mãe *"],
                            ["address", "Endereço *"],
                            ["cep", "CEP"],
                          ] as const
                        ).map(([f, label]) => (
                          <label key={f} className="block text-xs">
                            <span className="mb-1 block font-medium text-zinc-600">{label}</span>
                            <input
                              value={apacExtra[f]}
                              onChange={(e) => setApacExtra((prev) => ({ ...prev, [f]: e.target.value }))}
                              className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
                            />
                          </label>
                        ))}
                        <label className="block text-xs">
                          <span className="mb-1 block font-medium text-zinc-600">Sexo</span>
                          <select
                            value={apacExtra.sex}
                            onChange={(e) => setApacExtra((prev) => ({ ...prev, sex: e.target.value }))}
                            className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
                          >
                            <option value="">—</option>
                            <option value="Feminino">Feminino</option>
                            <option value="Masculino">Masculino</option>
                          </select>
                        </label>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-[1fr_8rem]">
                        <label className="block text-xs">
                          <span className="mb-1 block font-medium text-zinc-600">Procedimento solicitado *</span>
                          <input
                            list="apac-procedimentos"
                            value={items[0]?.name ?? ""}
                            onChange={(e) => updateItem(0, { name: e.target.value })}
                            placeholder="Digite o nome ou escolha um já usado"
                            className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
                          />
                          <datalist id="apac-procedimentos">
                            {apacProcs.map((n) => (
                              <option key={n} value={n} />
                            ))}
                          </datalist>
                        </label>
                        <label className="block text-xs">
                          <span className="mb-1 block font-medium text-zinc-600">Quantidade</span>
                          <input
                            value={items[0]?.quantity ?? ""}
                            onChange={(e) => updateItem(0, { quantity: e.target.value })}
                            placeholder="1"
                            className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
                          />
                        </label>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <label className="block text-xs">
                          <span className="mb-1 block font-medium text-zinc-600">CID-10 principal *</span>
                          <input
                            value={apacExtra.cid}
                            onChange={(e) => setApacExtra((prev) => ({ ...prev, cid: e.target.value }))}
                            placeholder="Ex.: I50.9"
                            className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
                          />
                        </label>
                        <label className="block text-xs">
                          <span className="mb-1 block font-medium text-zinc-600">CID-10 secundário</span>
                          <input
                            value={apacExtra.cid2}
                            onChange={(e) => setApacExtra((prev) => ({ ...prev, cid2: e.target.value }))}
                            className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
                          />
                        </label>
                      </div>
                      <ApacOficialFields oficial={oficial} setOficial={setOficial} onPreview={previewEnmg} previewing={previewing} onPickProcedure={(name) => updateItem(0, { name })} emitirPar={emitirPar} setEmitirPar={setEmitirPar} cid={apacExtra.cid} />
                      <label className="block text-xs">
                        <span className="mb-1 block font-medium text-zinc-600">Justificativa clínica (quadro clínico) *</span>
                        <textarea
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          rows={5}
                          className="w-full rounded-md border border-zinc-300 p-2 text-sm outline-none focus:border-brand-teal-dark"
                        />
                      </label>
                    </div>
                  ) : kind === "atestado" ? (
                    <label className="block text-xs">
                      <span className="mb-1 block font-medium text-zinc-600">
                        Texto do atestado
                      </span>
                      <textarea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        rows={8}
                        placeholder="Atesto, para os devidos fins, que o(a) paciente esteve em consulta nesta data e necessita de ___ dias de afastamento a partir de __/__/____."
                        className="w-full rounded-md border border-zinc-300 p-2 text-sm outline-none focus:border-brand-teal-dark"
                      />
                    </label>
                  ) : (
                    <>
                      {kind === "exame" && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-zinc-500">
                            Pacotes:
                          </span>
                          {EXAM_PACKAGES.map((p) => (
                            <button
                              key={p.label}
                              type="button"
                              onClick={() => addExamPackage(p.exams)}
                              className="rounded-full border border-zinc-300 px-2.5 py-0.5 text-[11px] font-medium text-brand-navy hover:border-brand-teal-dark hover:bg-brand-teal/10"
                            >
                              + {p.label}
                            </button>
                          ))}
                        </div>
                      )}
                      {items.map((it, i) => (
                        <div
                          key={i}
                          className={
                            kind === "exame"
                              ? "rounded-lg border border-zinc-200 px-3 py-2"
                              : "rounded-lg border border-zinc-200 p-3"
                          }
                        >
                          <div className="flex gap-2">
                            <label className="flex-1 text-xs">
                              <span
                                className={`mb-1 block font-medium text-zinc-600 ${kind === "exame" && i > 0 ? "sr-only" : ""}`}
                              >
                                {kind === "receita"
                                  ? `Medicamento ${i + 1}`
                                  : "Exame"}
                              </span>
                              {kind === "receita" ? (
                                <MedicationInput
                                  value={it.name}
                                  onChange={(name) => updateItem(i, { name })}
                                />
                              ) : (
                                <ExamInput
                                  custom={customExams}
                                  value={it.name}
                                  onChange={(name) => updateItem(i, { name })}
                                  onPick={(hit) =>
                                    updateItem(i, {
                                      name: hit.name,
                                      ...(hit.prep && !it.instructions.trim()
                                        ? { instructions: hit.prep }
                                        : {}),
                                    })
                                  }
                                />
                              )}
                            </label>
                            {kind === "receita" && (
                              <label className="w-40 text-xs">
                                <span className="mb-1 block font-medium text-zinc-600">
                                  Quantidade
                                </span>
                                <input
                                  value={it.quantity}
                                  onChange={(e) =>
                                    updateItem(i, { quantity: e.target.value })
                                  }
                                  placeholder="30 comprimidos"
                                  className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
                                />
                              </label>
                            )}
                            {kind === "exame" && (
                              <label className="w-44 shrink-0 text-xs">
                                <span
                                  className={`mb-1 block font-medium text-zinc-600 ${i > 0 ? "sr-only" : ""}`}
                                >
                                  Observação
                                </span>
                                <input
                                  value={it.instructions}
                                  onChange={(e) =>
                                    updateItem(i, {
                                      instructions: e.target.value,
                                    })
                                  }
                                  placeholder="opcional"
                                  className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
                                />
                              </label>
                            )}
                            {items.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setItems((prev) =>
                                    prev.filter((_, j) => j !== i),
                                  )
                                }
                                className={`${kind === "exame" && i > 0 ? "" : "mt-5"} h-8 shrink-0 self-end rounded-md px-2 text-[11px] text-red-600 hover:bg-red-50`}
                                title="Remover"
                              >
                                Remover
                              </button>
                            )}
                          </div>
                          {kind === "receita" && (
                            <BasicPharmacyPicker onPick={(name) => updateItem(i, { name })} />
                          )}
                          {kind === "receita" && (
                            <label className="mt-2 block text-xs">
                              <span className="mb-1 block font-medium text-zinc-600">
                                Posologia
                              </span>
                              <input
                                value={it.instructions}
                                onChange={(e) =>
                                  updateItem(i, {
                                    instructions: e.target.value,
                                  })
                                }
                                placeholder="Uso oral. Tomar 1 comprimido pela manhã."
                                className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
                              />
                            </label>
                          )}
                        </div>
                      ))}
                      {kind === "receita" && controlled.length > 0 && (
                        <div
                          className={`rounded-lg border px-3 py-2 text-xs ${
                            controlledBlocked
                              ? "border-red-200 bg-red-50 text-red-800"
                              : "border-amber-200 bg-amber-50 text-amber-900"
                          }`}
                        >
                          <p className="font-semibold">
                            {controlledBlocked
                              ? "Esta receita não pode ser emitida aqui"
                              : "Atenção: medicamento com receita especial"}
                          </p>
                          <ul className="mt-1 list-disc space-y-0.5 pl-4">
                            {controlled.map((c) => (
                              <li key={c.name}>
                                <span className="font-medium">{CATEGORY_LABEL[c.category]}.</span>{" "}
                                {viaSncr(c)
                                  ? `${c.name}: será emitido como receita controlada, com numeração SNCR do médico.`
                                  : c.message}
                              </li>
                            ))}
                          </ul>
                          {controlledBlocked && (
                            <p className="mt-1">
                              Retire o item desta receita e emita-o no receituário adequado. Os demais
                              medicamentos podem seguir normalmente.
                            </p>
                          )}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setItems((prev) => [...prev, { ...EMPTY_ITEM }])
                        }
                        className="rounded-md bg-brand-teal/15 px-3 py-1.5 text-xs font-medium text-brand-teal-dark hover:bg-brand-teal/25"
                      >
                        + Adicionar{" "}
                        {kind === "receita" ? "medicamento" : "exame"}
                      </button>
                      <label className="block text-xs">
                        <span className="mb-1 block font-medium text-zinc-600">
                          Observações (opcional)
                        </span>
                        <textarea
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          rows={2}
                          className="w-full rounded-md border border-zinc-300 p-2 text-sm outline-none focus:border-brand-teal-dark"
                        />
                      </label>
                    </>
                  )}
                  {error && (
                    <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
                      {error}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-zinc-200 px-5 py-3">
                  <span className="text-[11px] text-zinc-500">
                    Não é enviado nada à paciente — a atendente imprime pelo
                    cadastro.
                  </span>
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      onClick={closeModal}
                      className="rounded-md border border-zinc-300 px-4 py-2 text-sm text-brand-navy hover:bg-zinc-50"
                    >
                      Cancelar
                    </button>
                    {filledKinds.length > 1 ? (
                      <>
                        <button
                          type="button"
                          onClick={handleEmit}
                          disabled={
                            phase === "emitting" ||
                            (signing ? !signing.ready : false)
                          }
                          className="whitespace-nowrap rounded-md border border-brand-navy px-3 py-2 text-sm font-semibold text-brand-navy hover:bg-zinc-50 disabled:opacity-50"
                        >
                          Emitir só {KIND_LABELS[kind].toLowerCase()}
                        </button>
                        <button
                          type="button"
                          onClick={() => emitKinds(filledKinds)}
                          disabled={
                            phase === "emitting" ||
                            (signing ? !signing.ready : false)
                          }
                          title={`Gera ${filledKinds.length} PDFs separados: ${filledKinds.map((k) => KIND_LABELS[k]).join(", ")}`}
                          className="whitespace-nowrap rounded-md bg-brand-navy px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                        >
                          {phase === "emitting"
                            ? (progress ?? "Assinando...")
                            : `Assinar e emitir todos (${filledKinds.length})`}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={handleEmit}
                        disabled={
                          phase === "emitting" ||
                          (signing ? !signing.ready : false)
                        }
                        className="rounded-md bg-brand-navy px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
                      >
                        {phase === "emitting"
                          ? "Assinando..."
                          : "Assinar e emitir"}
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Campo de medicamento com sugestões do catálogo CMED/Anvisa enquanto o
 * médico digita. Continua aceitando texto livre (remédio fora da lista).
 */
function MedicationInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const lastPicked = useRef<string | null>(null);
  const listId = useId();

  useEffect(() => {
    const q = value.trim();
    if (q.length < 3 || q === lastPicked.current) {
      const t0 = setTimeout(() => setSuggestions([]), 0);
      return () => clearTimeout(t0);
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/doctor/medications?q=${encodeURIComponent(q)}`, {
        signal: ctrl.signal,
      })
        .then((r) => (r.ok ? r.json() : { results: [] }))
        .then((d) => {
          setSuggestions(d.results ?? []);
          setActive(-1);
        })
        .catch(() => {});
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [value]);

  function pick(name: string) {
    lastPicked.current = name;
    onChange(name);
    setOpen(false);
    setSuggestions([]);
  }

  return (
    <div className="relative">
      <input
        value={value}
        onChange={(e) => {
          lastPicked.current = null;
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!open || suggestions.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, suggestions.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter" && active >= 0) {
            e.preventDefault();
            pick(suggestions[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        placeholder="Digite o nome ou o princípio ativo (ex: dipirona)"
        autoComplete="off"
        role="combobox"
        aria-controls={listId}
        aria-expanded={open && suggestions.length > 0}
        aria-autocomplete="list"
        className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
      />
      {open && suggestions.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          className="absolute left-0 right-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-md border border-zinc-200 bg-white py-1 shadow-lg"
        >
          {suggestions.map((sug, idx) => (
            <li key={sug} role="option" aria-selected={idx === active}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(sug);
                }}
                className={`block w-full px-3 py-2 text-left text-sm ${
                  idx === active ? "bg-brand-teal/15" : "hover:bg-zinc-50"
                }`}
              >
                {sug}
              </button>
            </li>
          ))}
          <li className="border-t border-zinc-100 px-3 py-1.5 text-[10px] text-zinc-400">
            Lista CMED/Anvisa · se não encontrar, digite o nome livremente
          </li>
        </ul>
      )}
    </div>
  );
}

const GROUP_TONE: Record<string, string> = {
  Laboratório: "bg-sky-50 text-sky-700",
  Imagem: "bg-violet-50 text-violet-700",
  Cardiologia: "bg-rose-50 text-rose-700",
  Outros: "bg-zinc-100 text-zinc-600",
};

/** Campo de exame com sugestões na hora (siglas como HMG, EAS, TSH, RX, USG). */
function ExamInput({
  value,
  onChange,
  onPick,
  custom = [],
}: {
  custom?: string[];
  value: string;
  onChange: (v: string) => void;
  onPick: (hit: ExamHit) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [picked, setPicked] = useState<string | null>(null);
  const listId = useId();
  const suggestions: ExamHit[] =
    value.trim() && value !== picked
      ? [
          ...searchExams(value, 8),
          ...custom
            .filter((n) => {
              const strip = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
              return strip(n).includes(strip(value.trim())) && strip(n) !== strip(value.trim());
            })
            .slice(0, 5)
            .map((name) => ({ name, group: "Outros" }) as unknown as ExamHit),
        ].slice(0, 10)
      : [];

  function pick(hit: ExamHit) {
    setPicked(hit.name);
    onPick(hit);
    setOpen(false);
    setActive(-1);
  }

  return (
    <div className="relative">
      <input
        value={value}
        onChange={(e) => {
          setPicked(null);
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!open || suggestions.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, suggestions.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(suggestions[active >= 0 ? active : 0]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        placeholder="Digite o nome ou a sigla (ex: hmg, eas, tsh, rx tórax)"
        autoComplete="off"
        role="combobox"
        aria-controls={listId}
        aria-expanded={open && suggestions.length > 0}
        aria-autocomplete="list"
        className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-brand-teal-dark"
      />
      {open && suggestions.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          className="absolute left-0 right-0 top-full z-10 mt-1 max-h-72 overflow-y-auto rounded-md border border-zinc-200 bg-white py-1 shadow-lg"
        >
          {suggestions.map((sug, idx) => (
            <li key={sug.name} role="option" aria-selected={idx === active}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(sug);
                }}
                className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm ${
                  idx === active ? "bg-brand-teal/15" : "hover:bg-zinc-50"
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{sug.name}</span>
                  {(sug.matched || sug.prep) && (
                    <span className="block truncate text-[10px] text-zinc-500">
                      {sug.matched ? `“${sug.matched}”` : ""}
                      {sug.matched && sug.prep ? " · " : ""}
                      {sug.prep ?? ""}
                    </span>
                  )}
                </span>
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${GROUP_TONE[sug.group]}`}
                >
                  {sug.group}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
