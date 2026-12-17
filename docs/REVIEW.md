# Auditoría de Fase 2.2 · 17 de diciembre de 2026

Base `05bdbcd`. Protocolo V2 y LOW-05 verificados. **Dictamen técnico favorable para el cierre local de la Fase 2.2.** Pendiente de aprobación humana.

## MEDIUM-06 · Salida de error de Supabase · Resuelto

**Verificación del 17 de diciembre de 2026.** Ambos workflows emiten únicamente mensajes predefinidos. Pasaron 9 simulaciones por workflow, 18 en total, con un sustituto local de Supabase. En todos los casos se preservó el código de salida, se eliminó el temporal y no apareció el marcador en ninguna salida. También pasaron los controles locales de YAML, Bash y referencias. La ejecución remota en GitHub Actions sigue pendiente.

**Evidencia original.** En `.github/workflows/ci.yml` y `.github/workflows/provider-limitations.yml`, el paso de arranque imprimía las últimas 40 líneas filtradas si fallaba. Los filtros originales ocultaron las claves estándar de Supabase, los JWT y las contraseñas PostgreSQL. En estos tres casos sintéticos conservaron el marcador `FAKESAMPLE`.

- `Authorization: Bearer FAKESAMPLE`
- `https://user:FAKESAMPLE@localhost/`
- `│ Secret Key │ FAKESAMPLE │`

**Impacto.** Si el proceso emite uno de esos formatos al fallar, el registro del runner puede conservar una credencial. No se observó una fuga real ni se ejecutó CI remoto.

**Corrección propuesta.** En ambos workflows, conservar el código de salida original y emitir solo diagnósticos predefinidos, por ejemplo puerto ocupado, Docker no disponible o fallo de salud. Ante un mensaje desconocido, informar un fallo genérico. Evitar reproducir líneas libres del proceso. Mantener la limpieza del temporal.

**Aceptación.** Simular éxito y fallo con los formatos indicados y los ya cubiertos. Comprobar que el marcador no aparece en stdout ni stderr, se conserva el código de salida, se borra el temporal y ambos archivos pasan YAML y Bash. No se requiere modificar la aplicación ni repetir las 160 pruebas.
