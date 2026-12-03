import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { clearDoctorSession, createDoctorSession, createStaffSession } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { clearMasterBackup, getRealMaster, saveMasterBackup } from "@/lib/impersonation";
import { normalizeRole, ROLE_LABEL } from "@/lib/permissions";

/**
 * Trocar perfil (só Master). Funciona também quando o Master já está vendo como outro perfil
 * (a sessão dele está guardada), então dá para ir de um perfil a outro sem voltar.
 *
 * GET  → { canSwitch, viewingAs, staff: [...], doctors: [...] } (a lista só vem para o Master)
 * POST { type: "staff" | "doctor", id } → passa a ver como essa pessoa
 * POST { action: "voltar" }             → volta ao Master
 */
export async function GET() {
  const real = await getRealMaster();
  if (!real) return NextResponse.json({ canSwitch: false });

  const supabase = getSupabaseAdmin();
  const [{ data: staff }, { data: doctors }] = await Promise.all([
    supabase.from("staff").select("id, name, role, active").eq("active", true).order("name"),
    supabase.from("doctors").select("id, name, active, specialties(name)").eq("active", true).order("name"),
  ]);
  return NextResponse.json({
    canSwitch: true,
    viewingAs: real.viewingAs,
    staff: (staff ?? [])
      .filter((s) => s.id !== real.master.staffId)
      .map((s) => ({ id: s.id, name: s.name, roleLabel: ROLE_LABEL[normalizeRole(s.role) ?? "prefeitura"] })),
    doctors: (doctors ?? []).map((d) => ({
      id: d.id,
      name: d.name,
      specialty: ((d as unknown as { specialties?: { name?: string } | null }).specialties?.name) ?? "",
    })),
  });
}

export async function POST(req: NextRequest) {
  const real = await getRealMaster();
  if (!real) return NextResponse.json({ error: "Só o Master pode trocar de perfil." }, { status: 403 });
  const { master } = real;
  const actor = { type: "master" as const, id: master.staffId, name: master.name };
  const body = await req.json().catch(() => ({}));

  if (body?.action === "voltar") {
    await createStaffSession(master);
    await clearDoctorSession();
    await clearMasterBackup();
    await audit("staff", { action: "voltar_master", entity: "equipe", entityId: master.staffId, actor });
    return NextResponse.json({ ok: true, redirect: "/admin" });
  }

  const id = typeof body?.id === "string" ? body.id : "";
  const supabase = getSupabaseAdmin();

  if (body?.type === "doctor") {
    const { data: d } = await supabase.from("doctors").select("id, name, email, active").eq("id", id).maybeSingle();
    if (!d || !d.active) return NextResponse.json({ error: "Médico não encontrado ou inativo." }, { status: 404 });
    await saveMasterBackup(master, d.name);
    // Volta a sessão da equipe para o Master (caso estivesse vendo como atendente) e abre a do médico.
    await createStaffSession(master);
    await createDoctorSession({ doctorId: d.id, name: d.name, email: d.email });
    await audit("staff", { action: "trocar_perfil", entity: "medico", entityId: d.id, actor, details: { para: d.name, tipo: "medico" } });
    return NextResponse.json({ ok: true, redirect: "/medico" });
  }

  if (body?.type === "staff") {
    const { data: s } = await supabase.from("staff").select("id, name, email, role, active").eq("id", id).maybeSingle();
    const role = normalizeRole(s?.role);
    if (!s || !s.active || !role) return NextResponse.json({ error: "Usuário não encontrado ou inativo." }, { status: 404 });
    await saveMasterBackup(master, `${s.name} (${ROLE_LABEL[role]})`);
    await clearDoctorSession();
    await createStaffSession({ staffId: s.id, name: s.name, email: s.email, role });
    await audit("staff", { action: "trocar_perfil", entity: "equipe", entityId: s.id, actor, details: { para: s.name, nivel: role, tipo: "equipe" } });
    const redirect = role === "atendente" ? "/atendente" : role === "agendamento" ? "/agendamento" : "/admin";
    return NextResponse.json({ ok: true, redirect });
  }

  return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
}
