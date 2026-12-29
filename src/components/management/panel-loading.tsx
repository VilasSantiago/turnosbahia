export function PanelLoading() {
  return (
    <main id="main-content" tabIndex={-1} className="tb-panel-loading" aria-label="Cargando panel">
      <p role="status">Cargando…</p>
      <div aria-hidden="true" />
      <div aria-hidden="true" />
      <div aria-hidden="true" />
    </main>
  );
}
