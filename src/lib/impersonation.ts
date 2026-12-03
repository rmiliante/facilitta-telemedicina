import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { getStaffSession, type StaffSession } from "@/lib/auth";
import { normalizeRole } from "@/lib/permissions";

/**
 * "Trocar perfil" do Master: com um clique o Master passa a ver o sistema como outro
 * usuário (atendente, gestor, médico…), sem digitar login e senha. Para voltar, o sistema
 * guarda a sessão do Master num cookie à parte (assinado, httpOnly). Esse cookie NÃO tem os
 * campos de uma sessão comum (staffId etc.), então não funciona como login por engano.
 */
const BACKUP_COOKIE = "facilitta_master_backup";
const DURATION_SECONDS = 60 * 60 * 12;

function secretKey() {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Faltando SESSION_SECRET nas variáveis de ambiente.");
  return new TextEncoder().encode(secret);
}

export interface MasterBackup {
  master: StaffSession;
  /** Rótulo de quem o Master está vendo agora (para a faixa de aviso). */
  as: string;
}

export async function saveMasterBackup(master: StaffSession, as: string) {
  const token = await new SignJWT({
    typ: "master_backup",
    mId: master.staffId,
    mName: master.name,
    mEmail: master.email,
    mRole: master.role,
    as,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${DURATION_SECONDS}s`)
    .sign(secretKey());
  (await cookies()).set(BACKUP_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: DURATION_SECONDS,
  });
}

export async function clearMasterBackup() {
  (await cookies()).delete(BACKUP_COOKIE);
}

export async function getMasterBackup(): Promise<MasterBackup | null> {
  const token = (await cookies()).get(BACKUP_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretKey());
    const role = normalizeRole(payload.mRole);
    if (
      payload.typ === "master_backup" &&
      role === "master" &&
      typeof payload.mId === "string" &&
      typeof payload.mName === "string" &&
      typeof payload.mEmail === "string"
    ) {
      return {
        master: { staffId: payload.mId, name: payload.mName, email: payload.mEmail, role: "master" },
        as: typeof payload.as === "string" ? payload.as : "",
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * O Master "de verdade": quem está logado como Master agora, ou, se está vendo como outro
 * perfil, o Master guardado no backup. Null para qualquer outra pessoa.
 */
export async function getRealMaster(): Promise<{ master: StaffSession; viewingAs: string | null } | null> {
  const backup = await getMasterBackup();
  if (backup) return { master: backup.master, viewingAs: backup.as || "outro perfil" };
  const staff = await getStaffSession();
  if (staff?.role === "master") return { master: staff, viewingAs: null };
  return null;
}
