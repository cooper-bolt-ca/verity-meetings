/**
 * When a booking can't finish on its own.
 *
 *   onStuck            five failed attempts (calendar or NOAN): one task, parked
 *                      for the host. The sweeper keeps retrying every 6 hours, so
 *                      fixing the cause (a missing tag, calendar access) heals it.
 *   onCalendarMissed   Google failed during the booking request itself: the guest
 *                      gets our own confirmation with an .ics and the manage link
 *                      now, because that link exists only in the request.
 *   onBooked           (Bolt Group Marketing, BOOKING_CONFIRM_ALWAYS=1) every
 *                      booking that reached the calendar: a branded confirmation
 *                      to the guest on top of Google's invite, and a new-booking
 *                      alert to the host. Fails soft: a booking never fails on it.
 */
import { respondLine } from "../agents/respond-by.mjs";
import { agentName } from "../agents/required-env.mjs";

export function createAlerts({ noan, dryRun = false, env = process.env, log = console.log, send = null }) {
  const tz = env.BOOKING_TIMEZONE || "Europe/Lisbon";
  // US-style dates for Bolt Group Marketing: "Wednesday, December 23 at 11:00 AM PST".
const when = (iso) => new Intl.DateTimeFormat("en-US", {
    weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz, timeZoneName: "short",
  }).format(new Date(iso));

  async function onStuck(row, message) {
    if (dryRun) { log(`booking DRY_RUN: would park booking ${row.id}: ${message}`); return; }
    const created = await noan.noanPost("/tasks", {
      title: noan.sanitizeCopy(`NOAN Meetings: ${row.guest_name}'s booking hasn't fully synced`).slice(0, 200),
      details: noan.sanitizeCopy([
        `A booking for ${row.guest_name} (${row.guest_email}) on ${when(row.start_at)} failed five times.`,
        `Still owed: ${[!row.calendar_synced_at && "the Google Calendar event", (row.noan_queue || []).length && `NOAN writes (${row.noan_queue.map(i => i.kind).join(", ")})`].filter(Boolean).join(" and ")}.`,
        `Last error: ${String(message).slice(0, 600)}`,
        "",
        "Fix the cause and it retries by itself every 6 hours; you don't need to touch the booking.",
        respondLine("human"),
        "",
        `Source: booking-stuck:${row.id}`,
      ].join("\n")).slice(0, 2000),
      status: "backlog",
      externalId: `booking-stuck:${row.id}`,
    });
    const id = created?.task?.id || created?.id;
    if (!id) throw new Error("stuck task create returned no id");
    await noan.parkForHuman({ id, tags: [], assignees: [] }, {
      lane: "sales", agent: "booking", requesterEmail: row.host_email, unassign: true,
      reason: `booking ${row.id} failed five times: ${String(message).slice(0, 200)}`,
    });
  }

  async function onCalendarMissed({ row, type, manageUrl }) {
    const name = type?.name || "Meeting";
    const subject = `Booked: ${name} on ${when(row.start_at)}`;
    const text = [
      `Hi ${row.guest_name},`,
      "",
      `You're booked for ${name}${type?.hostName ? ` with ${type.hostName}` : ""} on ${when(row.start_at)}.`,
      "The video link will follow in a calendar invite. The attached file adds it to your calendar now.",
      "",
      `Reschedule or cancel: ${manageUrl}`,
    ].join("\n");
    if (dryRun) { log(`booking DRY_RUN: would email ${row.guest_email}: ${subject}`); return; }
    const sendEmail = send || (await import("../agents/resend.mjs")).sendEmail;
    await sendEmail({
      to: row.guest_email, subject, text,
      html: text.split("\n").map(l => (l ? `<p>${escapeHtml(l).replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>')}</p>` : "")).join(""),
      idempotencyKey: `${agentName()}:booking-send:${row.id}:${row.start_at}`,
      cc: false,
      attachments: [{ filename: "invite.ics", content: Buffer.from(ics(row, name)).toString("base64") }],
    });
  }

  /** Branded confirmation to the guest and an alert to the host, for a booking the calendar took. */
  async function onBooked({ row, type, manageUrl }) {
    if (env.BOOKING_CONFIRM_ALWAYS !== "1") return;
    const name = type?.name || "Meeting";
    const host = type?.hostName || "";
    const first = String(row.guest_name || "").trim().split(/\s+/)[0] || "there";
    const at = when(row.start_at);
    if (dryRun) { log(`booking DRY_RUN: would send the confirmation and host alert for ${row.id}`); return; }
    const sendEmail = send || (await import("../agents/resend.mjs")).sendEmail;
    const company = (env.COMPANY_NAME || "").trim();
    const answers = (row.answers || []).filter(a => a && a.value).map(a => [a.label, a.value]);
    const guestHtml = brandMail(`You're booked.`, company, [
      `<p style="margin:0 0 14px">Hi ${escapeHtml(first)},</p>`,
      `<p style="margin:0 0 14px">Your <strong>${escapeHtml(name)}</strong>${host ? ` with ${escapeHtml(host)}` : ""} is booked for <strong>${escapeHtml(at)}</strong>.</p>`,
      row.meeting_url ? `<p style="margin:0 0 14px">Join on Google Meet: <a href="${escapeHtml(row.meeting_url)}" style="color:#16130e;font-weight:700">${escapeHtml(row.meeting_url)}</a></p>` : "",
      `<p style="margin:0 0 14px">A calendar invite is on its way from Google too. The attached file adds the meeting to any calendar.</p>`,
      `<p style="margin:0">Need a different time? <a href="${escapeHtml(manageUrl)}" style="color:#16130e;font-weight:700">Reschedule or cancel</a>.</p>`,
    ].join(""), env);
    const guestText = [`Hi ${first},`, "", `Your ${name}${host ? ` with ${host}` : ""} is booked for ${at}.`,
      ...(row.meeting_url ? ["", `Join on Google Meet: ${row.meeting_url}`] : []),
      "", "A calendar invite is on its way from Google too. The attached file adds the meeting to any calendar.",
      "", `Reschedule or cancel: ${manageUrl}`].join("\n");
    const hostHtml = brandMail("New booking.", company, [
      `<p style="margin:0 0 14px"><strong>${escapeHtml(row.guest_name)}</strong> booked a <strong>${escapeHtml(name)}</strong> for <strong>${escapeHtml(at)}</strong>.</p>`,
      `<table role="presentation" cellpadding="0" cellspacing="0" style="font:15px/1.5 Arial,sans-serif">`,
      [["Email", row.guest_email], ...answers].map(([k, v]) => `<tr><td style="padding:3px 16px 3px 0;color:#6f5a30;font-weight:700">${escapeHtml(k)}</td><td style="padding:3px 0">${escapeHtml(v)}</td></tr>`).join(""),
      `</table>`,
      row.meeting_url ? `<p style="margin:14px 0 0">Meet: <a href="${escapeHtml(row.meeting_url)}" style="color:#16130e">${escapeHtml(row.meeting_url)}</a></p>` : "",
      `<p style="margin:14px 0 0">It is on your calendar and in NOAN as a task. Write to ${escapeHtml(first)} at <a href="mailto:${escapeHtml(row.guest_email)}" style="color:#16130e">${escapeHtml(row.guest_email)}</a>.</p>`,
    ].join(""), env);
    const hostText = [`${row.guest_name} booked a ${name} for ${at}.`, `Email: ${row.guest_email}`, ...answers.map(([k, v]) => `${k}: ${v}`),
      ...(row.meeting_url ? [`Meet: ${row.meeting_url}`] : []), "", "On your calendar and in NOAN as a task."].join("\n");
    const results = await Promise.allSettled([
      sendEmail({ to: row.guest_email, subject: `You're booked: ${name} on ${at}`, text: guestText, html: guestHtml, cc: false,
        idempotencyKey: `${agentName()}:booking-confirm:${row.id}:${row.start_at}`,
        attachments: [{ filename: "invite.ics", content: Buffer.from(ics(row, name)).toString("base64") }] }),
      sendEmail({ to: row.host_email, subject: `New booking: ${row.guest_name}, ${at}`, text: hostText, html: hostHtml, cc: false,
        idempotencyKey: `${agentName()}:booking-host:${row.id}:${row.start_at}` }),
    ]);
    for (const r of results) if (r.status === "rejected") log(`booking ${row.id}: confirmation email failed: ${r.reason?.message || r.reason}`);
  }

  return { onStuck, onCalendarMissed, onBooked };
}

/** Bolt Group Marketing's Gold design system in what email clients render: tables, inline styles. */
function brandMail(heading, company, body, env = process.env) {
  const foot = (env.BOOKING_MAIL_FOOTER || company || "").trim(); // BOOKING_MAIL_LOGO: an https PNG for the header (email apps don't show SVG).
  const logo = (env.BOOKING_MAIL_LOGO || "").trim();
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;background:#f3efe7;font-family:Arial,Helvetica,sans-serif;color:#16130e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3efe7"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%">
<tr><td style="background:#e3b23c;padding:28px 28px 24px">${logo ? `<img src="${escapeHtml(logo)}" width="220" height="57" alt="${escapeHtml(company || "Logo")}" style="display:block;width:220px;height:auto;border:0;font:800 14px/1.3 Arial,sans-serif;text-transform:uppercase;color:#16130e">` : company ? `<div style="font:800 12px/1.3 Arial,sans-serif;letter-spacing:1px;text-transform:uppercase">${escapeHtml(company)}</div>` : ""}
<div style="font:900 30px/1.05 Impact,'Arial Narrow',Arial,sans-serif;text-transform:uppercase;margin-top:${logo ? 18 : 10}px">${escapeHtml(heading)}</div></td></tr>
<tr><td style="background:#ffffff;padding:28px;font:16px/1.55 Arial,sans-serif">${body}</td></tr>
${foot ? `<tr><td style="padding:18px 4px;font:13px/1.5 Arial,sans-serif;color:#6f5a30">${escapeHtml(foot)}</td></tr>` : ""}
</table></td></tr></table></body></html>`;
}

const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/** A minimal single-event calendar file (RFC 5545). */
export function ics(row, name) {
  const stamp = iso => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const text = s => String(s).replace(/[\\;,]/g, m => `\\${m}`).replace(/\n/g, "\\n");
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//NOAN//Meetings//EN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:booking-${row.id}@${process.env.BOOKING_ICS_UID_DOMAIN || "verity-meetings"}`,
    `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(row.start_at)}`,
    `DTEND:${stamp(row.end_at)}`,
    `SUMMARY:${text(name)}`,
    "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
}
