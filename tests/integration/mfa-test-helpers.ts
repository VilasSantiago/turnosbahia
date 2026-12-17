import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import type { RuntimeDb } from "@/db";
import {
  createAdminDbIdentityVerifier,
  promoteUserToPlatformAdmin,
} from "@/db/promote-admin";
import type { parseRuntimeEnv } from "@/lib/env";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";
import { waitForAuthEmailLink } from "../e2e/mailpit-helper";
import { generateTotpCode } from "../helpers/totp";

export function requireSupabaseAdminDbUrl(): string {
  const url = process.env.SUPABASE_ADMIN_DB_URL;
  if (!url) {
    throw new Error(
      "MEDIUM-01 / HIGH-01: SUPABASE_ADMIN_DB_URL es obligatoria para validar promoción administrativa y privilegios en integración.",
    );
  }
  return url;
}

export async function waitForFreshTotpCode(
  secret: string,
  previouslyUsedCode?: string,
): Promise<string> {
  for (;;) {
    const now = Date.now();
    const secInWindow = Math.floor(now / 1000) % 30;
    const code = generateTotpCode(secret, { timestampMs: now });
    // Evitar los últimos 2s del paso de 30s y códigos ya consumidos en la misma ventana
    if (
      secInWindow <= 27 &&
      (!previouslyUsedCode || code !== previouslyUsedCode)
    ) {
      return code;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

export function createEphemeralSupabaseClient(
  runtimeEnv: ReturnType<typeof parseRuntimeEnv>,
) {
  return createClient(
    runtimeEnv.NEXT_PUBLIC_SUPABASE_URL,
    runtimeEnv.SUPABASE_PUBLIC_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

export async function createSyntheticUser(
  runtimeEnv: ReturnType<typeof parseRuntimeEnv>,
  prefix: string,
  options?: { confirmEmail?: boolean },
): Promise<{ id: string; email: string; password: string }> {
  const supabase = createEphemeralSupabaseClient(runtimeEnv);
  const email = `${prefix}-${randomUUID()}@turnosbahia.test`;
  const password = `AdminClave9!${randomUUID().slice(0, 8)}`;
  const beforeMs = Date.now();

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { full_name: "Usuario Sintético" } },
  });
  if (error || !data.user) {
    throw new Error(
      `No se pudo crear usuario sintético: ${error?.message ?? "sin usuario"}`,
    );
  }

  if (options?.confirmEmail) {
    const verifyLink = await waitForAuthEmailLink({
      recipientEmail: email,
      afterTimestampMs: beforeMs,
    });
    await fetch(verifyLink, { redirect: "manual" });
  }

  return { id: data.user.id, email, password };
}

export async function createConfirmedPlatformAdmin(params: {
  runtimeEnv: ReturnType<typeof parseRuntimeEnv>;
  runtimeDb: RuntimeDb;
  migrationUrl: string;
  adminDbUrl: string;
  prefix: string;
  fullName: string;
}): Promise<{ id: string; email: string; password: string }> {
  const verifyIdentity = createAdminDbIdentityVerifier(params.adminDbUrl);
  const admin = await createSyntheticUser(params.runtimeEnv, params.prefix, {
    confirmEmail: true,
  });
  await ensureProfileForUser(params.runtimeDb, {
    userId: admin.id,
    fullName: params.fullName,
  });
  await promoteUserToPlatformAdmin({
    userId: admin.id,
    migrationDbUrl: params.migrationUrl,
    verifyIdentity,
  });
  return admin;
}
