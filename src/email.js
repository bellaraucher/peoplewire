// Sends email through an HTTP email API (hosts like Render's free plan block
// SMTP). Set EMAIL_FROM plus one of:
//   BREVO_API_KEY  - Brevo: works with a single verified sender address, no domain needed
//   RESEND_API_KEY - Resend: needs a verified domain to email customers
const TIMEOUT = 15000;

export const emailEnabled = () => Boolean(process.env.EMAIL_FROM && (process.env.BREVO_API_KEY || process.env.RESEND_API_KEY));

export async function sendEmail({ to, subject, text, html, replyTo }) {
  if (!emailEnabled()) return false;
  const from = process.env.EMAIL_FROM.trim();
  const fromName = process.env.EMAIL_FROM_NAME || "PeopleWire";
  const body = html || `<p>${String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>")}</p>`;
  let res;
  if (process.env.BREVO_API_KEY) {
    res = await fetch(process.env.BREVO_API_URL || "https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": process.env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sender: { email: from, name: fromName }, to: [{ email: to }], subject, htmlContent: body, textContent: text, ...(replyTo ? { replyTo: { email: replyTo } } : {}) }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } else {
    res = await fetch(process.env.RESEND_API_URL || "https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: `${fromName} <${from}>`, to: [to], subject, html: body, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
  }
  if (!res.ok) throw new Error(`Email provider returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return true;
}

// Fire-and-forget notice to the site owner; never breaks the request.
export function notifyOwner(subject, text, replyTo) {
  const to = process.env.NOTIFY_EMAIL || process.env.ADMIN_EMAIL;
  if (!to || !emailEnabled()) return;
  sendEmail({ to, subject: `[PeopleWire] ${subject}`, text, replyTo }).catch((err) => console.error("Owner email failed:", err.message));
}
