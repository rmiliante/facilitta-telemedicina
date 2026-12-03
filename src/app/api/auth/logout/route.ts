import { NextResponse } from "next/server";
import { clearDoctorSession, clearStaffSession } from "@/lib/auth";
import { clearMasterBackup } from "@/lib/impersonation";

export async function POST() {
  await clearDoctorSession();
  await clearStaffSession();
  await clearMasterBackup();
  return NextResponse.json({ ok: true });
}
