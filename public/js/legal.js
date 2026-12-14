// Fills in the business details set in the host's environment (COMPANY_LEGAL_NAME,
// LEGAL_STATE, CONTACT_EMAIL). Without them the pages keep their generic wording.
PW.api.status().then((s) => {
  const l = s.legal || {};
  document.querySelectorAll("[data-legal]").forEach((el) => {
    const k = el.dataset.legal;
    if (k === "company" && l.company) el.textContent = l.company;
    if (k === "state" && l.state) el.textContent = `the State of ${l.state}`;
    if (k === "contact" && l.contact) el.innerHTML = `Email <a href="mailto:${PW.esc(l.contact)}">${PW.esc(l.contact)}</a>.`;
  });
}).catch(() => {});
