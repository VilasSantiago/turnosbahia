"use client";

import { useLinkStatus } from "next/link";

export function NavigationStatus() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span role="status" className="tb-navigation-progress">
      <span className="sr-only">Cargando…</span>
    </span>
  );
}
