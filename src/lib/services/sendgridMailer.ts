import sgMail from "@sendgrid/mail";
import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { APP_NAME } from "@/lib/brand";

if (process.env.SENDGRID_API_KEY) {
  sgMail.setApiKey(process.env.SENDGRID_API_KEY);
}

const FROM_EMAIL = process.env.SENDGRID_FROM_EMAIL || "noreply@wheeltracker.app";

interface DigestData {
  userName: string;
  accounts: Array<{
    name: string;
    openInstances: number;
    /** Core premium not yet spent or taken as cash. */
    premiumToSpend: Prisma.Decimal;
  }>;
}

/**
 * Send a daily digest email via SendGrid.
 */
export async function sendDailyDigest(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    include: {
      accounts: {
        include: {
          strategyInstances: {
            where: { status: "OPEN" },
            select: { id: true },
          },
          premiumBucketEntries: {
            where: { underlying: { wheelClassification: { category: "CORE" } } },
            select: { amount: true },
          },
        },
      },
    },
  });

  if (!user.email) return;

  const digestData: DigestData = {
    userName: user.name || "Trader",
    accounts: user.accounts.map((account) => ({
      name: account.name,
      openInstances: account.strategyInstances.length,
      premiumToSpend: account.premiumBucketEntries.reduce((sum, e) => sum.plus(e.amount), new Prisma.Decimal(0)),
    })),
  };

  const html = buildDigestHtml(digestData);

  if (!process.env.SENDGRID_API_KEY) {
    console.log("[SendGrid] API key not configured. Digest email skipped.");
    console.log("[SendGrid] Would have sent to:", user.email);
    return;
  }

  try {
    await sgMail.send({
      to: user.email,
      from: FROM_EMAIL,
      subject: `${APP_NAME} Daily Digest - ${new Date().toLocaleDateString()}`,
      html,
    });

    // Create in-app notification
    await prisma.notification.create({
      data: {
        userId,
        title: "Daily Digest Sent",
        body: `Your daily digest has been emailed to ${user.email}`,
        sentAt: new Date(),
      },
    });
  } catch (error) {
    console.error("[SendGrid] Failed to send digest:", error);
    throw error;
  }
}

/**
 * Send an instant notification email.
 */
export async function sendInstantNotification(
  userId: string,
  subject: string,
  body: string
) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
  });

  if (!process.env.SENDGRID_API_KEY) {
    console.log("[SendGrid] Instant notification skipped (no API key):", subject);
    return;
  }

  await sgMail.send({
    to: user.email,
    from: FROM_EMAIL,
    subject: `${APP_NAME}: ${subject}`,
    html: `<div style="font-family: sans-serif; padding: 20px;"><h2>${subject}</h2><p>${body}</p></div>`,
  });
}

function buildDigestHtml(data: DigestData): string {
  const accountRows = data.accounts
    .map(
      (a) => `
      <tr>
        <td style="padding: 8px; border-bottom: 1px solid #e5e7eb;">${a.name}</td>
        <td style="padding: 8px; border-bottom: 1px solid #e5e7eb;">${a.openInstances}</td>
        <td style="padding: 8px; border-bottom: 1px solid #e5e7eb;">$${a.premiumToSpend.toFixed(2)}</td>
      </tr>`
    )
    .join("");

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
      <h1 style="color: #1e293b; font-size: 24px;">${APP_NAME} Daily Digest</h1>
      <p style="color: #64748b;">Hello ${data.userName},</p>
      <p style="color: #64748b;">Here's your trading summary for today:</p>
      <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
        <thead>
          <tr style="background: #f8fafc;">
            <th style="padding: 8px; text-align: left; border-bottom: 2px solid #e2e8f0;">Account</th>
            <th style="padding: 8px; text-align: left; border-bottom: 2px solid #e2e8f0;">Open</th>
            <th style="padding: 8px; text-align: left; border-bottom: 2px solid #e2e8f0;">Premium to spend</th>
          </tr>
        </thead>
        <tbody>
          ${accountRows}
        </tbody>
      </table>
      <p style="color: #94a3b8; font-size: 12px;">This email was sent by ${APP_NAME}. Manage your preferences in the app.</p>
    </div>
  `;
}
