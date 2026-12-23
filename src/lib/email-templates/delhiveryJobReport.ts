import {
  BRAND,
  DEFAULT_SUPPORT_PHONE,
  documentShell,
  escapeHtml,
  footer,
  FONT_SANS,
  FONT_SERIF,
  masthead,
} from "./emailChrome";

export type DelhiveryJobReportState = "completed" | "partial" | "failed";

export type DelhiveryJobReportSummary = {
  scanned?: number;
  changed?: number;
  delivered?: number;
  returned?: number;
  skippedNoAwb?: number;
  missingAtCarrier?: number;
  missingAwbs?: string[];
  lookupErrors?: number;
  lookupErrorDetails?: string[];
  emailSent?: number;
  emailSkipped?: number;
  emailFailed?: number;
  etaEmailsSent?: number;
  processingEmailsSent?: number;
};

export type DelhiveryJobReportInput = {
  state: DelhiveryJobReportState;
  localDate: string;
  startedAt?: string;
  completedAt?: string;
  summary?: DelhiveryJobReportSummary;
  error?: string;
};

const STATE_COPY: Record<DelhiveryJobReportState, { title: string; subject: string; color: string; intro: string }> = {
  completed: {
    title: "Delivery sync completed",
    subject: "Delhivery sync completed",
    color: "#176B45",
    intro: "The daily shipment check finished successfully. Here is the full run summary.",
  },
  partial: {
    title: "Delivery sync needs attention",
    subject: "Delhivery sync needs attention",
    color: "#A15C12",
    intro: "The job finished, but some carrier lookups or email deliveries need another look.",
  },
  failed: {
    title: "Delivery sync failed",
    subject: "Delhivery sync failed",
    color: "#A3402F",
    intro: "The tracking job could not complete. Review the error and run details below.",
  },
};

function metric(label: string, value: unknown, index: number) {
  const background = index % 2 ? BRAND.cream : "#F7F8F3";
  return `<td width="50%" valign="top" style="padding:5px">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${background}" style="background:${background};border-radius:12px">
      <tr><td style="padding:14px 16px">
        <div style="font-family:${FONT_SANS};font-size:11px;line-height:1.4;color:${BRAND.muted}">${escapeHtml(label)}</div>
        <div style="padding-top:5px;font-family:${FONT_SERIF};font-size:25px;line-height:1.1;color:${BRAND.ink}">${escapeHtml(Number(value || 0))}</div>
      </td></tr>
    </table>
  </td>`;
}

function formatTime(value?: string) {
  const parsed = Date.parse(String(value || ""));
  if (!Number.isFinite(parsed)) return "Not recorded";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(parsed) + " IST";
}

export function buildDelhiveryJobReportEmail(input: DelhiveryJobReportInput) {
  const copy = STATE_COPY[input.state];
  const summary = input.summary || {};
  const subject = `${copy.subject} — ${input.localDate}`;
  const metrics = [
    ["Orders checked", summary.scanned],
    ["Order statuses updated", summary.changed],
    ["Customer emails sent", summary.emailSent],
    ["Preparation emails sent", summary.processingEmailsSent],
    ["Delivery-tomorrow emails", summary.etaEmailsSent],
    ["Emails skipped", summary.emailSkipped],
    ["Email failures", summary.emailFailed],
    ["Delivered orders", summary.delivered],
    ["Return-to-origin", summary.returned],
    ["AWBs not found", summary.missingAtCarrier],
    ["Carrier lookup errors", summary.lookupErrors],
    ["Orders without an AWB", summary.skippedNoAwb],
  ] as const;
  const metricRows = Array.from({ length: Math.ceil(metrics.length / 2) }, (_, row) => {
    const left = metrics[row * 2];
    const right = metrics[row * 2 + 1];
    return `<tr>${metric(left[0], left[1], row * 2)}${metric(right[0], right[1], row * 2 + 1)}</tr>`;
  }).join("");
  const detailLines = [
    `Run date: ${input.localDate}`,
    `Started: ${formatTime(input.startedAt)}`,
    `Finished: ${formatTime(input.completedAt)}`,
  ];
  const missingAwbs = [...new Set(summary.missingAwbs || [])];
  const lookupErrors = [...new Set(summary.lookupErrorDetails || [])];
  const issueSections = [
    missingAwbs.length
      ? `<p style="margin:0 0 8px;font-weight:bold;color:${BRAND.ink}">AWBs not returned by Delhivery</p><p style="margin:0;line-height:1.7;color:${BRAND.body}">${missingAwbs.map(escapeHtml).join("<br>")}</p>`
      : "",
    lookupErrors.length
      ? `<p style="margin:16px 0 8px;font-weight:bold;color:${BRAND.ink}">Carrier lookup errors</p><p style="margin:0;line-height:1.7;color:${BRAND.body}">${lookupErrors.map(escapeHtml).join("<br>")}</p>`
      : "",
    input.error
      ? `<p style="margin:0 0 8px;font-weight:bold;color:${BRAND.ink}">Run error</p><p style="margin:0;line-height:1.7;color:${BRAND.body}">${escapeHtml(input.error)}</p>`
      : "",
  ].filter(Boolean).join("");
  const issueBlock = issueSections
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:18px;background:#FFF8EC;border:1px solid #F0E0C4;border-radius:12px"><tr><td style="padding:16px 18px;font-family:${FONT_SANS};font-size:13px">${issueSections}</td></tr></table>`
    : `<p style="margin:16px 0 0;font-family:${FONT_SANS};font-size:13px;color:${BRAND.muted}">No carrier lookup or delivery errors were recorded.</p>`;

  const html = documentShell({
    title: subject,
    mediaCss: "        .ss-report-pad { padding-left:18px !important; padding-right:18px !important; }",
    preheaderHtml: `${escapeHtml(copy.title)} for ${escapeHtml(input.localDate)}. ${escapeHtml(copy.intro)}`,
    bodyHtml: `${masthead()}
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:620px;margin:0 auto;background:${BRAND.card}">
        <tr><td class="ss-report-pad" style="padding:8px 30px 26px">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${copy.color}" style="padding:8px 13px;border-radius:999px;background:${copy.color};font-family:${FONT_SANS};font-size:10px;font-weight:bold;letter-spacing:1.3px;color:#FFFFFF">${escapeHtml(input.state.toUpperCase())}</td></tr></table>
          <h1 style="margin:18px 0 0;font-family:${FONT_SERIF};font-size:30px;line-height:1.2;font-weight:normal;color:${BRAND.ink}">${escapeHtml(copy.title)}</h1>
          <p style="margin:10px 0 0;font-family:${FONT_SANS};font-size:14px;line-height:1.65;color:${BRAND.body}">${escapeHtml(copy.intro)}</p>
          <p style="margin:14px 0 0;font-family:${FONT_SANS};font-size:12px;line-height:1.7;color:${BRAND.muted}">${detailLines.map(escapeHtml).join("<br>")}</p>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:17px -5px 0"><tbody>${metricRows}</tbody></table>
          ${issueBlock}
        </td></tr>
        ${footer({ orderNumber: "daily tracking sync", phone: DEFAULT_SUPPORT_PHONE, siteHost: "succulentsphere.com", reason: "This is the daily Delhivery tracking job report for Succulent Sphere." })}
      </table>`,
  });

  const text = [
    `Succulent Sphere — ${copy.title}`,
    copy.intro,
    ...detailLines,
    "",
    ...metrics.map(([label, value]) => `${label}: ${Number(value || 0)}`),
    missingAwbs.length ? `\nAWBs not returned by Delhivery:\n${missingAwbs.join("\n")}` : "",
    lookupErrors.length ? `\nCarrier lookup errors:\n${lookupErrors.join("\n")}` : "",
    input.error ? `\nRun error:\n${input.error}` : "",
  ].filter(Boolean).join("\n");
  return { subject, html, text };
}
