export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function setupCheckLink(pack?: { slug: string; vendor: string }): string {
  const query = pack ? "?vendor=" + encodeURIComponent(pack.slug) : "";
  const vendor = pack ? escapeHtml(pack.vendor) + " " : "";
  const tracking = pack
    ? ` data-ops-stage="lead_intent" data-ops-context="samples:${escapeHtml(pack.slug)}:setup_intake"`
    : "";
  return `<a class="${pack ? "cta-btn cta-primary" : "setup-check"}" href="/setup${query}#intake"${tracking}>
    <strong>Request a free redacted-sample setup check →</strong>
    <span>Send one redacted ${vendor}invoice export. We’ll check the mapped output with KoSIT or Mustang and email you the field mapping and setup scope within one business day.</span>
  </a>`;
}
