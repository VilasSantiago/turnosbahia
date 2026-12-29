import Link from "next/link";
import type { ComponentProps } from "react";
import { NavigationStatus } from "./navigation-status";

// Los filtros y las agendas no deben precargar decenas de variantes privadas.
// Los accesos principales pueden anticipar la estructura de la ruta con "auto".
export function PanelLink({children, prefetch = false, ...props}: ComponentProps<typeof Link>) {
  return (
    <Link {...props} prefetch={prefetch}>
      {children}
      <NavigationStatus />
    </Link>
  );
}
