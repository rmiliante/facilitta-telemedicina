import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { addGeneratedPatientDocument, signPatientDocuments } from "@/lib/patientDocuments";
import { emitir, urlDocumento, PrescricoesError, type DocumentoEmissao, type MedicamentoItem } from "@/lib/prescrevePrescricoes";
import { KIND_TITLES } from "@/lib/prescriptionPdf";
import { saveCustomExams } from "@/lib/customExams";
import { EXAMS } from "@/data/exames";
import { audit } from "@/lib/audit";
import { registrarItens } from "@/lib/prescricoesRegistro";
import { classifyMedication, tipoControleApi } from "@/lib/controlledMeds";
import { clearDoctorBearer, getDoctorBearer } from "@/lib/prescreveToken";
import { recuperarPdfsPendentes } from "@/lib/prescricoesRecuperar";

/**
 * Exame, atestado e receita simples emitidos pela API de Prescrições da Prescreve
 * (usa a franquia de documentos do contrato — não gasta crédito da Assinatura Digital
 * White Label). A Prescreve monta o documento e já assina com o certificado da médica
 * (sessão aberta no app do VIDaaS).
 *
 * Devolve null quando a médica ainda não tem conta vinculada na Prescreve: quem chama
 * segue pelo fluxo antigo.
 */

type Kind = "receita" | "exame" | "atestado";

interface Item {
  name: string;
  quantity?: string;
  instructions?: string;
}

interface PacienteLike {
  id: string;
  full_name: string;
  cpf: string | null;
  birth_date: string | null;
  phone: string | null;
}

const FILE_PREFIX: Record<Kind, string> = {
  receita: "Receita",
  exame: "Pedido de exame",
  atestado: "Atestado",
};

const digits = (s: string | null | undefined) => (s || "").replace(/[^0-9]/g, "");

function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function dataBR(iso: string | null | undefined): string | undefined {
  if (!iso) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? m[3] + "/" + m[2] + "/" + m[1] : undefined;
}

const semAcento = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const GRUPO_POR_NOME = new Map(EXAMS.map(([nome, grupo]) => [semAcento(nome), grupo]));
const PALAVRAS_IMAGEM =
  /ressonancia|tomografia|ultrassom|ultrassonografia|\busg\b|raio[- ]?x|\brx\b|radiografia|ecocardiograma|\beco\b|mamografia|densitometria|cintilografia|doppler|angio|colonoscopia|endoscopia|eletrocardiograma|\becg\b|holter|\bmapa\b|ergometric|eletroencefalograma|eletroneuromiografia|\benmg\b|\beeg\b|pet[- ]?ct|\bpet\b|arteriografia|cateterismo|espirometria|polissonografia|audiometria|fundoscopia|campimetria|capilaroscopia/;

/** Laboratório = vai todo junto na mesma página; imagem e demais procedimentos = uma página cada. */
function ehExameLaboratorial(nome: string): boolean {
  const grupo = GRUPO_POR_NOME.get(semAcento(nome));
  if (grupo) return grupo === "Laboratório";
  // Exame digitado à mão (fora do catálogo): só é "imagem" se tiver cara de imagem/procedimento.
  return !PALAVRAS_IMAGEM.test(semAcento(nome));
}

function montarDocumentos(kind: Kind, items: Item[], notes: string): DocumentoEmissao[] {
  if (kind === "exame") {
    // Exames de IMAGEM (e demais procedimentos): uma página por exame. Exames de LABORATÓRIO:
    // todos juntos na mesma página. Tudo na mesma chamada e sessão de assinatura (a API aceita
    // até 10 documentos por vez; acima disso volta a juntar tudo em um).
    const um = (lista: Item[]): DocumentoEmissao => ({
      tipo: "pedido_exame",
      exames: lista.map((it) => ({
        nome_exame: it.name,
        observacoes: (it.instructions ?? "").trim() || undefined,
      })),
      informacoes: notes.trim() || undefined,
    });
    const lab = items.filter((it) => ehExameLaboratorial(it.name));
    const outros = items.filter((it) => !ehExameLaboratorial(it.name));
    const docs = [...(lab.length ? [um(lab)] : []), ...outros.map((it) => um([it]))];
    return docs.length >= 1 && docs.length <= 10 ? docs : [um(items)];
  }
  if (kind === "atestado") {
    const paragrafos = notes
      .split(/[\r\n]+/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => "<p>" + esc(l) + "</p>")
      .join("");
    return [{ tipo: "documento", tipo_documento: "Atestado Médico", informacoes: paragrafos }];
  }
  const toMed = (it: Item): MedicamentoItem => {
    const qtd = (it.quantity ?? "").trim();
    // A API só aceita dígitos na quantidade; o texto original ("1 caixa") vai junto da posologia.
    const textoQtd = qtd && !/^[0-9]+$/.test(qtd) ? "Quantidade: " + qtd : "";
    const tipo = tipoControleApi(it.name);
    return {
      nome_medicamento: it.name,
      quantidade: digits(qtd) || "1",
      observacoes: [textoQtd, (it.instructions ?? "").trim()].filter(Boolean).join(" — ") || undefined,
      ...(tipo ? { controlado: true } : {}),
      ...(tipo === "antimicrobiana" ? { lista: "ATB" as const } : tipo === "GLP1" ? { lista: "GLP1" as const } : {}),
    };
  };
  // Um documento por tipo de controle: simples, C1, antimicrobiana e GLP-1 não se misturam.
  const grupos = new Map<string, Item[]>();
  for (const it of items) {
    const k = tipoControleApi(it.name) ?? "simples";
    grupos.set(k, [...(grupos.get(k) ?? []), it]);
  }
  return [...grupos.entries()].map(([k, lista]) => ({
    tipo: "receita" as const,
    medicamentos: lista.map(toMed),
    informacoes: notes.trim() || undefined,
    ...(k === "simples" ? {} : { tipo_controle: k as "C1" | "antimicrobiana" | "GLP1" }),
  }));
}

export async function emitirViaPrescricoes(input: {
  kind: Kind;
  items: Item[];
  notes: string;
  doctorId: string;
  patient: PacienteLike;
  appointmentId: string;
}): Promise<NextResponse | null> {
  const { kind, items, notes, patient } = input;
  if (kind === "receita") {
    const notif = items.filter((it) => classifyMedication(it.name)?.category === "notificacao");
    if (notif.length > 0) {
      return NextResponse.json(
        { error: notif.map((it) => it.name).join(", ") + ": exige Notificação de Receita (amarela/azul). Ainda não sai pelo sistema; use o talão em papel." },
        { status: 422 }
      );
    }
  }
  const supabase = getSupabaseAdmin();

  const { data: doctor } = await supabase
    .from("doctors")
    .select("id, name, cpf, prescreve_uuid, endereco_profissional")
    .eq("id", input.doctorId)
    .maybeSingle();
  if (!doctor?.prescreve_uuid || digits(doctor.cpf).length !== 11) return null;

  const address = doctor.endereco_profissional || process.env.RECEITA_ENDERECO || "";
  const telefone = digits(patient.phone);
  if (!address) {
    return NextResponse.json({ error: "Falta o endereço profissional no seu cadastro (Meu cadastro)." }, { status: 400 });
  }
  if (digits(patient.cpf).length !== 11 || telefone.length < 10) {
    return NextResponse.json(
      { error: "O paciente precisa ter CPF e telefone cadastrados para emitir o documento." },
      { status: 400 }
    );
  }

  // Sem o token do médico o PDF assinado não baixa; emitir assim gera documento sem PDF (e duplicata ao tentar de novo).
  // Então só emite com o token em mãos, e aproveita para recuperar PDFs de emissões anteriores que ficaram pendentes.
  const bearerPrevio = await getDoctorBearer(doctor.id);
  if (!bearerPrevio) {
    return NextResponse.json(
      {
        error: "Antes de emitir, entre na Prescreve uma vez com o código do e-mail (aviso amarelo no topo desta janela). Nada foi emitido.",
        needsLogin: true,
        via: "prescricoes",
      },
      { status: 409 }
    );
  }
  // Recupera PDFs pendentes em paralelo com a emissão (não faz o médico esperar por isso).
  const recuperacao = recuperarPdfsPendentes(doctor.id);

  try {
    const docsEnviados = montarDocumentos(kind, items, notes);
    const result = await emitir({
      profissional: { uuid: doctor.prescreve_uuid, cpf: digits(doctor.cpf) },
      profissional_endereco: address,
      paciente_nome: patient.full_name,
      paciente_cpf: digits(patient.cpf),
      paciente_telefone: telefone,
      paciente_data_nascimento: dataBR(patient.birth_date),
      documentos: docsEnviados,
    });

    const stamp = new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    })
      .format(new Date())
      .replace(/\//g, "-");
    const multi = result.documentos.length > 1;

    // O PDF assinado só baixa com o token do próprio médico (vale 24h; GET /me com o Refresh-Token renova).
    const bearer = await getDoctorBearer(doctor.id);
    // Baixa e salva todos os PDFs ao mesmo tempo (antes era um por vez).
    const processados = await Promise.all(result.documentos.map(async (emitido, i) => {
      const fileName =
        FILE_PREFIX[kind] + (multi ? " " + (i + 1) : "") + " - " + patient.full_name + " - " + stamp + ".pdf";
      let saved = null;
      if (emitido?.token && bearer) {
        try {
          const { url } = await urlDocumento(emitido.token, bearer);
          const pdfRes = await fetch(url);
          if (pdfRes.ok) {
            const buf = Buffer.from(await pdfRes.arrayBuffer());
            saved = await addGeneratedPatientDocument(patient.id, buf, fileName, {
              kind,
              signed: true,
              author: doctor.name,
              appointment_id: input.appointmentId,
              needs_print: true,
            });
          }
        } catch (e) {
          if (e instanceof PrescricoesError && e.status === 401) await clearDoctorBearer(doctor.id);
          console.error("Prescrições: falha ao baixar o PDF assinado", e);
        }
      }
      await supabase.from("prescreve_documentos").insert({
        doctor_id: doctor.id,
        consulta_ref: input.appointmentId,
        paciente_nome: patient.full_name,
        tipo_controle: kind,
        token: emitido?.token ?? null,
        documento_id: emitido?.documento_id ?? null,
        pdf_path: saved?.path ?? null,
        status: saved ? "emitido" : "emitido_sem_pdf",
      });
      if (saved) {
        const enviado = docsEnviados[i];
        const itensDoc =
          enviado?.tipo === "receita"
            ? enviado.medicamentos.map((m) => ({ nome: m.nome_medicamento, posologia: m.observacoes }))
            : enviado?.tipo === "pedido_exame"
              ? enviado.exames.map((e) => ({ nome: e.nome_exame }))
              : [];
        await registrarItens({ docPath: saved.path, patientId: patient.id, kind, itens: itensDoc });
      }
      return saved;
    }));
    await recuperacao;
    const salvos = processados.filter((d): d is NonNullable<typeof d> => d !== null);
    const faltouPdf = salvos.length < processados.length;

    if (faltouPdf) {
      return NextResponse.json(
        {
          error: "O documento foi emitido, mas o PDF ainda não foi salvo. Não emita de novo: entre na Prescreve com o código do e-mail (aviso amarelo no topo) que o sistema recupera o PDF sozinho.",
          needsLogin: true,
          via: "prescricoes",
        },
        { status: 409 }
      );
    }

    const comUrl = await signPatientDocuments(salvos);
    const saved = salvos[0];
    const withUrl = comUrl[0];
    if (kind === "exame") await saveCustomExams(items.map((it) => it.name), doctor.id);
    await audit("doctor", {
      action: "emitir_documento",
      entity: "documento",
      entityId: saved.path,
      patientId: patient.id,
      patientName: patient.full_name,
      details: { tipo: kind, itens: items.length, via: "prescricoes" },
    });

    return NextResponse.json({ document: withUrl, documents: comUrl, title: KIND_TITLES[kind], creditsRemaining: null });
  } catch (err) {
    if (err instanceof PrescricoesError) {
      if (err.code === "CERT_NOT_CONNECTED" || err.status === 401) {
        return NextResponse.json(
          { error: "Aprove a assinatura no app do seu certificado antes de emitir.", needsSession: true, via: "prescricoes" },
          { status: 409 }
        );
      }
      if (err.code === "SNCR_SEM_NUMERACAO" || err.status === 409) {
        return NextResponse.json(
          { error: "Sem numeração SNCR para este tipo de receita. Peça mais numeração no Gov.br (passo 5 do seu cadastro na Prescreve).", code: err.code },
          { status: 409 }
        );
      }
      if (err.status === 402) {
        return NextResponse.json({ error: "Sem franquia de documentos na Prescreve. Avise a administração." }, { status: 402 });
      }
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status >= 400 && err.status < 600 ? err.status : 502 });
    }
    console.error("Erro ao emitir pela API de Prescrições:", err);
    return NextResponse.json({ error: "Falha ao emitir o documento" }, { status: 500 });
  }
}
