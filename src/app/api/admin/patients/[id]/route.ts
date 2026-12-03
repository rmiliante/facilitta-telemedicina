import { currentStaffRole } from "@/lib/auth";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { formatCpf } from "@/lib/format";
import { findPatientsByCpf } from "@/lib/patientLookup";
import { audit, patientName } from "@/lib/audit";

const EDITABLE_FIELDS: Record<string, string> = {
  fullName: "full_name",
  cpf: "cpf",
  birthDate: "birth_date",
  phone: "phone",
  email: "email",
  city: "city",
  state: "state",
  address: "address",
  cep: "cep",
  addressNumber: "address_number",
  addressComplement: "address_complement",
  neighborhood: "neighborhood",
  notes: "notes",
};

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = getSupabaseAdmin();

  const { data: patient, error } = await supabase
    .from("patients")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (error || !patient) {
    return NextResponse.json({ error: "Paciente não encontrado" }, { status: 404 });
  }

  const { data: appointments } = await supabase
    .from("appointments")
    .select("id, scheduled_at, status, doctors(name), specialties(name)")
    .eq("patient_id", id)
    .order("scheduled_at", { ascending: false });

  await audit("staff", { action: "ver_paciente", entity: "paciente", entityId: id, patientId: id, patientName: patient.full_name });
  return NextResponse.json({ patient, appointments: appointments ?? [] });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));

  // Só o Master altera nome e CPF já cadastrados. Os demais níveis (ex.: atendente) editam os
  // outros dados e podem PREENCHER o CPF quando o paciente ainda não tem um.
  if ((await currentStaffRole()) !== "master") {
    delete body.fullName;
    if ("cpf" in body) {
      const { data: atual } = await getSupabaseAdmin().from("patients").select("cpf").eq("id", id).maybeSingle();
      if ((atual?.cpf ?? "").trim() !== "") delete body.cpf;
    }
  }

  const update: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(EDITABLE_FIELDS)) {
    if (key in body) update[column] = key === "cpf" ? formatCpf(body[key]) : body[key] || null;
  }

  if (Object.keys(update).length === 0) {
    return NextResponse.json({ error: "Nada para atualizar" }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (typeof update.cpf === "string") {
    const others = (await findPatientsByCpf(update.cpf)).filter((p) => p.id !== id);
    if (others.length > 0) {
      return NextResponse.json(
        { error: `Esse CPF já pertence ao cadastro de ${others[0].full_name}.`, existing: others[0] },
        { status: 409 }
      );
    }
  }
  const { error } = await supabase.from("patients").update(update).eq("id", id);

  if (error) {
    return NextResponse.json({ error: "Falha ao atualizar paciente" }, { status: 500 });
  }
  await audit("staff", {
    action: "editar_paciente",
    entity: "paciente",
    entityId: id,
    patientId: id,
    patientName: await patientName(id),
    details: { campos: Object.keys(update) },
  });
  return NextResponse.json({ ok: true });
}

/** DELETE /api/admin/patients/:id — também apaga as consultas desse paciente (cascade). */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = getSupabaseAdmin();
  const name = await patientName(id);
  const { error } = await supabase.from("patients").delete().eq("id", id);

  if (error) {
    return NextResponse.json({ error: "Falha ao excluir paciente" }, { status: 500 });
  }
  await audit("staff", { action: "excluir_paciente", entity: "paciente", entityId: id, patientId: id, patientName: name });
  return NextResponse.json({ ok: true });
}
