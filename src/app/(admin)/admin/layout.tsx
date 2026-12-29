import type { ReactNode } from "react";
import { requireAdminPageActor } from "@/modules/identity/session";

export const dynamic = "force-dynamic";

/**
 * Guard de layout server-side para todas las rutas bajo `/admin` (MEDIUM-01, MEDIUM-03).
 * Exige `platform_admin` verificado en `public.profiles` + `AAL2` + factor TOTP activo.
 */
export default async function AdminLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  await requireAdminPageActor("/admin");
  return <>{children}</>;
}
