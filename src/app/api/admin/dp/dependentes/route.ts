import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { masterOnly } from "@/lib/esocial-service";

export const dynamic = "force-dynamic";

/** GET /api/admin/dp/dependentes — dependentes e parâmetros do salário-família (somente Master). */
export async function GET() {
  if (!(await masterOnly())) return NextResponse.json({ error: "Acesso negado" }, { status: 403 });
  const sb = getSupabaseAdmin();
  const [d, c] = await Promise.all([
    sb.from("dp_dependents").select("employee_id, nome, nascimento, sf_elegivel, sf_desde, comprovante").order("nascimento"),
    sb.from("dp_settings").select("value").eq("key", "salario_familia").maybeSingle(),
  ]);
  if (d.error) return NextResponse.json({ error: d.error.message }, { status: 500 });
  const v = (c.data?.value ?? null) as { cota?: number; limite?: number } | null;
  return NextResponse.json({
    dependentes: d.data ?? [],
    config: v?.cota && v?.limite ? { cota: Number(v.cota), limite: Number(v.limite) } : null,
  });
}
