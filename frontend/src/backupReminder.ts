/** Calendar-day reminders only. A generated ZIP is not proof of a saved backup. */
export function backupReminder(
  lastGenerated: string | null | undefined,
  timezone = "Asia/Shanghai",
  now = new Date(),
) {
  const format = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone });
  const today = format.format(now);
  const last = lastGenerated ? new Date(lastGenerated) : null;
  const lastDay =
    last && !Number.isNaN(last.getTime()) ? format.format(last) : null;
  const days = lastDay
    ? (Date.parse(today) - Date.parse(lastDay)) / 86400000
    : null;
  const future = days !== null && days < 0;
  return {
    today,
    lastDay,
    days,
    future,
    remind: days === null || days >= 7 || future,
  };
}
