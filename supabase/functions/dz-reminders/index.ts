// Runs every minute (pg_cron -> pg_net). Sends Web Push for:
//  - snoozed tasks whose snooze time has passed,
//  - daily first reminders (remind_at) not yet sent today (only on the task's chosen weekdays, if any),
//  - repeats of a task reminder (and of a returned snooze) every REMIND_EVERY minutes until the child marks the task
//    done, starts it or snoozes it again, for at most REMIND_FOR minutes. Snoozing stops the repeats without penalty,
//  - help requests and finished tasks of children (to parents' devices),
//  - nudges at fixed times (NUDGE_AT): one summary per child of today's unfinished tasks and homework due tomorrow,
//  - ringing alarms (budzik): twice a minute to the child until the challenge is solved, for at most 60 minutes;
//    once to parents if it is still ringing after 15 minutes. A parent's message (komunikat) is a one-day alarm
//    with a text: it rings the same way and its text is the notification's body. Right after a message is sent the
//    database calls this function with {"ring": id} (migration 009): then only that message rings, at once.
//  - a parent's call (zawołaj dziecko, migration 012): the database calls this function with {"call": id} right after
//    the parent taps the tile, and again when the child answers ("Idę!" / "Za 5 minut"): then only that call is
//    handled. The child gets "📣 Tata cię woła", the parent who called gets the answer.
// A parent can mute a whole group (migration 015): school cards from the dziennik or home chores, for the family,
// optionally until a date. Muted tasks stay as they are; only their reminders, repeats, summaries and "done" news
// are not sent. A child's help request, alarms, messages and calls are never muted.
// Members using the Android app (migration 011) get the same notifications through dz_native_inbox instead of
// Web Push: the app waits for them (dz-czekaj) and shows them itself, which Xiaomi phones do not block like Chrome.
// Alarms are not put in the inbox, the app rings them itself. While the app keeps talking to the server
// (last_seen_at within NATIVE_FRESH_MIN), Web Push to that member is skipped, so nothing comes twice; when the
// phone puts the app to sleep, Web Push comes back as the fallback.
// 2026-12-19 (egress fix): the six reads of families, tasks, devices, members, subscriptions, alarms and links come
// in one RPC call (dz_reminders_dane_v1) instead of six HTTP requests a minute. If the RPC fails, the old reads run.
// 2026-12-25 (migration 016): the Anthropic key check. The AI helper and the test generator need ANTHROPIC_API_KEY (a
// project secret); when it expired nobody was told. Once a day the minute cron asks Anthropic for its model list
// (free, uses no tokens). 401/403 marks the key as bad in dz_config: parents get one push at once and one a day while
// it stays bad, and a red bar in their panel (dz_ai_key_status). While bad it is checked every 15 minutes, so the bar
// goes away and parents get "works again" soon after a new key is pasted. Network errors and other answers change
// nothing and are tried again in 15 minutes.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

type Task = {
  id: string; family_id: string; member_id: string; title: string; due: string | null; remind_at: string | null;
  repeat: string; source: string | null; status: string; status_day: string | null; snooze_until: string | null; due_date: string | null; days: number[] | null;
  snooze_notified_at: string | null; remind_notified_day: string | null; help_notified_at: string | null; done_notified_day: string | null;
};

type Alarm = { id: string; family_id: string; member_id: string; at: string; days: number[]; challenge: string; dismissed_day: string | null;
  message?: string | null; ring_on?: string | null; sent_by?: string | null };

function localNow(tz: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).map((p) => [p.type, p.value]));
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return { day, hm: `${parts.hour}:${parts.minute}`, dow: new Date(day + "T12:00:00Z").getUTCDay() };
}

// Times (family local) of the summary nudge: every 30 minutes from 15:00 to 20:30;
// dz_config key nudge_times overrides, e.g. "16:00,18:00,19:30"
const NUDGE_AT = Array.from({ length: 12 }, (_, i) => `${String(15 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
// Persistent task reminders: repeat every 5 minutes for up to 2 hours; dz_config keys remind_every / remind_for override.
// From the REMIND_LOUD-th repeat on (15 minutes ignored) the payload says loud: the Android app then rings briefly
// with the alarm sound, which plays also on a silent phone (ReminderRing.java); dz_config remind_loud, 0 = never.
const REMIND_EVERY = 5, REMIND_FOR = 120, REMIND_LOUD = 3;
// Android app counts as alive when it called the server within this many minutes (its sync runs every 5 minutes)
const NATIVE_FRESH_MIN = 30;
// Anthropic key check: how often while the key works / while it is bad, how often parents are reminded, retry after a doubt
const AI_CHECK_OK_MIN = 24 * 60, AI_CHECK_BAD_MIN = 15, AI_REMIND_MIN = 24 * 60, AI_RETRY_MIN = 15;
const nextDay = (day: string) => { const d = new Date(day + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

// Repeating task limited to chosen weekdays (0 = Sunday): no reminders on the other days
const offDay = (t: Task, dow: number) => t.repeat === "daily" && Array.isArray(t.days) && t.days.length > 0 && !t.days.includes(dow);

function effectiveStatus(t: Task, day: string) {
  if (t.repeat === "daily" && t.status_day !== day) return "todo";
  return t.status;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// All data of one run in one call; null when the RPC is missing or fails (then the old separate reads run)
async function loadAll(only: string | null, callId: string | null) {
  if (only && !UUID.test(only)) return null;
  const { data, error } = await supabase.rpc("dz_reminders_dane_v1", { p_only: only, p_call: !!callId });
  if (error || !data) { console.error("dz_reminders_dane_v1 failed", error?.message); return null; }
  return data as { families: any[]; tasks: any[]; devices: any[]; members: any[]; subs: any[]; alarms: any[]; links: any[] };
}

async function checkAiKey(conf: Record<string, string>, tellParents: (p: Record<string, unknown>) => Promise<void>) {
  const was = conf.ai_key_status;
  const last = conf.ai_key_checked_at ? Date.parse(conf.ai_key_checked_at) : 0;
  const every = (was === "bad" ? AI_CHECK_BAD_MIN : AI_CHECK_OK_MIN) * 60_000;
  if (Date.now() - last < every) return;
  const nowIso = new Date().toISOString();
  const set = async (rows: Record<string, string>) => {
    const { error } = await supabase.from("dz_config").upsert(Object.entries(rows).map(([key, value]) => ({ key, value })));
    if (error) console.error("ai key check: save failed", error.message);
  };
  // In doubt: try again in AI_RETRY_MIN minutes, keep the status as it is
  const retry = () => set({ ai_key_checked_at: new Date(Date.now() - every + AI_RETRY_MIN * 60_000).toISOString() });
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) { await set({ ai_key_status: "missing", ai_key_checked_at: nowIso }); return; }
  let code = 0, text = "";
  try {
    const r = await fetch("https://api.anthropic.com/v1/models?limit=1", {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(8000) });
    code = r.status; text = (await r.text()).slice(0, 500);
  } catch (e) { console.error("ai key check: network", String(e)); await retry(); return; }
  if (code === 200) {
    await set({ ai_key_status: "ok", ai_key_checked_at: nowIso, ai_key_error: "", ai_key_bad_since: "", ai_key_notified_at: "" });
    if (was === "bad") await tellParents({ title: "✅ Klucz AI znowu działa", body: "Pomocnik AI i Sprawdzian próbny działają.", task: "ai-key", kind: "help" });
  } else if (code === 401 || code === 403) {
    let msg = "";
    try { msg = JSON.parse(text)?.error?.message ?? ""; } catch { /* not JSON */ }
    const notified = conf.ai_key_notified_at ? Date.parse(conf.ai_key_notified_at) : 0;
    const tell = was !== "bad" || !notified || Date.now() - notified >= AI_REMIND_MIN * 60_000;
    await set({ ai_key_status: "bad", ai_key_checked_at: nowIso, ai_key_error: (code + " " + msg).trim(),
      ai_key_bad_since: was === "bad" && conf.ai_key_bad_since ? conf.ai_key_bad_since : nowIso, ...(tell ? { ai_key_notified_at: nowIso } : {}) });
    console.error("ai key check: key rejected", code, msg);
    if (tell) await tellParents({ title: "⚠️ Klucz AI nie działa",
      body: "Pomocnik AI i Sprawdzian próbny są wyłączone. Wklej nowy klucz ANTHROPIC_API_KEY w Supabase (Edge Functions → Secrets). Szczegóły w panelu rodzica.",
      task: "ai-key", kind: "help" });
  } else {
    console.error("ai key check: unexpected answer", code, text.slice(0, 200));
    await retry();
  }
}

Deno.serve(async (req) => {
  const { data: cfg } = await supabase.from("dz_config").select("key,value");
  const conf: Record<string, string> = Object.fromEntries((cfg ?? []).map((r) => [r.key, r.value]));
  if (!conf.cron_secret || req.headers.get("x-cron-secret") !== conf.cron_secret) return new Response("forbidden", { status: 403 });
  // First run: create the VAPID key pair server-side so the private key never leaves the database
  if (!conf.vapid_private || !conf.vapid_public) {
    const keys = webpush.generateVAPIDKeys();
    await supabase.from("dz_config").upsert([{ key: "vapid_public", value: keys.publicKey }, { key: "vapid_private", value: keys.privateKey }]);
    conf.vapid_public = keys.publicKey; conf.vapid_private = keys.privateKey;
  }
  conf.vapid_subject ??= "https://blssebastianrogalski-jpg.github.io/domowe-zadania/";
  webpush.setVapidDetails(conf.vapid_subject, conf.vapid_public, conf.vapid_private);
  // {"ring": id}: only this alarm, nothing else (tasks and nudges stay with the minute cron)
  let only: string | null = null, callId: string | null = null;
  try {
    const b = await req.json();
    if (typeof b?.ring === "string") only = b.ring;
    if (typeof b?.call === "string") callId = b.call;
  } catch { /* cron sends {} */ }

  let families: any[] | null, tasks: any[] | null, devices: any[] | null, members: any[] | null, subs: any[] | null, alarms: any[] | null, links: any[] | null;
  const all = await loadAll(only, callId);
  if (all) {
    ({ families, tasks, devices, members, subs, alarms, links } = all);
  } else {
    ({ data: families } = await supabase.from("dz_families").select("*"));
    ({ data: tasks } = only || callId ? { data: [] } : await supabase.from("dz_tasks").select("*"));
    ({ data: devices } = await supabase.from("dz_devices").select("user_id,family_id,member_id"));
    ({ data: members } = await supabase.from("dz_members").select("*"));
    ({ data: subs } = await supabase.from("dz_push_subs").select("*"));
    ({ data: alarms } = callId ? { data: [] } : only ? await supabase.from("dz_alarms").select("*").eq("enabled", true).eq("id", only)
      : await supabase.from("dz_alarms").select("*").eq("enabled", true));
    // Android app installations that show notifications themselves (migration 011). Before the migration the query
    // fails: then nobody is native and everything goes by Web Push as before.
    ({ data: links } = await supabase.from("dz_alarm_links").select("member_id,family_id,last_seen_at").eq("notify", true));
  }
  const freshFrom = Date.now() - NATIVE_FRESH_MIN * 60_000;
  const nativeOn = new Set((links ?? []).map((l) => l.member_id));
  const nativeFresh = new Set((links ?? []).filter((l) => l.last_seen_at && Date.parse(l.last_seen_at) >= freshFrom).map((l) => l.member_id));
  const tzOf = new Map((families ?? []).map((f) => [f.id, f.tz]));
  const famOf = new Map((families ?? []).map((f) => [f.id, f]));
  // Muted group on the family's local day; before migration 015 the columns are missing and nothing is muted
  const muted = (t: Task, day: string) => {
    const f: any = famOf.get(t.family_id), school = t.source === "eduvulcan";
    const on = school ? f?.mute_school : f?.mute_home, until: string | null = school ? f?.mute_school_until : f?.mute_home_until;
    return !!on && (!until || day <= until);
  };
  const memberOf = new Map((members ?? []).map((m) => [m.id, m]));

  // Web Push subscriptions of the matching members' devices, plus {native: member} for members with the Android app.
  // Web Push is left out for a member whose Android app is alive, so a reminder does not come twice.
  const subsFor = (pred: (d: { member_id: string | null }) => boolean, familyId: string) => {
    const devs = (devices ?? []).filter((d) => d.family_id === familyId && pred(d) && !nativeFresh.has(d.member_id));
    const users = new Set(devs.map((d) => d.user_id));
    const natives = [...new Set((members ?? []).filter((m) => m.family_id === familyId && nativeOn.has(m.id) && pred({ member_id: m.id })).map((m) => m.id))]
      .map((id) => ({ native: id }));
    return [...(subs ?? []).filter((s) => users.has(s.user_id)), ...natives];
  };

  let sent = 0, failed = 0;
  async function push(targets: any[], payload: Record<string, unknown>, ttl = 600) {
    for (const s of targets) {
      if (s.native) {
        // The Android app rings alarms itself; everything else goes to its inbox
        if (payload.kind === "alarm") continue;
        const { error } = await supabase.from("dz_native_inbox").insert({ member_id: s.native, payload });
        if (error) { failed++; console.error("inbox failed", error.message); } else sent++;
        continue;
      }
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: ttl, urgency: "high" });
        sent++;
      } catch (e: any) {
        failed++;
        // A gone subscription is removed; the app subscribes again by itself the next time it is opened
        console.error("push failed", e?.statusCode ?? "", String(e?.body ?? e?.message ?? e).slice(0, 200), s.endpoint.slice(0, 50));
        if (e?.statusCode === 404 || e?.statusCode === 410) await supabase.from("dz_push_subs").delete().eq("endpoint", s.endpoint);
      }
    }
  }
  // A parent's call (migration 012): new -> to the child; answered -> to the parent who called. Nothing else.
  if (callId) {
    const { data: c } = await supabase.from("dz_calls").select("*").eq("id", callId).maybeSingle();
    const from = c?.from_member ? memberOf.get(c.from_member) : null;
    const to = c ? memberOf.get(c.to_member) : null;
    // Too old: a call that waited (the function was down) is not worth ringing any more
    const fresh = c && Date.now() - Date.parse(c.created_at) < 10 * 60_000;
    if (c && to && fresh && !c.answer) {
      const label = (from as any)?.call_as || from?.name || "Rodzic";
      await push(subsFor((d) => d.member_id === c.to_member, c.family_id), {
        title: "📣 " + label + " cię woła", body: c.note || "Przyjdź, proszę.",
        task: "call-" + c.id, call: c.id, kind: "call", from: label,
      }, 300);
    } else if (c && to && (c.answer === "coming" || c.answer === "soon") && !c.answer_notified_at && c.from_member) {
      // Claim it first, so two quick runs do not both tell the parent
      const { data: claimed } = await supabase.from("dz_calls").update({ answer_notified_at: new Date().toISOString() })
        .eq("id", c.id).is("answer_notified_at", null).select("id");
      if (!claimed?.length) return new Response(JSON.stringify({ ok: true, sent, failed }), { headers: { "content-type": "application/json" } });
      const time = new Intl.DateTimeFormat("pl-PL", { timeZone: tzOf.get(c.family_id) ?? "Europe/Warsaw", hour: "2-digit", minute: "2-digit" }).format(new Date(c.created_at));
      await push(subsFor((d) => d.member_id === c.from_member, c.family_id), {
        title: c.answer === "coming" ? "🏃 " + to.name + ": Idę!" : "⏳ " + to.name + ": Za 5 minut",
        body: "Odpowiedź na wołanie z " + time + (c.note ? " („" + c.note + "”)" : "") + ".",
        task: "call-" + c.id, kind: "help",
      }, 600);
    }
    return new Response(JSON.stringify({ ok: true, sent, failed }), { headers: { "content-type": "application/json" } });
  }
  // Anthropic key check (migration 016); only in the plain minute run, never delays an alarm or a call
  if (!only) {
    const parentsOf = (familyId: string) => subsFor((d) => d.member_id !== null && memberOf.get(d.member_id!)?.role === "parent", familyId);
    const tellParents = async (payload: Record<string, unknown>) => { for (const f of families ?? []) await push(parentsOf(f.id), payload, 12 * 3600); };
    try { await checkAiKey(conf, tellParents); } catch (e) { console.error("ai key check failed", String(e)); }
  }
  const nudgeAt = conf.nudge_times ? conf.nudge_times.split(",").map((x) => x.trim()) : NUDGE_AT;
  const every = Math.max(1, Number(conf.remind_every) || REMIND_EVERY), keepFor = Math.max(0, Number(conf.remind_for) || REMIND_FOR);
  const loudFrom = conf.remind_loud !== undefined && conf.remind_loud !== "" ? Math.max(0, Number(conf.remind_loud) || 0) : REMIND_LOUD;
  const loud = (n: number) => loudFrom > 0 && n >= loudFrom;
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  // n-th repeat if `since` minutes after the first reminder is a repeat minute, else 0. Not in a nudge minute: the
  // summary already rings then, two sounds at once help nobody.
  const repeatNo = (since: number, hm: string) => since > 0 && since <= keepFor && since % every === 0 && !nudgeAt.includes(hm) ? since / every : 0;
  const dueText = (t: Task) => t.due ? `Termin przed ${t.due.slice(0, 5)}. ` : "";

  const now = Date.now();
  for (const t of (tasks ?? []) as Task[]) {
    const { day, hm, dow } = localNow(tzOf.get(t.family_id) ?? "Europe/Warsaw");
    const st = effectiveStatus(t, day);
    const forMember = () => subsFor((d) => d.member_id === t.member_id, t.family_id);
    const quiet = muted(t, day);

    if (st === "snoozed" && t.snooze_until && Date.parse(t.snooze_until) <= now &&
        (!t.snooze_notified_at || Date.parse(t.snooze_notified_at) < Date.parse(t.snooze_until))) {
      if (!quiet) await push(forMember(), { title: "Wracamy do zadania", body: t.title + (t.due ? ` · termin przed ${t.due.slice(0, 5)}` : ""), task: t.id, kind: "snooze" });
      await supabase.from("dz_tasks").update({ snooze_notified_at: new Date().toISOString() }).eq("id", t.id);
    } else if (st === "snoozed" && t.snooze_until && t.snooze_notified_at && Date.parse(t.snooze_notified_at) >= Date.parse(t.snooze_until)) {
      // The snooze came back and the child did nothing yet: keep reminding until done or snoozed again
      const n = repeatNo(Math.floor((now - Date.parse(t.snooze_until)) / 60000), hm);
      if (n && !quiet) await push(forMember(), { title: "⏰ Nadal czeka: " + t.title, body: dueText(t) + "Zrób teraz albo odłóż jeszcze raz, bez kary.", task: t.id, kind: "snooze", repeat: n, loud: loud(n) });
    }

    // Muted: no first reminder and no repeats; it is not marked as sent, so it comes once the group is on again
    if (!quiet && t.remind_at && st === "todo" && !offDay(t, dow) && t.remind_notified_day !== day && t.remind_at.slice(0, 5) <= hm &&
        (t.repeat === "daily" || !t.status_day || t.status_day <= day)) {
      await push(forMember(), { title: "Czas na: " + t.title, body: t.due ? `Termin przed ${t.due.slice(0, 5)}. Możesz odłożyć.` : "Możesz zrobić teraz albo odłożyć.", task: t.id, kind: "remind" });
      await supabase.from("dz_tasks").update({ remind_notified_day: day }).eq("id", t.id);
    } else if (!quiet && t.remind_at && st === "todo" && !offDay(t, dow) && t.remind_notified_day === day) {
      // First reminder went out today and the task is still waiting: repeat it every few minutes
      const n = repeatNo(toMin(hm) - toMin(t.remind_at), hm);
      if (n) await push(forMember(), { title: "⏰ Nadal czeka: " + t.title, body: dueText(t) + "Zrób teraz albo odłóż na później, bez kary.", task: t.id, kind: "remind", repeat: n, loud: loud(n) });
    }

    if (st === "help" && !t.help_notified_at) {
      const parents = subsFor((d) => d.member_id !== null && memberOf.get(d.member_id!)?.role === "parent", t.family_id);
      const who = memberOf.get(t.member_id)?.name ?? "Ktoś";
      await push(parents, { title: `${who} prosi o pomoc`, body: t.title, task: t.id, kind: "help" });
      await supabase.from("dz_tasks").update({ help_notified_at: new Date().toISOString() }).eq("id", t.id);
    }

    // A child finished a task: tell the parents once per completion day
    if (t.status === "done" && t.status_day && t.done_notified_day !== t.status_day && memberOf.get(t.member_id)?.role === "child") {
      const parents = subsFor((d) => d.member_id !== null && memberOf.get(d.member_id!)?.role === "parent", t.family_id);
      const who = memberOf.get(t.member_id)?.name ?? "Dziecko";
      // Muted: marked as told, so the parents do not get a pile of old news when the group is on again
      if (!quiet) await push(parents, { title: `✅ ${who}: zrobione`, body: t.title, task: t.id, kind: "help" });
      await supabase.from("dz_tasks").update({ done_notified_day: t.status_day }).eq("id", t.id);
    }
  }
  // Nudges: the cron runs every minute, so a nudge fires in the minute matching one of the times
  for (const m of members ?? []) {
    if (only || m.role !== "child") continue;
    const { day, hm, dow } = localNow(tzOf.get(m.family_id) ?? "Europe/Warsaw");
    if (!nudgeAt.includes(hm)) continue;
    const tomorrow = nextDay(day);
    const mine = ((tasks ?? []) as Task[]).filter((t) => t.member_id === m.id && !muted(t, day));
    // Today: not done and not snoozed into the future (snoozing stays without penalty); school cards count
    // only for the day before their date, a card dated today was due at school already
    const today = mine.filter((t) => {
      const st = effectiveStatus(t, day);
      if (st === "done" || (st === "snoozed" && t.snooze_until && Date.parse(t.snooze_until) > now)) return false;
      if (t.due_date || offDay(t, dow)) return false;
      return t.repeat === "daily" || !t.status_day || t.status_day <= day;
    });
    const forTomorrow = mine.filter((t) => t.due_date === tomorrow && effectiveStatus(t, day) !== "done");
    if (!today.length && !forTomorrow.length) continue;
    const list = (ts: Task[]) => ts.slice(0, 4).map((t) => t.title).join(", ") + (ts.length > 4 ? ` i ${ts.length - 4} więcej` : "");
    const n = today.length;
    const title = n ? `📋 ${m.name}, na dziś zostało: ${n} ${n === 1 ? "zadanie" : n < 5 ? "zadania" : "zadań"}` : `📚 ${m.name}, na jutro do szkoły`;
    const body = [n ? list(today) : "", forTomorrow.length ? "Na jutro: " + list(forTomorrow) : ""].filter(Boolean).join("\n");
    await push(subsFor((d) => d.member_id === m.id, m.family_id), { title, body, task: "nudge-" + m.id, kind: "nudge", count: n }, 3600);
  }

  // Alarms: minutes since the set time, today's local weekday, not yet dismissed today
  const rings = new Map<string, { targets: any[]; payload: Record<string, unknown>; day: string }>();
  for (const a of (alarms ?? []) as Alarm[]) {
    const { day, hm, dow } = localNow(tzOf.get(a.family_id) ?? "Europe/Warsaw");
    const since = toMin(hm) - toMin(a.at);
    if (!a.days.includes(dow) || (a.ring_on && a.ring_on !== day) || since < 0 || since >= 60 || a.dismissed_day === day) continue;
    const who = memberOf.get(a.member_id)?.name ?? "";
    const solve = (a.challenge === "code" ? "przepisz kod" : "rozwiąż zadania") + ", żeby wyłączyć alarm.";
    const from = a.sent_by ? memberOf.get(a.sent_by)?.name : "";
    const ring = { targets: subsFor((d) => d.member_id === a.member_id, a.family_id), payload: a.message
      ? { title: from ? "📢 " + from + " pisze:" : "📢 Wiadomość od rodzica", body: a.message + "\n\nOtwórz aplikację i " + solve, task: "alarm-" + a.id, kind: "alarm" }
      : { title: "⏰ Pobudka" + (who ? ", " + who : "") + "!", body: "Budzik dzwoni od " + a.at.slice(0, 5) + ". Otwórz aplikację i rozwiąż " + (a.challenge === "code" ? "kod" : "zadania") + ", żeby go wyłączyć.", task: "alarm-" + a.id, kind: "alarm" } };
    await push(ring.targets, ring.payload, 30);
    rings.set(a.id, { ...ring, day });
    if (since >= 15) {
      const { data: ring } = await supabase.from("dz_alarm_rings").select("parent_notified_at").eq("alarm_id", a.id).eq("day", day).maybeSingle();
      if (!ring?.parent_notified_at) {
        const parents = subsFor((d) => d.member_id !== null && memberOf.get(d.member_id!)?.role === "parent", a.family_id);
        await push(parents, a.message
          ? { title: `${who || "Dziecko"} jeszcze nie wyłączył(a) komunikatu`, body: "„" + a.message + "” dzwoni od " + a.at.slice(0, 5) + ".", task: "alarm-" + a.id, kind: "help" }
          : { title: `${who || "Dziecko"} jeszcze nie wyłączył(a) budzika`, body: "Dzwoni od " + a.at.slice(0, 5) + ".", task: "alarm-" + a.id, kind: "help" });
        await supabase.from("dz_alarm_rings").upsert({ alarm_id: a.id, day, parent_notified_at: new Date().toISOString() });
      }
    }
  }
  // Cron runs once a minute: ring once more half a minute later, unless the child turned the alarm off meanwhile
  if (rings.size && !only) {
    const again = (async () => {
      await new Promise((r) => setTimeout(r, 30_000));
      const { data: still } = await supabase.from("dz_alarms").select("id,dismissed_day,enabled").in("id", [...rings.keys()]);
      for (const a of still ?? []) {
        const r = rings.get(a.id)!;
        if (a.enabled && a.dismissed_day !== r.day) await push(r.targets, r.payload, 30);
      }
    })();
    // @ts-ignore EdgeRuntime is the Supabase edge runtime global
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(again); else await again;
  }
  return new Response(JSON.stringify({ ok: true, sent, failed }), { headers: { "content-type": "application/json" } });
});
