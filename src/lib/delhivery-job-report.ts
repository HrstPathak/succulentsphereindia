import "server-only";

import { buildDelhiveryJobReportEmail, type DelhiveryJobReportInput } from "@/lib/email-templates/delhiveryJobReport";
import { configuredEmailProvider, sendEmail } from "@/lib/email-sender";

const ADMIN_REPORT_RECIPIENT = "succulentsphere@gmail.com";

export async function sendDelhiveryJobReportEmail(input: DelhiveryJobReportInput) {
  try {
    if (!configuredEmailProvider()) {
      return { sent: false, skipped: true, reason: "email_provider_not_configured" };
    }
    const email = buildDelhiveryJobReportEmail(input);
    const delivery = await sendEmail({
      to: ADMIN_REPORT_RECIPIENT,
      subject: email.subject,
      html: email.html,
      text: email.text,
      idempotencyKey: `delhivery-daily-report-${input.localDate}-${input.startedAt || input.completedAt || input.state}`,
    });
    return { sent: true, skipped: false, provider: delivery.provider, providerId: delivery.id || "" };
  } catch (error) {
    return {
      sent: false,
      skipped: false,
      reason: String((error as Error).message || error).slice(0, 500),
    };
  }
}
