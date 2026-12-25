import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";

const CFG = window.DZ_CONFIG;
const sb = createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
const $ = (id) => document.getElementById(id);
const S = { uid: null, device: null, family: null, members: [], tasks: [], tally: {}, alarms: [], calls: [], me: null, isParent: false, school: null };

// ---------- small helpers ----------
const pad = (n) => String(n).padStart(2, "0");
const dayOf = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const today = () => dayOf(new Date());
const hm = (ms) => { const d = new Date(ms); return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
const t5 = (t) => (t ? String(t).slice(0, 5) : null);
const dueMs = (t) => { if (!t.due) return null; const [h, m] = t5(t.due).split(":").map(Number); const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); };
function st(t) { if (t.repeat === "daily" && t.status_day !== today()) return "todo"; return t.status || "todo"; }
const LABEL = { todo: "Do zrobienia", snoozed: "Do zrobienia", doing: "W trakcie", help: "Potrzebuje pomocy", done: "Zrobione" };
const CLS = { todo: "s-todo", snoozed: "s-todo", doing: "s-doing", help: "s-help", done: "s-done" };
const addDays = (day, n) => { const d = new Date(day + "T12:00:00"); d.setDate(d.getDate() + n); return dayOf(d); };
// Cards from the school dziennik carry a date: the parent sees them until that day, the child from 3 days before
function visible(t, forChild = false) {
  if (t.due_date && t.due_date < today()) return false;
  if (forChild && t.due_date && today() < addDays(t.due_date, -3)) return false;
  if (forChild && offToday(t)) return false;
  return t.repeat === "daily" || st(t) !== "done" || t.status_day === today();
}
// A repeating task with chosen weekdays (days) shows up only on those days; null days = every day
const offToday = (t, d = new Date()) => t.repeat === "daily" && Array.isArray(t.days) && t.days.length > 0 && !t.days.includes(d.getDay());
const freqLabel = (t) => t.source === "eduvulcan" ? "z dziennika" : t.repeat !== "daily" ? "jednorazowo" : t.days?.length ? daysLabel(t.days) : "codziennie";
const WD = ["niedziela", "poniedziałek", "wtorek", "środa", "czwartek", "piątek", "sobota"];
function dayLabel(day) {
  if (day === today()) return "dziś";
  if (day === addDays(today(), 1)) return "jutro";
  const d = new Date(day + "T12:00:00");
  return WD[d.getDay()] + " " + pad(d.getDate()) + "." + pad(d.getMonth() + 1);
}
const sortKey = (t) => (t.due_date || today()) + (t5(t.due) || "99");
const memberName = (id) => (S.members.find((m) => m.id === id) || {}).name || "Ktoś";
// "Wszystkie dzieci" w liście „Dla kogo”: jedno wpisanie tworzy osobną kartę dla każdego dziecka.
const ALL_KIDS = "__all_kids";
const childIds = () => S.members.filter((m) => m.role === "child").map((m) => m.id);
function namesList(ids) {
  const n = ids.map(memberName);
  return n.length > 1 ? n.slice(0, -1).join(", ") + " i " + n[n.length - 1] : n.join("");
}
const kidsLabel = (ids) => ids.length <= 3 ? namesList(ids) + " razem" : "Wszystkie dzieci (" + ids.length + ")";

function toast(msg, ms = 4500) { const el = $("toast"); el.textContent = msg; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), ms); }
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids) e.append(c);
  return e;
}
function status(msg) { $("status").hidden = !msg; $("status").textContent = msg || ""; }
const errMsg = (e) => (e && e.message) || "Coś poszło nie tak.";

// ---------- data ----------
async function loadAll() {
  const { data: dev } = await sb.from("dz_devices").select("*").eq("user_id", S.uid).maybeSingle();
  S.device = dev;
  if (!dev) { S.family = null; return; }
  const fid = dev.family_id;
  const since = new Date(); since.setDate(since.getDate() - 7);
  const callsFrom = new Date(Date.now() - 24 * 3600e3).toISOString();
  const [fam, mem, tasks, tally, alarms, calls] = await Promise.all([
    sb.from("dz_families").select("*").eq("id", fid).single(),
    sb.from("dz_members").select("*").eq("family_id", fid).order("created_at"),
    sb.from("dz_tasks").select("*").eq("family_id", fid),
    sb.from("dz_tally").select("*").eq("family_id", fid).gte("day", dayOf(since)),
    sb.from("dz_alarms").select("*").eq("family_id", fid).order("at"),
    sb.from("dz_calls").select("*").eq("family_id", fid).gte("created_at", callsFrom).order("created_at", { ascending: false }),
  ]);
  // Before migration 012 the table is missing: no calls, everything else works
  S.calls = calls.data || [];
  // Before the 004 migration runs the table is missing: the app keeps working without alarms
  S.alarms = alarms.data || [];
  S.family = fam.data; S.members = mem.data || []; S.tasks = tasks.data || [];
  S.tally = Object.fromEntries((tally.data || []).map((r) => [r.day, r.count]));
  S.me = S.members.find((m) => m.id === dev.member_id) || null;
  S.isParent = S.me?.role === "parent";
  // Phone state of each member's Android app (migration 014); before it, or for a child, nothing
  S.phones = [];
  if (S.isParent) { const { data } = await sb.rpc("dz_phone_status"); S.phones = Array.isArray(data) ? data : []; }
  // State of the Anthropic key, checked by the server once a day (migration 016); before it, or for a child, nothing
  S.aiKey = null;
  if (S.isParent) { const { data } = await sb.rpc("dz_ai_key_status"); S.aiKey = data || null; }
}

let channel = null;
function subscribe() {
  if (channel || !S.device) return;
  const fid = S.device.family_id;
  const reload = debounce(async () => { await loadAll(); render(); }, 300);
  channel = sb.channel("family-" + fid);
  for (const table of ["dz_tasks", "dz_tally", "dz_members", "dz_alarms", "dz_calls"]) channel.on("postgres_changes", { event: "*", schema: "public", table, filter: "family_id=eq." + fid }, reload);
  channel.subscribe();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) reload(); });
  setInterval(() => { if (!document.hidden) reload(); }, 60000);
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

async function act(task, action, snooze = null, steps = null) {
  const { error } = await sb.rpc("dz_task_action", { p_task: task.id, p_action: action, p_snooze: snooze ? new Date(snooze).toISOString() : null, p_steps: steps });
  if (error) { toast(errMsg(error)); return false; }
  Object.assign(task, action === "steps" ? { steps_done: steps, steps_day: today() } : { status: action, status_day: today(), snooze_until: snooze ? new Date(snooze).toISOString() : null });
  render();
  return true;
}

// ---------- routing ----------
function view() {
  if (!S.device) return "start";
  if (!S.me) return "pick";
  const h = location.hash.slice(1);
  if (h === "rodzic" && S.isParent) return "rodzic";
  if (h === "ustawienia") return "ustawienia";
  return "moje";
}
addEventListener("hashchange", () => render());

function render() {
  const v = view();
  applySkin();
  for (const name of ["start", "pick", "moje", "rodzic", "ustawienia"]) $("view-" + name).hidden = v !== name;
  $("nav").hidden = !(S.device && S.me);
  $("nav-rodzic").hidden = !S.isParent;
  for (const name of ["moje", "rodzic", "ustawienia"]) { const a = $("nav-" + name); if (v === name) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); }
  $("family-line").textContent = S.family ? S.family.name + (S.me ? " · " + S.me.name : "") : "Odłożenie zadania to nie porażka.";
  if (v === "pick") renderPick();
  if (v === "moje") renderMoje();
  if (v === "rodzic") renderRodzic();
  if (v === "ustawienia") renderSettings();
  nativeLink();
  checkAlarm();
}
setInterval(() => { if (!document.hidden && view() === "moje") render(); }, 20000);

// ---------- onboarding ----------
$("join-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const { error } = await sb.rpc("dz_join_family", { p_code: $("join-code").value });
  if (error) { toast(errMsg(error)); return; }
  await loadAll(); subscribe(); render();
});
$("create-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const { error } = await sb.rpc("dz_create_family", { p_family_name: $("c-family").value, p_parent_name: $("c-name").value });
  if (error) { toast(errMsg(error)); return; }
  await loadAll(); subscribe(); location.hash = "#rodzic"; render();
  toast("Rodzina założona. Dodaj domowników i pierwsze zadanie.");
});

function renderPick() {
  const box = $("pick"); box.replaceChildren();
  for (const m of S.members) box.append(el("button", { class: "chip", onclick: async () => {
    const { error } = await sb.rpc("dz_pick_member", { p_member: m.id });
    if (error) { toast(errMsg(error)); return; }
    await loadAll(); location.hash = m.role === "parent" ? "#rodzic" : "#moje"; render();
  } }, m.name));
}

// ---------- collapsible sections: school (from the dziennik) and home chores ----------
// A closed section shows "! N" when something in it is still to do (snoozed counts too, without any penalty).
const isSchool = (t) => t.source === "eduvulcan";
// Muted notification group (migration 015), for the whole family: {until} while muted today, else null
const GROUPS = { school: "📚 Zadania szkolne", home: "🏠 Zadania domowe" };
const muteOf = (g) => {
  const f = S.family || {}, on = g === "school" ? f.mute_school : f.mute_home, until = g === "school" ? f.mute_school_until : f.mute_home_until;
  return on && (!until || today() <= until) ? { until: until || null } : null;
};
const muteText = (m) => {
  if (!m.until) return "do odwołania";
  if (m.until === today()) return "do końca dnia";
  if (m.until === addDays(today(), 1)) return "do jutra włącznie";
  const d = new Date(m.until + "T12:00:00");
  return "do " + d.getDate() + "." + pad(d.getMonth() + 1) + " włącznie";
};
const sectTitle = (g) => GROUPS[g] + (muteOf(g) ? " 🔕" : "");
const openSects = (() => { try { return JSON.parse(localStorage.getItem("dz-sections") || "{}"); } catch { return {}; } })();
const saveSect = (key, open) => { openSects[key] = open; try { localStorage.setItem("dz-sections", JSON.stringify(openSects)); } catch {} };
// Fixed parent panels (Nowe zadanie, Budziki, Domownicy) fold the same way and remember their state
for (const d of document.querySelectorAll("details[data-sect]")) {
  d.open = !!openSects[d.dataset.sect];
  d.addEventListener("toggle", () => saveSect(d.dataset.sect, d.open));
}
function section(key, title, tasks, rowFn, emptyText) {
  const left = tasks.filter((t) => st(t) !== "done").length;
  const d = el("details", { class: "panel sect" });
  d.open = !!openSects[key];
  d.addEventListener("toggle", () => saveSect(key, d.open));
  d.append(el("summary", {},
    el("span", { class: "sect-title" }, title),
    left ? el("span", { class: "badge", title: left + " do zrobienia" }, "! " + left) : "",
    el("span", { class: "sect-sum" }, left ? left + " do zrobienia" : tasks.length ? "wszystko zrobione" : "")));
  const ul = el("ul", { class: "rows" });
  if (!tasks.length) ul.append(el("li", { class: "empty" }, emptyText));
  for (const t of tasks) ul.append(rowFn(t));
  d.append(ul);
  return d;
}

// ---------- executor ----------
function renderMoje() {
  const mine = S.tasks.filter((t) => t.member_id === S.me.id && visible(t, true));
  const now = Date.now();
  const snoozeAt = (t) => (t.snooze_until ? Date.parse(t.snooze_until) : 0);
  const due = mine.filter((t) => st(t) === "snoozed" && snoozeAt(t) <= now);
  const active = mine.filter((t) => ["doing", "help"].includes(st(t)))
    .concat(due)
    .concat(mine.filter((t) => st(t) === "todo").sort((a, b) => sortKey(a).localeCompare(sortKey(b))));
  const later = mine.filter((t) => st(t) === "snoozed" && snoozeAt(t) > now).sort((a, b) => snoozeAt(a) - snoozeAt(b));

  const hint = $("notif-hint");
  if (NATIVE) {
    // Android app: notifications are native, the app knows whether the phone allows them
    hint.hidden = nativeCall("notifOk", true);
    if (!hint.hidden) hint.replaceChildren("Telefon blokuje powiadomienia tej aplikacji. ", el("a", { href: "#", onclick: (e) => { e.preventDefault(); nativeCall("openSetup"); } }, "Popraw ustawienia telefonu"));
  } else {
    const perm = "Notification" in window ? Notification.permission : "unsupported";
    hint.hidden = perm === "granted";
    if (!hint.hidden) { hint.replaceChildren("Przypomnienia na zablokowanym telefonie są wyłączone. ", el("a", { href: "#ustawienia" }, "Włącz w ustawieniach")); }
  }

  const mutedNow = Object.keys(GROUPS).map((g) => [g, muteOf(g)]).filter(([, m]) => m);
  $("mute-hint").hidden = !mutedNow.length;
  $("mute-hint").textContent = mutedNow.map(([g, m]) => "🔕 Rodzic wyciszył przypomnienia: " + GROUPS[g].slice(3).toLowerCase() + ", " + muteText(m) + ".").join(" ");

  renderMyCalls();
  const fw = $("focus-wrap"); fw.replaceChildren();
  if (!active.length) fw.append(el("div", { class: "panel" }, el("h2", {}, later.length ? "Na teraz nic. Odłożone zadania wrócą same." : "Na dziś wszystko zrobione."), el("p", { class: "muted" }, later.length ? "Zobacz listę „Odłożone” poniżej." : "Dobra robota.")));
  else fw.append(focusCard(active[0], active.length - 1));

  const lp = $("later"); lp.replaceChildren(); $("later-panel").hidden = !later.length;
  for (const t of later) lp.append(el("li", { class: "row" }, el("div", { class: "t" }, el("div", {}, t.title), el("div", { class: "meta" }, "Wrócę o " + hm(snoozeAt(t)) + (t.due ? " · termin przed " + t5(t.due) : ""))), el("div", { class: "acts" }, el("button", { onclick: () => act(t, "doing") }, "Robię teraz"))));

  const myRow = (t) => {
    const s = st(t);
    const meta = [t.due_date ? dayLabel(t.due_date) : null, t.due ? "przed " + t5(t.due) : null, s === "snoozed" && snoozeAt(t) > now ? "wrócę o " + hm(snoozeAt(t)) : null].filter(Boolean).join(" · ");
    return el("li", { class: "row" },
      el("div", { class: "t" }, el("div", {}, t.title), meta ? el("div", { class: "meta" }, meta) : ""),
      el("span", { class: "pill " + CLS[s] }, LABEL[s]),
      s === "done" || s === "doing" ? "" : el("div", { class: "acts" }, el("button", { onclick: () => act(t, "doing") }, "Robię teraz")));
  };
  const bySort = (a, b) => (st(a) === "done") - (st(b) === "done") || sortKey(a).localeCompare(sortKey(b));
  $("my-sections").replaceChildren(
    section("moje-szkola", sectTitle("school"), mine.filter(isSchool).sort(bySort), myRow, "Brak zadań szkolnych."),
    section("moje-dom", sectTitle("home"), mine.filter((t) => !isSchool(t)).sort(bySort), myRow, "Brak obowiązków domowych."));
  document.title = due.length ? "⏰ " + due[0].title : "Domowe Zadania";
  // Number on the home-screen icon: what is still left for today
  try { if (active.length) navigator.setAppBadge?.(active.length); else navigator.clearAppBadge?.(); } catch {}
  renderWeek();
  const mineA = S.alarms.filter((a) => a.member_id === S.me.id && a.enabled && !isMsg(a));
  $("my-alarms-panel").hidden = !mineA.length;
  $("my-alarms").replaceChildren(...mineA.map((a) => el("li", { class: "row" }, el("div", { class: "t" }, el("div", { class: "al-row-time" }, t5(a.at)), el("div", { class: "meta" }, daysLabel(a.days) + " · " + kindLabel(a))))));
  $("my-alarm-acts").replaceChildren(
    el("button", { class: "primary", onclick: nightOn }, "🌙 Tryb nocny"),
    el("button", { onclick: testSound }, "🔊 Sprawdź głośność"),
    ...(NATIVE ? [el("button", { class: "primary", onclick: () => nativeCall("openSetup") }, "⚙️ Budzik i ustawienia telefonu")]
      : [el("button", { onclick: testLocked }, "🔒 Test na zablokowanym ekranie"),
        ...(/Android/i.test(navigator.userAgent) ? [el("button", { class: "primary", onclick: linkAndroid }, "📲 Aplikacja na Androida")] : [])]));
}

function focusCard(t, more) {
  const s = st(t), now = Date.now(), dm = dueMs(t);
  const card = el("article", { class: "focus", "aria-label": "Zadanie na teraz" });
  card.append(el("div", {}, el("span", { class: "pill " + CLS[s] }, s === "snoozed" ? "Wróciło przypomnienie" : LABEL[s])));
  card.append(el("div", { class: "title" }, t.title));
  if (t.due) card.append(el("div", { class: "when" }, "Termin: przed " + t5(t.due)));
  if (t.due_date) card.append(el("div", { class: "when" }, (t.title.startsWith("Zadanie domowe") ? "Na " : "Kiedy: ") + dayLabel(t.due_date) + (t.source === "eduvulcan" ? " · z dziennika" : "")));
  if (t.details) card.append(el("div", { class: "details" }, t.details));
  if (dm && dm - now <= 15 * 60000 && dm > now) card.append(el("div", { class: "soon" }, "Zostało " + Math.max(1, Math.round((dm - now) / 60000)) + " min. Robisz teraz czy potrzebujesz pomocy?"));
  const steps = Array.isArray(t.steps) ? t.steps : [];
  if (steps.length) {
    const ul = el("ul", { class: "steps" });
    const doneSteps = t.steps_day === today() && Array.isArray(t.steps_done) ? t.steps_done : [];
    steps.forEach((step, i) => {
      const cb = el("input", { type: "checkbox", id: "step-" + t.id + "-" + i });
      cb.checked = doneSteps.includes(i);
      cb.addEventListener("change", () => { const set = new Set(doneSteps); cb.checked ? set.add(i) : set.delete(i); act(t, "steps", null, [...set]); });
      ul.append(el("li", {}, el("label", { for: cb.id }, cb, el("span", {}, step))));
    });
    card.append(ul);
  }
  if (s === "help") card.append(el("p", { class: "soon" }, "Wysłano prośbę o pomoc. Ktoś zaraz przyjdzie."));

  const acts = el("div", { class: "actions" });
  acts.append(el("button", { class: "primary", onclick: async () => { if (await act(t, "done")) cheer(); } }, "Zrobione"));
  acts.append(el("button", { disabled: s === "doing", onclick: async () => { if (await act(t, "doing")) toast("OK, zadanie zostaje na ekranie."); } }, "Robię teraz"));
  const help = el("button", { "aria-expanded": "false" }, "Potrzebuję pomocy");
  acts.append(help);
  const later = el("button", { "aria-expanded": "false" }, "Przypomnij później");
  acts.append(later);
  card.append(acts);

  // Help: the child chooses between calling a parent and the AI helper that guides with questions
  const helpBox = el("div", { class: "helpbox", hidden: true },
    el("button", { class: "primary", disabled: s === "help", onclick: async () => { if (await act(t, "help")) toast("Dałem znać rodzicowi, że potrzebujesz pomocy."); } }, s === "help" ? "Rodzic już wie" : "🙋 Pomoc rodzica"),
    el("button", { onclick: () => openHelper(t) }, "🤖 Pomocnik AI"));
  help.onclick = () => { helpBox.hidden = !helpBox.hidden; help.setAttribute("aria-expanded", String(!helpBox.hidden)); };
  card.append(helpBox);

  const box = el("div", { class: "snooze", hidden: true });
  const snooze = async (ms) => { if (await act(t, "snoozed", ms)) toast("OK, wrócę do Ciebie o " + hm(ms) + "." + (t.due ? " Termin dalej: przed " + t5(t.due) + "." : "")); };
  for (const m of [15, 30]) box.append(el("button", { onclick: () => snooze(Date.now() + m * 60000) }, "za " + m + " min"));
  const at = el("input", { type: "time", id: "snooze-at", "aria-label": "O wybranej godzinie" });
  box.append(at, el("button", { onclick: () => { if (!at.value) { at.focus(); return; } const [h, mi] = at.value.split(":").map(Number); const d = new Date(); d.setHours(h, mi, 0, 0); if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); snooze(d.getTime()); } }, "Ustaw"));
  later.onclick = () => { box.hidden = !box.hidden; later.setAttribute("aria-expanded", String(!box.hidden)); };
  card.append(box);
  if (more > 0) card.append(el("p", { class: "muted small" }, "Potem jeszcze " + more + (more === 1 ? " zadanie" : more < 5 ? " zadania" : " zadań") + ". Jedno naraz."));
  return card;
}

// ---------- AI helper (dz-pomocnik): asks guiding questions, never gives the answer ----------
const chats = {};
let helperTask = null;
function openHelper(t) {
  helperTask = t;
  chats[t.id] ??= [];
  $("ai-title").textContent = t.title;
  $("ai").hidden = false;
  renderChat();
  if (!chats[t.id].length) askHelper();
  else $("ai-input").focus();
}
function renderChat(busy = false) {
  const box = $("ai-log"); box.replaceChildren();
  for (const m of chats[helperTask.id]) box.append(el("p", { class: "msg " + (m.role === "user" ? "me" : "bot") }, m.content));
  if (busy) box.append(el("p", { class: "msg bot typing" }, "Pomocnik myśli…"));
  box.scrollTop = box.scrollHeight;
  $("ai-send").disabled = busy;
}
async function askHelper() {
  const t = helperTask, log = chats[t.id];
  renderChat(true);
  const { data, error } = await sb.functions.invoke("dz-pomocnik", { body: { task_id: t.id, messages: log } });
  let msg = data?.reply;
  if (error) { msg = null; try { const j = await error.context.json(); msg = j?.error; } catch {} msg = "⚠️ " + (msg || "Pomocnik chwilowo nie odpowiada. Spróbuj za chwilę albo poproś rodzica."); }
  if (helperTask !== t) return;
  if (error) { renderChat(); $("ai-log").append(el("p", { class: "msg err" }, msg)); return; }
  log.push({ role: "assistant", content: msg });
  renderChat();
  $("ai-input").focus();
}
$("ai-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("ai-input").value.trim();
  if (!text || !helperTask) return;
  $("ai-input").value = "";
  chats[helperTask.id].push({ role: "user", content: text.slice(0, 800) });
  askHelper();
});
$("ai-close").onclick = () => { $("ai").hidden = true; helperTask = null; };
$("ai-parent").onclick = async () => { const t = helperTask; if (t && (await act(t, "help"))) { toast("Dałem znać rodzicowi, że potrzebujesz pomocy."); $("ai").hidden = true; helperTask = null; } };

// Reward after "Zrobione": confetti, a random praise and today's star count; tap or wait to close
const PRAISE = ["Super robota!", "Brawo, jedno z głowy!", "Mistrz zadań!", "Tak trzymać!", "Ekstra, zrobione!", "Jesteś niesamowity/a!"];
function cheer() {
  const box = $("cheer");
  const stars = S.me ? S.tasks.filter((x) => x.member_id === S.me.id && st(x) === "done" && x.status_day === today()).length : 1;
  const bits = el("div", { class: "confetti", "aria-hidden": "true" });
  for (let i = 0; i < 36; i++) {
    const c = el("i");
    c.style.left = Math.random() * 100 + "%";
    c.style.animationDelay = Math.random() * 0.5 + "s";
    c.style.animationDuration = 1.6 + Math.random() * 1.2 + "s";
    c.style.background = ["#FFD23F", "#FF5C8A", "#3DD68C", "#2F5BFF", "#B9A4FF", "#FF9E7A"][i % 6];
    bits.append(c);
  }
  box.replaceChildren(bits, el("div", { class: "card" },
    el("div", { class: "big", "aria-hidden": "true" }, "⭐"),
    el("div", { class: "praise" }, PRAISE[Math.floor(Math.random() * PRAISE.length)]),
    el("div", { class: "count" }, "Dziś zebrane gwiazdki: " + "⭐".repeat(Math.min(stars, 10)) + (stars > 10 ? " ×" + stars : ""))));
  box.hidden = false;
  clearTimeout(cheer.t);
  cheer.t = setTimeout(() => (box.hidden = true), 3200);
}
$("cheer").onclick = () => ($("cheer").hidden = true);

// On Friday to Sunday the child sees next week's school cards, one row per day
function renderWeek() {
  const dow = new Date().getDay();
  const panel = $("week-panel");
  panel.hidden = ![5, 6, 0].includes(dow);
  if (panel.hidden) return;
  const mon = addDays(today(), dow === 0 ? 1 : 8 - dow);
  const box = $("week"); box.replaceChildren();
  for (let i = 0; i < 5; i++) {
    const d = addDays(mon, i);
    const ts = S.tasks.filter((t) => t.member_id === S.me.id && t.due_date === d).sort((a, b) => a.title.localeCompare(b.title));
    const ul = el("ul", { class: "rows" });
    if (!ts.length) ul.append(el("li", { class: "empty" }, "Nic z dziennika."));
    for (const t of ts) ul.append(el("li", { class: "row" }, el("div", { class: "t" }, el("div", {}, t.title), t.details ? el("div", { class: "meta" }, t.details) : "")));
    box.append(el("div", { class: "day" }, el("h4", {}, dayLabel(d)), ul));
  }
}

// ---------- parent ----------
// Red bar while the server finds the Anthropic key rejected; it goes away by itself after the next check
function renderAiKeyAlert() {
  const box = $("ai-key-alert");
  if (!box) return;
  const k = S.aiKey;
  box.hidden = !(k && k.status === "bad");
  if (box.hidden) return;
  const since = k.bad_since ? new Date(k.bad_since).toLocaleString("pl-PL", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "";
  box.replaceChildren(
    el("h2", {}, "⚠️ Klucz AI nie działa" + (since ? " od " + since : "")),
    el("p", {}, "Pomocnik AI i Sprawdzian próbny są wyłączone, bo Anthropic odrzuca klucz (najczęściej wygasł)."),
    el("ol", {},
      el("li", {}, "Na platform.claude.com otwórz API keys i kliknij Create key (w okienku wybierz „Somewhere else”)."),
      el("li", {}, "W Supabase, projekt „rezerwacje-test”, otwórz Edge Functions → Secrets."),
      el("li", {}, "Przy ANTHROPIC_API_KEY wklej nowy klucz i zapisz.")),
    el("p", { class: "small" }, "Pasek zniknie sam do 15 minut po wklejeniu działającego klucza." + (k.error ? " Błąd: " + k.error : "")),
  );
}

function renderRodzic() {
  renderAiKeyAlert();
  renderCalls();
  const helps = S.tasks.filter((t) => st(t) === "help");
  $("help-panel").hidden = !helps.length;
  const hp = $("help"); hp.replaceChildren();
  for (const t of helps) hp.append(el("li", { class: "row" }, el("div", { class: "t" }, el("strong", {}, memberName(t.member_id)), " · " + t.title), el("div", { class: "acts" }, el("button", { class: "primary", onclick: () => act(t, "todo") }, "Pomogłem/am"))));

  $("t-num").textContent = S.tally[today()] || 0;
  const bars = $("t-bars"); bars.replaceChildren();
  const days = []; for (let i = 6; i >= 0; i--) { const x = new Date(); x.setDate(x.getDate() - i); days.push(x); }
  const vals = days.map((x) => S.tally[dayOf(x)] || 0);
  const max = Math.max(1, ...vals);
  days.forEach((x, i) => { const bar = el("i"); bar.style.height = Math.round((vals[i] / max) * 40) + "px"; bars.append(el("div", { title: vals[i] + " przypomnień" }, el("span", {}, String(vals[i])), bar, el("span", {}, ["nd", "pn", "wt", "śr", "cz", "pt", "sb"][x.getDay()]))); });

  const board = $("board"); board.replaceChildren();
  const doers = S.members;
  for (const m of doers) {
    const ts = S.tasks.filter((t) => t.member_id === m.id && visible(t)).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    if (!ts.length && m.role === "parent") continue;
    const row = (t) => {
      const s = st(t);
      return el("li", { class: "row" },
        el("div", { class: "t" }, el("div", {}, t.title), el("div", { class: "meta" }, [t.due_date ? dayLabel(t.due_date) : null, t.remind_at ? "przypomnienie " + t5(t.remind_at) : null, t.due ? "przed " + t5(t.due) : null, freqLabel(t)].filter(Boolean).join(" · "))),
        offToday(t) ? el("span", { class: "pill s-off" }, "nie dziś") : el("span", { class: "pill " + CLS[s] }, LABEL[s]),
        el("div", { class: "acts" }, el("button", { class: "ghost", "aria-label": "Usuń zadanie " + t.title, onclick: () => removeTask(t) }, "Usuń")));
    };
    const school = ts.filter(isSchool), home = ts.filter((t) => !isSchool(t));
    const box = el("div", { class: "sects" });
    if (m.role === "child" || school.length) box.append(section("r-" + m.id + "-szkola", sectTitle("school"), school, row, "Brak zadań szkolnych."));
    if (m.role === "child" || home.length) box.append(section("r-" + m.id + "-dom", sectTitle("home"), home, row, "Brak obowiązków domowych."));
    board.append(el("h3", { style: "margin-top:8px" }, m.name), box);
  }
  if (!board.children.length) board.append(el("p", { class: "empty" }, "Dodaj domowników na dole strony, potem pierwsze zadanie."));

  const ml = $("members"); ml.replaceChildren();
  const sel = $("f-member"); const keep = sel.value; sel.replaceChildren();
  for (const m of S.members) {
    const acts = el("div", { class: "acts" });
    if (m.id !== S.me.id) acts.append(
      el("button", { class: "ghost", onclick: () => setRole(m, m.role === "parent" ? "child" : "parent") }, m.role === "parent" ? "Zrób wykonującym" : "Zrób rodzicem"),
      el("button", { class: "ghost", onclick: () => removeMember(m) }, "Usuń"));
    ml.append(el("li", { class: "row" }, el("div", { class: "t" }, m.name, el("span", { class: "meta" }, m.role === "parent" ? "  · rodzic" : "  · wykonuje zadania")), acts));
    sel.append(el("option", { value: m.id }, m.name));
  }
  $("members-count").textContent = S.members.length ? String(S.members.length) : "";
  const kids = childIds();
  if (kids.length >= 2) sel.append(el("option", { value: ALL_KIDS }, kidsLabel(kids)));
  if (keep) sel.value = keep; else { const firstChild = S.members.find((m) => m.role === "child"); if (firstChild) sel.value = firstChild.id; }
  renderAlarms();
  renderSchool();
  renderSound();
  renderMute();
  renderTestForm();
}

// ---------- wyciszenie grup powiadomień (migration 015): one switch per group, for the whole family ----------
function renderMute() {
  const ul = $("mute-groups"); ul.replaceChildren();
  for (const g of Object.keys(GROUPS)) {
    const m = muteOf(g);
    const sw = el("input", { type: "checkbox", role: "switch", class: "tgl", "aria-label": "Powiadomienia: " + GROUPS[g] });
    sw.checked = !m;
    const until = el("input", { type: "date", min: today(), "aria-label": "Wycisz do dnia (włącznie)" });
    if (m?.until) until.value = m.until;
    const state = el("span", { class: "muted small" }, m ? "🔕 wyciszone " + muteText(m) : "🔔 włączone");
    const save = async (mute) => {
      sw.disabled = until.disabled = true;
      const { error } = await sb.rpc("dz_set_mute", { p_group: g, p_mute: mute, p_until: mute ? until.value || null : null });
      if (error) {
        sw.disabled = until.disabled = false; sw.checked = !m;
        toast(/dz_set_mute/.test(errMsg(error)) ? "Ta funkcja nie jest jeszcze włączona na serwerze." : errMsg(error));
        return;
      }
      toast(mute ? GROUPS[g].slice(3) + ": przypomnienia wyciszone." : GROUPS[g].slice(3) + ": przypomnienia znów włączone.");
      await loadAll(); render();
    };
    sw.addEventListener("change", () => save(!sw.checked));
    // Changing the date of a muted group saves it at once; for a group that is on, it is used when switching off
    until.addEventListener("change", () => { if (muteOf(g)) save(true); });
    ul.append(el("li", { class: "row mute-row" },
      el("label", { class: "t mute-lbl" }, sw, el("div", {}, el("div", {}, GROUPS[g]), state)),
      el("label", { class: "muted small mute-until" }, "do dnia (puste = do odwołania)", until)));
  }
}

// ---------- dźwięk powiadomień dziecka (migration 014): the parent picks it, the Android app plays it itself ----------
const SOUNDS = [
  ["glos_wykonaj", "🗣 Głos pani: „Hej! Wykonaj zadanie!”"], ["glos_czas", "🗣 Głos pana: „Hej! Czas na zadanie!”"],
  ["dzwonek", "🔔 Dzwonek do drzwi"], ["gong", "🥁 Gong"], ["budzik", "⏰ Budzik z dzwonkami"], ["melodia", "🎵 Wesoła melodyjka"],
  ["syrena", "🚨 Wesoła syrena"], ["telefon", "📱 Dźwięk alarmu telefonu"],
];
const soundName = (k) => (SOUNDS.find((x) => x[0] === k) || [k, k])[1];
const soundDraft = {}; // unsaved choices survive the minute refresh
let previewAudio = null;
function preview(key, vol) {
  if (key === "telefon") { toast("Tego dźwięku nie da się tu odtworzyć: to dźwięk alarmu ustawiony w telefonie dziecka. Użyj „Zagraj na telefonie”."); return; }
  try { previewAudio?.pause(); } catch {}
  previewAudio = new Audio("sounds/" + key + ".mp3");
  previewAudio.volume = Math.max(0.1, Math.min(1, vol / 100));
  previewAudio.play().catch(() => toast("Przeglądarka nie odtworzyła dźwięku."));
}
// What the phone reported (Phone.soundState in the Android app) turned into short notes for the parent
function phoneNotes(m, ph) {
  if (!ph) return [{ bad: true, t: "📵 Brak aplikacji Domowe Zadania na Androidzie (albo nie połączona). Bez niej dźwięk ustawia telefon." }];
  const at = ph.phone_state_at || ph.last_seen_at, ps = ph.phone_state || {}, notes = [];
  const quiet = at ? (Date.now() - Date.parse(at)) / 60000 : 1e9;
  if (quiet > 20) notes.push({ bad: true, t: "📵 Telefon nie odzywa się od " + (at ? ago(at) : "dawna") + ": wyłączony, bez internetu albo aplikacja zatrzymana." });
  else notes.push({ t: "📱 Telefon odezwał się " + ago(at) });
  if (!ps.ps) { notes.push({ bad: true, t: "⬆️ Stara wersja aplikacji: zaktualizuj ją na telefonie dziecka, żeby dźwięk od rodzica działał." }); }
  const own = !!m.notify_sound && ps.ps;
  if (ps.enabled === false) notes.push({ bad: true, t: "🔕 Dziecko wyłączyło powiadomienia aplikacji" + (own ? " (dźwięk od rodzica i tak zagra, ale bez napisu na ekranie)" : "") });
  else if (ps.channel_importance === 0) notes.push({ bad: true, t: "🔕 Wyłączone powiadomienia o zadaniach" + (own ? " (dźwięk od rodzica i tak zagra)" : "") });
  if (ps.ringer === "silent") notes.push({ bad: !own, t: "🔇 Telefon wyciszony" + (own ? " (dźwięk od rodzica i tak zagra)" : "") });
  else if (ps.ringer === "vibrate") notes.push({ bad: !own, t: "📳 Same wibracje" + (own ? " (dźwięk od rodzica i tak zagra)" : "") });
  if (ps.dnd) {
    if (ps.dnd_filter === 3) notes.push({ bad: !ps.dnd_access, t: ps.dnd_access ? "🌙 Całkowita cisza: aplikacja przełączy na „Tylko alarmy”" : "🌙 Całkowita cisza zagłusza wszystko. Włącz aplikacji „Dostęp do Nie przeszkadzać” na telefonie dziecka." });
    else notes.push({ bad: !own, t: "🌙 Nie przeszkadzać włączone" + (own ? " (alarmy zwykle przechodzą)" : "") });
  }
  if (own && ps.dnd_access === false && !(ps.dnd && ps.dnd_filter === 3)) notes.push({ t: "ℹ️ Brak wyjątku od „Nie przeszkadzać” (⚙ Ustawienia telefonu w aplikacji dziecka)" });
  if (!own && ps.vol_notif === 0) notes.push({ bad: true, t: "🔈 Głośność powiadomień na zero" });
  if (own && (ps.ps_sound || null) !== m.notify_sound) notes.push({ t: "⏳ Telefon jeszcze nie pobrał nowego dźwięku (zwykle kilka sekund, do 5 minut)" });
  return notes;
}
function renderSound() {
  const kids = S.members.filter((m) => m.role === "child");
  const ul = $("sound-kids"); ul.replaceChildren();
  let bad = 0;
  for (const m of kids) {
    const d = soundDraft[m.id] || { sound: m.notify_sound || "", vol: m.notify_volume || 80 };
    const sel = el("select", { "aria-label": "Dźwięk dla " + m.name }, el("option", { value: "" }, "Decyduje telefon (jak dotąd)"), ...SOUNDS.map(([k, n]) => el("option", { value: k }, n)));
    sel.value = d.sound;
    const vol = el("input", { type: "range", min: "10", max: "100", step: "10", value: String(d.vol), "aria-label": "Głośność dla " + m.name });
    const volTxt = el("span", { class: "muted small" }, d.vol + "%");
    const dirty = () => (sel.value || null) !== (m.notify_sound || null) || (sel.value && Number(vol.value) !== (m.notify_volume || 80));
    const save = el("button", { class: "primary", type: "button" }, "Zapisz");
    const sync = () => { soundDraft[m.id] = { sound: sel.value, vol: Number(vol.value) }; volTxt.textContent = vol.value + "%"; vol.disabled = !sel.value; save.disabled = !dirty(); };
    sel.addEventListener("change", sync); vol.addEventListener("input", sync);
    save.addEventListener("click", async () => {
      save.disabled = true;
      const { data, error } = await sb.rpc("dz_set_sound", { p_member: m.id, p_sound: sel.value || null, p_volume: Number(vol.value) });
      if (error) { save.disabled = false; toast(/dz_set_sound/.test(errMsg(error)) ? "Ta funkcja nie jest jeszcze włączona na serwerze." : errMsg(error)); return; }
      delete soundDraft[m.id];
      toast(data ? (sel.value ? "Zapisano. Telefon " + m.name + " pobierze dźwięk w kilka sekund." : "Zapisano. Dźwięk znów ustawia telefon.") : "Nie udało się zapisać.");
      await loadAll(); render();
    });
    const notes = phoneNotes(m, S.phones.find((p) => p.member_id === m.id));
    if (notes.some((n) => n.bad)) bad++;
    ul.append(el("li", { class: "sound-kid" },
      el("strong", {}, m.name),
      el("div", { class: "sound-row" }, sel, el("button", { class: "ghost", type: "button", onclick: () => sel.value ? preview(sel.value, Number(vol.value)) : toast("Wybierz dźwięk z listy.") }, "▶ Posłuchaj")),
      el("div", { class: "sound-row sound-vol" }, el("span", { class: "muted small" }, "Głośność"), vol, volTxt),
      el("div", { class: "inline" }, save,
        el("button", { class: "ghost", type: "button", onclick: async () => {
          if (!m.notify_sound) { toast("Najpierw wybierz i zapisz dźwięk."); return; }
          const { error } = await sb.rpc("dz_sound_test", { p_member: m.id });
          toast(error ? errMsg(error) : "Telefon " + m.name + " zagra dźwięk za kilka sekund.");
        } }, "📱 Zagraj na telefonie")),
      el("ul", { class: "sound-notes" }, ...notes.map((n) => el("li", { class: n.bad ? "bad" : "" }, n.t)))));
    sync();
  }
  if (!kids.length) ul.append(el("li", { class: "empty" }, "Najpierw dodaj dziecko w „Domownicy”."));
  $("sound-count").textContent = bad ? "⚠ " + bad : "";
}

// ---------- zawołaj dziecko (migration 012): one tap, the child gets "📣 Tata cię woła" and answers ----------
const ANSWER = { coming: "🏃 Idę!", soon: "⏳ Za 5 minut", seen: "👀 odczytane" };
const callLabel = (m) => (m && (m.call_as || m.name)) || "Rodzic";
const ago = (iso) => { const min = Math.round((Date.now() - Date.parse(iso)) / 60000); return min < 1 ? "przed chwilą" : min < 60 ? min + " min temu" : hm(Date.parse(iso)); };
function renderCalls() {
  const kids = S.members.filter((m) => m.role === "child");
  $("call-panel").hidden = !kids.length;
  const btns = $("call-btns"); btns.replaceChildren();
  for (const m of kids) btns.append(el("button", { class: "primary", type: "button", onclick: () => callKids([m.id]) }, m.name));
  if (kids.length >= 2) btns.append(el("button", { class: "primary", type: "button", onclick: () => callKids(kids.map((m) => m.id)) }, kids.length === 2 ? "Oboje" : "Wszystkie dzieci"));
  if (document.activeElement !== $("call-as")) $("call-as").value = S.me?.call_as || "";
  $("call-as").placeholder = "np. Tata (teraz: " + (S.me?.name || "") + ")";
  // Today's calls of this parent, newest first
  const mine = S.calls.filter((c) => c.from_member === S.me.id && Date.now() - Date.parse(c.created_at) < 12 * 3600e3).slice(0, 8);
  const ul = $("calls"); ul.replaceChildren();
  for (const c of mine) ul.append(el("li", { class: "row" },
    el("div", { class: "t" }, el("strong", {}, memberName(c.to_member)), el("span", { class: "meta" }, "  · " + ago(c.created_at) + (c.note ? " · " + c.note : ""))),
    el("span", { class: "pill " + (c.answer === "coming" || c.answer === "seen" ? "s-done" : c.answer === "soon" ? "s-doing" : "s-todo") }, c.answer ? ANSWER[c.answer] : "czeka na odpowiedź")));
}
async function callKids(ids) {
  for (const b of $("call-btns").querySelectorAll("button")) b.disabled = true;
  const { data, error } = await sb.rpc("dz_call", { p_members: ids, p_note: $("call-note").value.trim() || null });
  for (const b of $("call-btns").querySelectorAll("button")) b.disabled = false;
  if (error) { toast(/dz_call/.test(errMsg(error)) ? "Wołanie nie jest jeszcze włączone na serwerze." : errMsg(error)); return; }
  $("call-note").value = "";
  toast(data ? "📣 Zawołano: " + namesList(ids) + ". Odpowiedź zobaczysz tutaj." : "Już wołasz, poczekaj chwilę.");
  await loadAll(); render();
}
$("call-as").addEventListener("change", async () => {
  const v = $("call-as").value.trim() || null;
  const { error } = await sb.from("dz_members").update({ call_as: v }).eq("id", S.me.id);
  if (error) { toast(errMsg(error)); return; }
  S.me.call_as = v;
  toast("Dzieci zobaczą: „📣 " + callLabel(S.me) + " cię woła”.");
});
// The child's side: an open call from the last 15 minutes waits at the top with the same answers as the notification
function renderMyCalls() {
  const box = $("my-calls"); box.replaceChildren();
  const open = S.calls.filter((c) => c.to_member === S.me.id && !c.answer && Date.now() - Date.parse(c.created_at) < 15 * 60000);
  for (const c of open) {
    const from = callLabel(S.members.find((m) => m.id === c.from_member));
    box.append(el("div", { class: "panel call-ask", role: "alert" },
      el("h2", {}, "📣 " + from + " cię woła"),
      el("p", {}, c.note || "Przyjdź, proszę."),
      el("div", { class: "inline" },
        el("button", { class: "primary", onclick: () => answerCall(c.id, "coming") }, "🏃 Idę!"),
        el("button", { onclick: () => answerCall(c.id, "soon") }, "⏳ Za 5 minut"),
        el("button", { class: "ghost", onclick: () => answerCall(c.id, "seen") }, "OK"))));
  }
}
async function answerCall(id, a) {
  const { error } = await sb.rpc("dz_call_answer", { p_call: id, p_answer: a });
  if (error) { toast(errMsg(error)); return; }
  const c = S.calls.find((x) => x.id === id); if (c) c.answer = a;
  if (a !== "seen") toast("Wysłano: " + ANSWER[a]);
  render();
}

// ---------- alarms (budzik): the parent sets them, the child only turns one off by solving a challenge ----------
const DAYS = [[1, "pn"], [2, "wt"], [3, "śr"], [4, "cz"], [5, "pt"], [6, "sb"], [0, "nd"]];
function daysLabel(days) {
  const set = new Set(days), on = DAYS.filter(([d]) => set.has(d)).map(([, n]) => n);
  if (on.length === 7) return "codziennie";
  if (on.join() === "pn,wt,śr,cz,pt") return "pn–pt";
  if (on.join() === "sb,nd") return "weekend";
  return on.join(", ");
}
const KIND = { "math:1": "matematyka łatwa", "math:2": "matematyka do 100", "math:3": "tabliczka mnożenia", "code:1": "przepisz kod", "code:2": "przepisz kod", "code:3": "przepisz kod" };
const kindLabel = (a) => a.problems + " × " + (KIND[a.challenge + ":" + a.level] || a.challenge);
const toMin = (t) => { const [h, m] = t5(t).split(":").map(Number); return h * 60 + m; };
// A parent's message (komunikat, migration 008) is a one-day alarm with a text: ring_on is its only day
const isMsg = (a) => !!a.ring_on;
// Same rule as the server: from the set time for 60 minutes on a chosen weekday, until solved today
function ringingNow(a) {
  if (!a.enabled || a.dismissed_day === today() || (a.ring_on && a.ring_on !== today())) return false;
  const d = new Date();
  if (!a.days.includes(d.getDay())) return false;
  const since = d.getHours() * 60 + d.getMinutes() - toMin(a.at);
  return since >= 0 && since < 60;
}

let editingAlarm = null;
function renderAlarms() {
  const kids = S.members.filter((m) => m.role === "child");
  const list = $("alarms"); list.replaceChildren();
  const alarms = S.alarms.filter((a) => !isMsg(a));
  for (const a of alarms) {
    const ring = ringingNow(a), off = a.dismissed_day === today();
    const state = !a.enabled ? "wyłączony przez rodzica" : ring ? "dzwoni teraz" : off ? "dziś wyłączony o " + hm(Date.parse(a.dismissed_at)) : "";
    list.append(el("li", { class: "row" + (a.enabled ? "" : " off") },
      el("div", { class: "t" }, el("div", {}, el("strong", {}, memberName(a.member_id)), " · " + t5(a.at)),
        el("div", { class: "meta" }, daysLabel(a.days) + " · " + kindLabel(a))),
      state ? el("span", { class: "pill " + (ring ? "s-help" : off ? "s-done" : "s-todo") }, state) : "",
      el("div", { class: "acts" },
        el("button", { class: "ghost", type: "button", "aria-pressed": String(a.enabled), onclick: () => saveAlarm(a, { enabled: !a.enabled }, a.enabled ? "Budzik wyłączony." : "Budzik włączony.") }, a.enabled ? "Wyłącz" : "Włącz"),
        el("button", { class: "ghost", type: "button", onclick: () => editAlarm(a) }, "Zmień"),
        el("button", { class: "ghost", type: "button", "aria-label": "Usuń budzik " + memberName(a.member_id) + " " + t5(a.at), onclick: () => removeAlarm(a) }, "Usuń"))));
  }
  const on = alarms.filter((a) => a.enabled).length;
  $("alarms-count").textContent = alarms.length ? (on < alarms.length ? on + " z " + alarms.length + " włączonych" : String(alarms.length)) : "";
  if (!alarms.length) list.append(el("li", { class: "empty" }, kids.length ? "Nie ma jeszcze budzików." : "Najpierw dodaj dziecko w „Domownicy”."));

  const sel = $("a-member"), keep = sel.value; sel.replaceChildren();
  for (const m of kids) sel.append(el("option", { value: m.id }, m.name));
  if (kids.length >= 2 && !editingAlarm) sel.append(el("option", { value: ALL_KIDS }, kidsLabel(kids.map((m) => m.id))));
  if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
  const box = $("a-days");
  if (!box.querySelector("input")) for (const [d, n] of DAYS) box.append(el("label", { class: "day-chip" }, el("input", { type: "checkbox", value: d, checked: d >= 1 && d <= 5 }), el("span", {}, n)));
  $("a-head").textContent = editingAlarm ? "Zmień budzik: " + memberName(editingAlarm.member_id) : "Nowy budzik";
  $("a-save").textContent = editingAlarm ? "Zapisz zmiany" : "Ustaw budzik";
  $("a-cancel").hidden = !editingAlarm;
  renderMessages();
}

// ---------- komunikat: the parent's message rings at the child's like an alarm, with the text on the screen ----------
function renderMessages() {
  const kids = S.members.filter((m) => m.role === "child");
  const msgs = S.alarms.filter(isMsg).sort((a, b) => (b.ring_on + t5(b.at)).localeCompare(a.ring_on + t5(a.at))).slice(0, 15);
  const list = $("msgs"); list.replaceChildren();
  for (const a of msgs) {
    const ring = ringingNow(a), off = !!a.dismissed_day;
    const state = ring ? "dzwoni teraz" : off ? "wyłączony o " + hm(Date.parse(a.dismissed_at)) : !a.enabled ? "zatrzymany przez rodzica" : "nie wyłączony";
    const when = a.ring_on === today() ? t5(a.at) : dayLabel(a.ring_on) + " " + t5(a.at);
    list.append(el("li", { class: "row" + (ring ? "" : " off") },
      el("div", { class: "t" }, el("div", {}, el("strong", {}, memberName(a.member_id)), " · " + when),
        el("div", { class: "meta msg-text" }, a.message)),
      el("span", { class: "pill " + (ring ? "s-help" : off ? "s-done" : "s-todo") }, state),
      el("div", { class: "acts" },
        ring ? el("button", { class: "ghost", type: "button", onclick: () => saveAlarm(a, { enabled: false }, "Zatrzymano alarm komunikatu.") }, "Zatrzymaj") : "",
        el("button", { class: "ghost", type: "button", "aria-label": "Usuń komunikat do " + memberName(a.member_id), onclick: () => removeMessage(a) }, "Usuń"))));
  }
  const ringing = msgs.filter(ringingNow).length;
  $("msgs-count").textContent = ringing ? "🔔 " + ringing : "";
  if (!msgs.length) list.append(el("li", { class: "empty" }, kids.length ? "Nie wysłano jeszcze komunikatu." : "Najpierw dodaj dziecko w „Domownicy”."));
  const sel = $("m-member"), keep = sel.value; sel.replaceChildren();
  for (const m of kids) sel.append(el("option", { value: m.id }, m.name));
  if (kids.length >= 2) sel.append(el("option", { value: ALL_KIDS }, kidsLabel(kids.map((m) => m.id))));
  if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
  else msgDefaults();
}
// Same way to turn it off as the child's own alarm, if the child has one
function msgDefaults() {
  const a = S.alarms.find((x) => !isMsg(x) && x.member_id === $("m-member").value);
  if (!a) return;
  $("m-kind").value = a.challenge === "code" ? "code:1" : a.challenge + ":" + a.level;
  if ([...$("m-problems").options].some((o) => o.value === String(a.problems))) $("m-problems").value = String(a.problems);
}
$("m-member").addEventListener("change", msgDefaults);
$("msg-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("m-text").value.trim();
  if (!text) { $("m-text").focus(); return; }
  const who = $("m-member").value;
  const ids = who === ALL_KIDS ? childIds() : who ? [who] : [];
  if (!ids.length) { toast("Wybierz dziecko."); return; }
  const [challenge, level] = $("m-kind").value.split(":");
  $("m-send").disabled = true;
  for (const id of ids) {
    const { error } = await sb.rpc("dz_send_message", { p_member: id, p_message: text, p_challenge: challenge, p_level: Number(level), p_problems: Number($("m-problems").value) });
    if (error) { $("m-send").disabled = false; toast(errMsg(error)); return; }
  }
  $("m-send").disabled = false;
  $("m-text").value = "";
  await loadAll(); render();
  toast("Wysłano do: " + namesList(ids) + ". Alarm dzwoni u dziecka do rozwiązania zadań.");
});
async function removeMessage(a) {
  if (!confirmTwice("msg-" + a.id, "Stuknij „Usuń” jeszcze raz, aby usunąć komunikat" + (ringingNow(a) ? " i zatrzymać alarm." : "."))) return;
  const { error } = await sb.from("dz_alarms").delete().eq("id", a.id);
  if (error) toast(errMsg(error)); else { await loadAll(); render(); toast("Usunięto komunikat."); }
}
function formAlarm() {
  const days = [...$("a-days").querySelectorAll("input:checked")].map((i) => Number(i.value));
  const [challenge, level] = $("a-kind").value.split(":");
  return { at: $("a-at").value, days, challenge, level: Number(level), problems: Number($("a-problems").value), enabled: true };
}
function editAlarm(a) {
  editingAlarm = a;
  $("a-member").value = a.member_id;
  $("a-at").value = t5(a.at);
  $("a-problems").value = String(a.problems);
  $("a-kind").value = a.challenge === "code" ? "code:1" : a.challenge + ":" + a.level;
  for (const i of $("a-days").querySelectorAll("input")) i.checked = a.days.includes(Number(i.value));
  renderAlarms();
  $("a-member").disabled = true;
  $("sect-alarms").open = true;
  $("a-head").scrollIntoView({ behavior: "smooth", block: "center" });
}
function stopEditing() { editingAlarm = null; $("a-member").disabled = false; renderAlarms(); }
$("a-cancel").onclick = stopEditing;
async function saveAlarm(a, patch, msg) {
  // A changed alarm may ring again today, even if it was already turned off this morning
  const { error } = await sb.from("dz_alarms").update({ ...patch, dismissed_day: null, updated_at: new Date().toISOString() }).eq("id", a.id);
  if (error) { toast(errMsg(error)); return false; }
  await loadAll(); render(); toast(msg);
  return true;
}
$("alarm-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = formAlarm();
  if (!f.at) { $("a-at").focus(); return; }
  if (!f.days.length) { toast("Zaznacz co najmniej jeden dzień."); return; }
  if (editingAlarm) { if (await saveAlarm(editingAlarm, f, "Zapisano budzik.")) stopEditing(); return; }
  const who = $("a-member").value;
  const ids = who === ALL_KIDS ? childIds() : who ? [who] : [];
  if (!ids.length) { toast("Wybierz dziecko."); return; }
  const { error } = await sb.from("dz_alarms").insert(ids.map((member_id) => ({ ...f, family_id: S.family.id, member_id })));
  if (error) { toast(errMsg(error)); return; }
  await loadAll(); render(); toast("Budzik " + f.at + " (" + daysLabel(f.days) + ") dla: " + namesList(ids) + ".");
});
async function removeAlarm(a) {
  if (!confirmTwice("alarm-" + a.id, "Stuknij „Usuń” jeszcze raz, aby usunąć budzik " + t5(a.at) + ".")) return;
  const { error } = await sb.from("dz_alarms").delete().eq("id", a.id);
  if (error) toast(errMsg(error)); else { if (editingAlarm?.id === a.id) stopEditing(); await loadAll(); render(); toast("Usunięto budzik."); }
}

// Loud ring while the app is open. It plays through an <audio> element (media), not Web Audio, because on an iPhone
// media plays even with the silent switch on, while Web Audio stays muted. Its loudness is the phone's media volume:
// the browser cannot raise it above that. Browsers start sound only after a tap, so any tap on the ring screen retries.
function wavBlob(seconds, sample) {
  const rate = 22050, n = Math.round(rate * seconds), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, x) => { for (let i = 0; i < x.length; i++) v.setUint8(o + i, x.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sample(i / rate))) * 32767, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}
// 4 piercing beeps (2.6 / 3.2 kHz, where phone speakers and ears are loudest), short pause, full scale square wave
function alarmSample(t) {
  const k = Math.floor(t / 0.2), inBeep = t - k * 0.2;
  if (k >= 4 || inBeep > 0.16) return 0;
  const f = k % 2 ? 3200 : 2600, edge = Math.min(1, inBeep / 0.004, (0.16 - inBeep) / 0.004);
  return (Math.sin(2 * Math.PI * f * t) >= 0 ? 0.98 : -0.98) * edge;
}
const Ring = {
  audio: null, urls: null, timer: null, armed: false,
  el() {
    if (!this.audio) {
      this.urls = { alarm: wavBlob(1.15, alarmSample), silent: wavBlob(1, () => 0) };
      this.audio = new Audio(); this.audio.loop = true; this.audio.preload = "auto"; this.audio.setAttribute("playsinline", "");
    }
    return this.audio;
  },
  play(url) {
    try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch {}
    const a = this.el();
    if (a.src !== this.urls[url]) a.src = this.urls[url];
    a.volume = 1;
    return a.play().catch(() => {});
  },
  start() {
    this.play("alarm");
    if (!this.timer) this.timer = setInterval(() => { try { navigator.vibrate?.([700, 300, 700]); } catch {} }, 1700);
  },
  // Night mode: started by a tap, keeps the audio element playing silence so it may ring later without another tap
  arm() { this.armed = true; this.play("silent"); },
  disarm() { this.armed = false; if (!this.timer) this.audio?.pause(); },
  stop() {
    clearInterval(this.timer); this.timer = null;
    try { navigator.vibrate?.(0); } catch {}
    if (this.armed) this.play("silent"); else this.audio?.pause();
  },
};
let testT = null;
function testSound() {
  if (AL.alarm) return;
  Ring.play("alarm"); clearTimeout(testT);
  testT = setTimeout(() => { if (!AL.alarm) Ring.stop(); }, 3000);
  toast("Tak głośno zadzwoni budzik. Za cicho? Podgłoś telefon przyciskami głośności.");
}

// The worker sends the same notification as a real alarm 15 s later, so the child can lock the phone and listen
async function testLocked() {
  if (!("Notification" in window) || Notification.permission !== "granted") return toast("Najpierw włącz powiadomienia w aplikacji.");
  const reg = await navigator.serviceWorker?.ready;
  if (!reg?.active) return toast("Nie udało się. Odśwież aplikację i spróbuj jeszcze raz.");
  reg.active.postMessage({ type: "alarm-test", delay: 15 });
  toast("Zablokuj teraz ekran. Za 15 sekund przyjdzie próbny budzik. Cisza? Ustawienia → Aplikacje → Chrome → Powiadomienia: kanał tej strony ma mieć dźwięk, a tryb Nie przeszkadzać i tryb snu muszą być wyłączone.", 9000);
}

// Android app (folder android/): this web app inside a native shell, with native notifications and a real alarm clock.
// It gets a device secret that reads only this member's alarms and notifications.
// If the app is not installed yet, Chrome downloads it instead (browser_fallback_url).
const APK_URL = "https://github.com/blssebastianrogalski-jpg/domowe-zadania/releases/latest/download/budzik-dz.apk";
async function linkAndroid() {
  const { data, error } = await sb.rpc("dz_alarm_link");
  if (error || !data) return toast(error ? errMsg(error) : "Nie udało się. Spróbuj jeszcze raz.");
  toast("Nie masz jeszcze aplikacji Domowe Zadania na Androida? Pobierze się teraz. Zainstaluj ją i stuknij ten przycisk jeszcze raz.", 9000);
  location.href = "intent://link?s=" + data + "#Intent;scheme=dzbudzik;package=pl.domowezadania.budzik;S.browser_fallback_url=" + encodeURIComponent(APK_URL) + ";end";
}

// Inside the Android app (window.DZAndroid, MainActivity.java): link the app's notifications and alarms to whoever
// uses this phone, by itself, and again after the person on this phone changes. Tried once per page load and person.
const NATIVE = typeof window.DZAndroid === "object" && window.DZAndroid !== null;
function nativeCall(fn, fallback, ...args) {
  try { const r = window.DZAndroid[fn](...args); return r === undefined ? fallback : r; } catch { return fallback; }
}
let nativeTried = null;
async function nativeLink() {
  if (!NATIVE || !S.device || !S.me || nativeTried === S.me.id) return;
  if (nativeCall("linkedMember", "") === S.me.id) return;
  nativeTried = S.me.id;
  const { data, error } = await sb.rpc("dz_alarm_link");
  if (error || !data) return toast("Nie udało się połączyć powiadomień: " + (error ? errMsg(error) : "spróbuj później") + ".");
  nativeCall("link", null, data, S.me.id, S.me.name);
}

// Night mode: the app stays open on the charger with a dark clock and rings at the exact time, even on silent
const nextAlarm = () => {
  if (!S.me) return null;
  const now = new Date(), cur = now.getHours() * 60 + now.getMinutes();
  let best = null;
  for (const a of S.alarms.filter((x) => x.member_id === S.me.id && x.enabled && !isMsg(x))) for (let i = 0; i < 8; i++) {
    const dow = (now.getDay() + i) % 7;
    if (!a.days.includes(dow) || (i === 0 && (toMin(a.at) <= cur || a.dismissed_day === today()))) continue;
    const mins = i * 1440 + toMin(a.at) - cur;
    if (!best || mins < best.mins) best = { a, mins, i };
    break;
  }
  return best;
};
const NIGHT = { on: false, lock: null, timer: null };
async function nightOn() {
  NIGHT.on = true;
  Ring.arm();
  $("night").hidden = false;
  document.documentElement.classList.add("ringing");
  renderNight();
  clearInterval(NIGHT.timer); NIGHT.timer = setInterval(renderNight, 15000);
  document.documentElement.requestFullscreen?.().catch(() => {});
  try { NIGHT.lock = await navigator.wakeLock?.request("screen"); } catch {}
}
function nightOff() {
  NIGHT.on = false; clearInterval(NIGHT.timer);
  Ring.disarm();
  try { NIGHT.lock?.release(); } catch {} NIGHT.lock = null;
  $("night").hidden = true;
  if (!AL.alarm) document.documentElement.classList.remove("ringing");
  try { if (document.fullscreenElement) document.exitFullscreen(); } catch {}
}
function renderNight() {
  if (!NIGHT.on) return;
  $("nt-clock").textContent = hm(Date.now());
  const n = nextAlarm();
  $("nt-next").textContent = n ? "Budzik: " + (n.i === 0 ? "dziś" : n.i === 1 ? "jutro" : WD[(new Date().getDay() + n.i) % 7]) + " o " + t5(n.a.at) : "Brak włączonego budzika.";
}
$("nt-off").onclick = nightOff;
// The wake lock drops when the page is hidden; take it again when the child comes back
document.addEventListener("visibilitychange", async () => { if (NIGHT.on && !document.hidden) { try { NIGHT.lock = await navigator.wakeLock?.request("screen"); } catch {} } });

const AL = { alarm: null, busy: false, lock: null };
async function checkAlarm() {
  const a = S.me && S.alarms.find((x) => x.member_id === S.me.id && ringingNow(x));
  if (!a) { if (AL.alarm && !AL.busy) closeAlarm(); return; }
  if (AL.alarm?.id === a.id) return;
  AL.alarm = a;
  $("al-time").textContent = t5(a.at);
  $("al-head").textContent = a.message ? (a.sent_by ? "📢 " + memberName(a.sent_by) + " pisze:" : "📢 Wiadomość od rodzica") : "Pobudka, " + S.me.name + "!";
  $("al-text").textContent = a.message || "";
  $("al-text").hidden = !a.message;
  $("alarm").hidden = false;
  document.documentElement.classList.add("ringing");
  Ring.start();
  try { AL.lock = await navigator.wakeLock?.request("screen"); } catch {}
  showChallenge(await alarmRpc("dz_alarm_challenge", { p_alarm: a.id }));
}
async function alarmRpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) { $("al-msg").textContent = "Brak połączenia. Sprawdź internet i spróbuj jeszcze raz."; return null; }
  return data;
}
function showChallenge(c, msg = "") {
  if (!c) return;
  if (!c.ringing) { finishAlarm(c.done); return; }
  const code = c.kind === "code";
  const what = AL.alarm?.message ? "alarm" : "budzik";
  $("al-sub").textContent = code ? "Przepisz kod, żeby wyłączyć " + what + "." : "Rozwiąż zadania, żeby wyłączyć " + what + ".";
  $("al-dots").replaceChildren(...Array.from({ length: c.total }, (_, i) => el("i", { class: i < c.solved ? "on" : "" })));
  $("al-progress").textContent = (code ? "Kod " : "Zadanie ") + (c.solved + 1) + " z " + c.total;
  $("al-q").replaceChildren(code ? el("span", { class: "al-code" }, c.q.replace(/(.{3})(?=.)/g, "$1 ")) : el("span", {}, c.q + " = ?"));
  const inp = $("al-input");
  inp.value = "";
  inp.setAttribute("inputmode", code ? "text" : "numeric");
  inp.setAttribute("autocapitalize", code ? "characters" : "off");
  inp.placeholder = code ? "Wpisz kod" : "Wynik";
  $("al-msg").textContent = msg;
  inp.focus();
}
$("al-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  Ring.start();
  const v = $("al-input").value.trim();
  if (!v || !AL.alarm || AL.busy) { $("al-input").focus(); return; }
  AL.busy = true; $("al-ok").disabled = true;
  const r = await alarmRpc("dz_alarm_answer", { p_alarm: AL.alarm.id, p_answer: v });
  AL.busy = false; $("al-ok").disabled = false;
  if (!r) return;
  const card = $("alarm").querySelector(".alarm-card");
  if (r.correct === false) { card.classList.remove("shake"); void card.offsetWidth; card.classList.add("shake"); }
  showChallenge(r, r.correct ? "Dobrze! Następne." : "Nie tym razem. Masz nowe zadanie.");
});
// Any tap on the ringing screen turns the sound on (browsers block sound until the first tap)
$("alarm").addEventListener("pointerdown", () => Ring.start());
function closeAlarm() {
  Ring.stop();
  try { AL.lock?.release(); } catch {}
  AL.alarm = null; AL.lock = null;
  $("alarm").hidden = true;
  document.documentElement.classList.remove("ringing");
}
async function finishAlarm(solved) {
  const a = AL.alarm;
  closeAlarm();
  if (!a) return;
  const mine = S.alarms.find((x) => x.id === a.id);
  if (mine) { mine.dismissed_day = today(); mine.dismissed_at = new Date().toISOString(); }
  if (NIGHT.on && !a.message) nightOff();
  if (solved) a.message ? cheerMsg(a) : morning();
  render();
}
function morning() {
  const box = $("cheer");
  box.replaceChildren(el("div", { class: "card" },
    el("div", { class: "big", "aria-hidden": "true" }, "☀️"),
    el("div", { class: "praise" }, "Dzień dobry, " + (S.me?.name || "") + "!"),
    el("div", { class: "count" }, "Budzik wyłączony. Wstajemy!")));
  box.hidden = false;
  clearTimeout(cheer.t);
  cheer.t = setTimeout(() => (box.hidden = true), 4000);
}
function cheerMsg(a) {
  const box = $("cheer");
  box.replaceChildren(el("div", { class: "card" },
    el("div", { class: "big", "aria-hidden": "true" }, "👍"),
    el("div", { class: "praise" }, "Alarm wyłączony"),
    el("div", { class: "count msg-text" }, a.message)));
  box.hidden = false;
  clearTimeout(cheer.t);
  cheer.t = setTimeout(() => (box.hidden = true), 6000);
}
setInterval(() => { if (!document.hidden) checkAlarm(); }, 10000);

// ---------- school dziennik (eduVULCAN) ----------
async function dziennik(action, extra = {}) {
  const { data, error } = await sb.functions.invoke("dz-dziennik", { body: { action, ...extra } });
  if (error) {
    let msg = errMsg(error);
    try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch {}
    throw new Error(msg);
  }
  return data;
}
let schoolBusy = false;
async function schoolDo(action, extra, okMsg) {
  if (schoolBusy) return;
  schoolBusy = true; renderSchool();
  try {
    S.school = await dziennik(action, extra);
    await loadAll();
    const r = S.school.result;
    if (S.school.last_error) toast(S.school.last_error);
    else if (okMsg) toast(okMsg + (r ? " Nowe karty: " + r.added + "." : ""));
  } catch (e) { toast(errMsg(e)); }
  schoolBusy = false; render();
}
let schoolAsked = false;
function renderSchool() {
  const box = $("school");
  if (!S.school) {
    if (!schoolAsked) { schoolAsked = true; dziennik("status").then((d) => { S.school = d; render(); }).catch((e) => { box.replaceChildren(el("p", { class: "err" }, "Nie mogę sprawdzić połączenia z dziennikiem: " + errMsg(e))); }); }
    return;
  }
  box.replaceChildren();
  if (schoolBusy) { box.append(el("p", { class: "muted small" }, "Łączę się z eduVULCAN…")); return; }
  if (!S.school.linked) {
    box.append(
      el("p", { class: "muted small" }, "Zadania domowe i sprawdziany z najbliższych 2 tygodni same pojawią się jako karty dziecka. Dziecko widzi kartę 3 dni wcześniej, przypomnienie o 16:00 przychodzi przez 2 dni przed terminem. Nie podajesz hasła: aplikacja dopisuje się w eduVULCAN jako kolejny telefon."),
      el("ol", {},
        el("li", {}, "Najprościej na komputerze: otwórz tę aplikację w przeglądarce, dołącz kodem rodziny i wybierz siebie."),
        el("li", {}, "W drugiej karcie zaloguj się na eduvulcan.pl kontem rodzica."),
        el("li", {}, "W tej samej karcie wejdź na ", el("code", {}, "eduvulcan.pl/api/ap"), "."),
        el("li", {}, "Naciśnij Ctrl+U (źródło strony), potem Ctrl+A i Ctrl+C."),
        el("li", {}, "Wróć tutaj, wklej poniżej (Ctrl+V) i stuknij „Połącz”. Zrób to od razu, te dane ważne są krótko.")),
      el("p", { class: "muted small" }, "Na Androidzie w Chrome możesz też wpisać w pasek adresu ", el("code", {}, "view-source:https://eduvulcan.pl/api/ap"), ", zaznaczyć wszystko i skopiować."));
    // Kept across re-renders so a live refresh does not wipe the pasted text
    const ta = (renderSchool.ta ??= el("textarea", { rows: "3", placeholder: "Wklej tu skopiowaną stronę", "aria-label": "Dane z eduvulcan.pl/api/ap", spellcheck: "false" }));
    box.append(ta, el("div", { class: "acts" }, el("button", { class: "primary", onclick: () => {
      if (!ta.value.trim()) { ta.focus(); return; }
      const ap = ta.value; ta.value = "";
      schoolDo("link", { ap }, "Dziennik połączony.");
    } }, "Połącz")));
    return;
  }
  const accs = S.school.accounts || [];
  for (const a of accs) {
    const sel = el("select", { "aria-label": "Czyje karty dla: " + a.name });
    sel.append(el("option", { value: "" }, "— nie pobieraj —"));
    for (const m of S.members) sel.append(el("option", { value: m.id }, m.name));
    sel.value = a.member_id || "";
    sel.onchange = () => schoolDo("map", { pupil_id: a.pupil_id, member_id: sel.value || null }, sel.value ? "Karty trafią do: " + memberName(sel.value) + "." : "Nie pobieram już dla: " + a.name + ".");
    box.append(el("label", {}, a.name + (a.class ? " · klasa " + a.class : "") + " → karty dla", sel));
  }
  if (accs.length && !accs.some((a) => a.member_id)) box.append(el("p", { class: "note" }, "Wybierz, komu dawać karty, wtedy zacznę pobierać."));
  if (S.school.last_error) box.append(el("p", { class: "err" }, S.school.last_error));
  box.append(el("p", { class: "muted small" }, S.school.last_sync_at ? "Ostatnio pobrane: " + dayLabel(dayOf(new Date(S.school.last_sync_at))) + " " + hm(Date.parse(S.school.last_sync_at)) + ". Pobieram sam 3 razy dziennie." : "Jeszcze nic nie pobrano."));
  box.append(el("div", { class: "acts" },
    el("button", { class: "primary", onclick: () => schoolDo("sync", {}, "Pobrane.") }, "Pobierz teraz"),
    el("button", { class: "ghost", onclick: () => { if (confirmTwice("school-unlink", "Stuknij „Odłącz” jeszcze raz. Usunę też niezrobione karty z dziennika.")) schoolDo("unlink", {}, "Dziennik odłączony."); } }, "Odłącz dziennik")));
}

// ---------- sprawdzian próbny (dz-sprawdzian): AI questions from a topic or a dziennik entry, preview and PDF ----------
const TEST_KEY = "dz-sprawdzian";
let lastTest = (() => { try { return JSON.parse(localStorage.getItem(TEST_KEY) || "null"); } catch { return null; } })();
let testBusy = false, gradeAuto = true;
const isExam = (t) => /^(sprawdzian|kartkówka|test|praca klasowa)/i.test(t.title || "");
const diaryOf = (mid) => S.tasks.filter((t) => t.source === "eduvulcan" && t.member_id === mid && (!t.due_date || t.due_date >= today()))
  .sort((a, b) => (isExam(b) - isExam(a)) || (a.due_date || "").localeCompare(b.due_date || ""));
const subjectOf = (t) => (String(t.title).split(/:\s*/)[1] || "").trim();
function renderTestForm() {
  const sel = $("q-member"), keep = sel.value;
  const kids = S.members.filter((m) => m.role === "child");
  sel.replaceChildren(...(kids.length ? kids : S.members).map((m) => el("option", { value: m.id }, m.name)));
  if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
  // Class from the dziennik link (eduVULCAN "ClassDisplay"), only while the parent has not typed one
  const acc = (S.school?.accounts || []).find((a) => a.member_id === sel.value);
  if (gradeAuto) $("q-grade").value = acc?.class || "";
  const dsel = $("q-diary"), dkeep = dsel.value, items = diaryOf(sel.value);
  dsel.replaceChildren(...items.map((t) => el("option", { value: t.id }, (t.due_date ? dayLabel(t.due_date) + ": " : "") + t.title + (t.details ? " · " + t.details.slice(0, 50) : ""))));
  if (!items.length) dsel.append(el("option", { value: "" }, "Brak wpisów z dziennika na najbliższe dni"));
  if (dkeep && items.some((t) => t.id === dkeep)) dsel.value = dkeep;
  testSrc();
}
function testSrc() {
  const diary = $("q-src").value === "diary";
  $("q-diary-l").hidden = !diary;
  const t = diary ? S.tasks.find((x) => x.id === $("q-diary").value) : null;
  const note = $("q-diary-note");
  note.hidden = !diary;
  if (diary) note.textContent = !t ? "Dla tego dziecka nie ma teraz wpisów z dziennika. Połącz dziennik niżej albo wpisz temat sam."
    : t.details ? "Nauczyciel napisał: „" + t.details + "”. Jeśli to nie jest temat (np. prośba o przybory), dopisz temat poniżej."
    : "Nauczyciel nie podał tematu. Wpisz go poniżej, bez tego nie przygotuję pytań.";
  if (t && !$("q-subject").dataset.typed) $("q-subject").value = subjectOf(t);
  $("q-topic-label").textContent = diary ? "Temat lub zakres (dopisz, jeśli wiesz)" : "Temat lekcji";
}
$("q-member").onchange = () => { gradeAuto = true; renderTestForm(); };
$("q-grade").oninput = () => { gradeAuto = false; };
$("q-subject").oninput = (e) => { e.target.dataset.typed = e.target.value ? "1" : ""; };
$("q-src").onchange = testSrc;
$("q-diary").onchange = () => { delete $("q-subject").dataset.typed; testSrc(); };
$("test-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (testBusy) return;
  const diary = $("q-src").value === "diary", task_id = diary ? $("q-diary").value : null;
  const topic = $("q-topic").value.trim();
  const types = [...$("q-types").querySelectorAll("input:checked")].map((i) => i.value);
  if (!types.length) { toast("Zaznacz co najmniej jeden rodzaj pytań."); return; }
  if (!topic && !task_id) { toast(diary ? "Wybierz wpis z dziennika albo wpisz temat." : "Wpisz temat lekcji."); $("q-topic").focus(); return; }
  testBusy = true; $("q-go").disabled = true; $("q-go").textContent = "Przygotowuję… (zwykle do minuty)";
  const body = { task_id, topic, subject: $("q-subject").value.trim(), grade: $("q-grade").value.trim(), count: Number($("q-count").value), level: $("q-level").value, types };
  const { data, error } = await sb.functions.invoke("dz-sprawdzian", { body });
  testBusy = false; $("q-go").disabled = false; $("q-go").textContent = "Przygotuj sprawdzian";
  if (error) { let msg = errMsg(error); try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch {} toast(msg, 7000); return; }
  lastTest = { ...data.test, for: memberName($("q-member").value), made: today() };
  try { localStorage.setItem(TEST_KEY, JSON.stringify(lastTest)); } catch {}
  renderTest(true);
});

const LETTERS = ["A", "B", "C", "D"];
const totalPts = (t) => t.questions.reduce((s, q) => s + (q.points || 1), 0);
const answerText = (q) => q.type === "abcd" ? q.answer + ". " + (q.options[LETTERS.indexOf(q.answer.trim())] || "") : q.answer;
function renderTest(scroll = false) {
  const box = $("q-out");
  box.hidden = !lastTest; box.replaceChildren();
  if (!lastTest) return;
  const t = lastTest, show = !!renderTest.show;
  box.append(el("h3", {}, t.title), el("p", { class: "muted small" }, [t.for, t.subject, t.grade ? "klasa " + t.grade : null, t.questions.length + " pytań", totalPts(t) + " pkt"].filter(Boolean).join(" · ")));
  if (t.notes) box.append(el("p", { class: "note" }, "Uwagi: " + t.notes));
  if (!t.questions.length) return;
  const ol = el("ol", { class: "test-q" });
  for (const q of t.questions) {
    const li = el("li", {}, el("p", {}, q.text, el("span", { class: "muted small" }, "  (" + (q.points || 1) + " pkt)")));
    if (q.type === "abcd") li.append(el("ol", { class: "test-opts", type: "A" }, ...q.options.map((o) => el("li", {}, o))));
    if (q.type === "prawda_falsz") li.append(el("p", { class: "muted small" }, "Prawda / Fałsz"));
    if (show) li.append(el("p", { class: "test-a" }, "✓ " + answerText(q)), el("p", { class: "muted small" }, q.explanation));
    ol.append(li);
  }
  box.append(
    el("div", { class: "inline" },
      el("button", { type: "button", class: "primary", onclick: () => testPdf(false) }, "📄 Pobierz PDF: arkusz ucznia"),
      el("button", { type: "button", onclick: () => testPdf(true) }, "🔑 Pobierz PDF: klucz odpowiedzi")),
    el("label", { class: "day-chip" }, el("input", { type: "checkbox", checked: show, onchange: (e) => { renderTest.show = e.target.checked; renderTest(); } }), el("span", {}, "Pokaż odpowiedzi")),
    ol,
    el("div", { class: "inline" }, el("button", { type: "button", class: "ghost", onclick: () => { lastTest = null; try { localStorage.removeItem(TEST_KEY); } catch {} renderTest(); } }, "Usuń ten sprawdzian")));
  if (scroll) box.scrollIntoView({ behavior: "smooth", block: "start" });
}

// pdfmake (with Roboto, which has Polish letters) loads only when a PDF is asked for
const PDFMAKE = "https://cdn.jsdelivr.net/npm/pdfmake@0.2.20/build/";
let pdfLoading = null;
function loadPdfMake() {
  const add = (src) => new Promise((ok, bad) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => bad(new Error("Nie mogę pobrać narzędzia do PDF. Sprawdź internet.")); document.head.append(s); });
  return (pdfLoading ??= add(PDFMAKE + "pdfmake.min.js").then(() => add(PDFMAKE + "vfs_fonts.js")).catch((e) => { pdfLoading = null; throw e; }));
}
const slug = (s) => (s || "sprawdzian").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
function testDoc(t, key) {
  const lines = (n) => ({ canvas: Array.from({ length: n }, (_, i) => ({ type: "line", x1: 0, y1: 22 * (i + 1), x2: 500, y2: 22 * (i + 1), lineWidth: 0.5, lineColor: "#999" })), margin: [0, 0, 0, 8] });
  const meta = [t.subject, t.grade ? "klasa " + t.grade : null].filter(Boolean).join(" · ");
  const content = [{ text: t.title + (key ? ": klucz odpowiedzi" : ""), style: "h1" }];
  if (meta) content.push({ text: meta, color: "#555", margin: [0, 0, 0, 8] });
  if (!key) content.push({ text: "Imię i nazwisko: ______________________________     Data: ____________", margin: [0, 6, 0, 10] },
    { text: t.instructions, italics: true, margin: [0, 0, 0, 12] });
  t.questions.forEach((q, i) => {
    const part = []; // one question never splits across pages
    const pts = { text: "  (" + (q.points || 1) + " pkt)", color: "#666", fontSize: 10 };
    part.push({ text: [{ text: i + 1 + ". ", bold: true }, q.text, pts], margin: [0, 8, 0, 4] });
    if (key) {
      part.push({ text: [{ text: "Odpowiedź: ", bold: true }, answerText(q)], margin: [14, 0, 0, 2] });
      if (q.explanation) part.push({ text: q.explanation, color: "#444", fontSize: 10, margin: [14, 0, 0, 4] });
    } else if (q.type === "abcd") part.push({ ul: q.options.map((o, j) => LETTERS[j] + ".  " + o), type: "none", margin: [14, 0, 0, 4] });
    else if (q.type === "prawda_falsz") part.push({ text: "Zakreśl:   Prawda   /   Fałsz", margin: [14, 0, 0, 4] });
    else if (q.type === "otwarte") part.push(lines((q.points || 1) >= 2 ? 5 : 3));
    content.push({ stack: part, unbreakable: true });
  });
  content.push({ text: key ? "Razem: " + totalPts(t) + " pkt" : "Punkty: ______ / " + totalPts(t), bold: true, margin: [0, 16, 0, 0] });
  if (key && t.notes) content.push({ text: "Uwagi: " + t.notes, color: "#444", fontSize: 10, margin: [0, 10, 0, 0] });
  return {
    info: { title: t.title + (key ? " (klucz)" : "") }, pageSize: "A4", pageMargins: [48, 48, 48, 48], content,
    defaultStyle: { font: "Roboto", fontSize: 12, lineHeight: 1.2 }, styles: { h1: { fontSize: 17, bold: true, margin: [0, 0, 0, 4] } },
    footer: (p, n) => ({ text: p + " / " + n, alignment: "center", fontSize: 9, color: "#888", margin: [0, 16, 0, 0] }),
  };
}
async function testPdf(key) {
  if (!lastTest) return;
  try { await loadPdfMake(); } catch (e) { toast(errMsg(e)); return; }
  const name = slug("sprawdzian " + (lastTest.subject || "") + " " + (lastTest.made || today())) + (key ? "-klucz" : "-arkusz") + ".pdf";
  const pdf = window.pdfMake.createPdf(testDoc(lastTest, key));
  // The Android app's WebView cannot save a blob download, so it gets the file through its bridge
  if (window.DZAndroid) {
    if (typeof window.DZAndroid.savePdf !== "function") { toast("Ta wersja aplikacji nie zapisze PDF. Zaktualizuj ją (⚙ Ustawienia) albo otwórz Domowe Zadania w przeglądarce.", 7000); return; }
    pdf.getBase64((b64) => window.DZAndroid.savePdf(name, b64));
    return;
  }
  pdf.download(name);
}
renderTest();

const pending = new Set();
function confirmTwice(key, msg) { if (pending.has(key)) { pending.delete(key); return true; } pending.add(key); toast(msg); setTimeout(() => pending.delete(key), 4000); return false; }
async function removeTask(t) {
  if (!confirmTwice(t.id, "Stuknij „Usuń” jeszcze raz, aby usunąć „" + t.title + "”.")) return;
  const { error } = await sb.from("dz_tasks").delete().eq("id", t.id);
  if (error) toast(errMsg(error)); else { S.tasks = S.tasks.filter((x) => x.id !== t.id); render(); toast("Usunięto."); }
}
async function removeMember(m) {
  if (!confirmTwice(m.id, "Stuknij „Usuń” jeszcze raz. Usunę też zadania osoby " + m.name + ".")) return;
  const { error } = await sb.from("dz_members").delete().eq("id", m.id);
  if (error) toast(errMsg(error)); else { await loadAll(); render(); }
}

async function setRole(m, role) {
  const { error } = await sb.from("dz_members").update({ role }).eq("id", m.id);
  if (error) { toast(errMsg(error)); return; }
  await loadAll(); render();
  toast(role === "parent" ? m.name + " jest teraz rodzicem." : m.name + " wykonuje teraz zadania.");
}

async function bumpTally(delta) {
  const d = today(); const n = Math.max(0, (S.tally[d] || 0) + delta);
  S.tally[d] = n; render();
  const { error } = await sb.from("dz_tally").upsert({ family_id: S.family.id, day: d, count: n });
  if (error) toast("Nie udało się zapisać licznika.");
}
$("t-plus").onclick = () => bumpTally(1);
$("t-minus").onclick = () => bumpTally(-1);

$("m-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("m-name").value.trim(); if (!name) return;
  const { error } = await sb.from("dz_members").insert({ family_id: S.family.id, name, role: $("m-role").value });
  if (error) { toast(errMsg(error)); return; }
  $("m-name").value = ""; await loadAll(); render();
});

{ const box = $("f-days");
  for (const [d, n] of [[1, "pn"], [2, "wt"], [3, "śr"], [4, "cz"], [5, "pt"], [6, "sb"], [0, "nd"]]) box.append(el("label", { class: "day-chip" }, el("input", { type: "checkbox", value: d, checked: d >= 1 && d <= 5 }), el("span", {}, n)));
  const sync = () => { box.hidden = $("f-freq").value !== "days"; };
  $("f-freq").addEventListener("change", sync); sync(); }
$("add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = $("f-title").value.trim(), who = $("f-member").value;
  if (!title || !who) { toast("Wpisz polecenie i wybierz osobę."); return; }
  const ids = who === ALL_KIDS ? childIds() : [who];
  if (!ids.length) { toast("Wybierz osobę."); return; }
  const steps = $("f-steps").value.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 8);
  const freq = $("f-freq").value;
  const days = freq === "days" ? [...$("f-days").querySelectorAll("input:checked")].map((i) => Number(i.value)) : null;
  if (freq === "days" && !days.length) { toast("Zaznacz co najmniej jeden dzień."); return; }
  const base = { family_id: S.family.id, title, steps, due: $("f-due").value || null, remind_at: $("f-remind").value || null, repeat: freq === "once" ? "once" : "daily", days: days && days.length < 7 ? days : null, status: "todo", status_day: today() };
  const { error } = await sb.from("dz_tasks").insert(ids.map((member_id) => ({ ...base, member_id })));
  if (error) { toast(errMsg(error)); return; }
  $("f-title").value = ""; $("f-steps").value = "";
  await loadAll(); render(); toast("Dodano zadanie dla: " + namesList(ids) + (base.days ? " (" + daysLabel(base.days) + ")" : "") + ".");
});

// ---------- settings & push ----------
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
function renderSettings() {
  if (NATIVE) {
    // Android app: notifications are native (no Web Push); the phone's settings screen is in the app itself
    $("notif-state").textContent = nativeCall("notifOk", true) ? "Powiadomienia obsługuje aplikacja na Androida." : "Telefon blokuje część powiadomień. Otwórz ustawienia telefonu poniżej.";
    $("notif-on").hidden = false;
    $("notif-on").textContent = "⚙️ Ustawienia telefonu (Xiaomi, bateria, budzik)";
    $("notif-test").hidden = true;
    $("ios-hint").hidden = true;
  } else {
    const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    const perm = supported ? Notification.permission : "unsupported";
    $("notif-state").textContent = !supported ? (isIOS && !standalone ? "Najpierw dodaj aplikację do ekranu początkowego." : "Ta przeglądarka nie obsługuje powiadomień push.")
      : perm === "granted" ? "Powiadomienia są włączone na tym telefonie." : perm === "denied" ? "Powiadomienia są zablokowane w ustawieniach przeglądarki lub telefonu." : "Powiadomienia są wyłączone.";
    $("notif-on").hidden = !supported || perm === "denied";
    $("notif-on").textContent = perm === "granted" ? "Odśwież rejestrację powiadomień" : "Włącz powiadomienia";
    $("notif-test").hidden = perm !== "granted";
    $("ios-hint").hidden = !(isIOS && !standalone);
  }
  // In Chrome on Android: the native app, which Xiaomi phones do not put to sleep like Chrome
  $("android-app").hidden = NATIVE || !/Android/i.test(navigator.userAgent);
  $("invite-panel").hidden = !S.isParent;
  if (S.isParent && S.family) {
    $("invite-code").textContent = S.family.invite_code;
    $("invite-link").textContent = inviteLink();
  }
  $("me-line").textContent = "Ten telefon należy do: " + (S.me ? S.me.name : "—");
  $("switch-member").textContent = S.isParent ? "Zmień osobę na tym telefonie" : "Zmień osobę (rodzic)";
  renderSkins();
}
// ---------- skins: each member picks a look, remembered per person on this device ----------
const SKINS = [
  { id: "morski", name: "Morski", sw: ["#0E6B66", "#EEF3F4"] },
  { id: "cieply", name: "Ciepły poranek", sw: ["#C2532E", "#F8F1E7"] },
  { id: "nocny", name: "Nocny granat", sw: ["#C8F25A", "#0C0F22"] },
  { id: "klocki", name: "Kolorowe klocki", sw: ["#FF5C8A", "#FFD23F"] },
  { id: "piksele", name: "Pikselowy świat", sw: ["#5DB548", "#8B5A2B"] },
  { id: "plac", name: "Klockowy plac", sw: ["#00A2FF", "#FF4D4D"] },
  { id: "kotek", name: "Pastelowy kotek", sw: ["#FFB7CC", "#B79CE0"] },
  { id: "ninja", name: "Wojownik ninja", sw: ["#E1261C", "#141414"] },
];
const DARK = ["nocny", "ninja"];
const skinKey = () => "dz-skin-" + (S.me ? S.me.id : "none");
function skinOf() {
  let k = null;
  try { k = localStorage.getItem(skinKey()); } catch {}
  return SKINS.some((x) => x.id === k) ? k : S.me && !S.isParent ? "klocki" : "morski";
}
function applySkin() {
  const k = skinOf(), link = $("skin-css"), root = document.documentElement;
  const href = k === "morski" ? "" : "themes/" + k + ".css";
  if (link.getAttribute("href") !== href) { if (href) link.setAttribute("href", href); else link.removeAttribute("href"); }
  if (k === "morski") delete root.dataset.theme; else root.dataset.theme = DARK.includes(k) ? "dark" : "light";
  try { localStorage.setItem("dz-skin", k); } catch {}
}
function renderSkins() {
  const box = $("skins"); box.replaceChildren();
  const cur = skinOf();
  for (const x of SKINS) box.append(el("button", { class: "chip skin", "aria-pressed": String(x.id === cur), onclick: () => {
    try { localStorage.setItem(skinKey(), x.id); } catch {}
    applySkin(); renderSkins();
  } }, el("i", { style: "background:linear-gradient(135deg," + x.sw[0] + " 50%," + x.sw[1] + " 50%)" }), x.name));
}
const inviteLink = () => location.origin + location.pathname + "?kod=" + S.family.invite_code;
$("invite-copy").onclick = async () => { try { await navigator.clipboard.writeText(inviteLink()); toast("Skopiowano link."); } catch { toast("Skopiuj link ręcznie."); } };
// Only a parent may change who uses this phone: a child's phone asks for the family code, which only parents can see
const switchMember = () => { S.me = null; S.isParent = false; render(); };
$("switch-member").onclick = () => {
  if (S.isParent) return switchMember();
  $("switch-lock").hidden = false; $("switch-hint").hidden = false; $("switch-code").focus();
};
$("switch-lock").addEventListener("submit", (e) => {
  e.preventDefault();
  const ok = S.family && $("switch-code").value.trim().toUpperCase() === String(S.family.invite_code).toUpperCase();
  $("switch-code").value = "";
  if (!ok) { toast("To nie jest kod rodziny. Poproś rodzica."); return; }
  $("switch-lock").hidden = true; $("switch-hint").hidden = true;
  switchMember();
});

function b64urlToUint8(s) { const p = "=".repeat((4 - (s.length % 4)) % 4); const b = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(b, (c) => c.charCodeAt(0)); }
// Subscribes (if needed) and stores this phone's push address on the server
async function savePushSub() {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const { data: key, error: keyErr } = await sb.rpc("dz_vapid_public");
    if (keyErr || !key) throw new Error("serwer powiadomień nie jest jeszcze gotowy");
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToUint8(key) });
  }
  const j = sub.toJSON();
  const { error } = await sb.from("dz_push_subs").upsert({ endpoint: j.endpoint, user_id: S.uid, family_id: S.family.id, p256dh: j.keys.p256dh, auth: j.keys.auth });
  if (error) throw error;
}
// On every start, quietly: the browser can change the push address, and the server drops one that stopped working.
// Without this the phone would stop getting reminders until someone tapped "Odśwież rejestrację powiadomień".
async function syncPush() {
  try {
    if (!S.device || !S.family || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window) || Notification.permission !== "granted") return;
    await savePushSub();
  } catch { /* silent: Settings still has the button and shows errors */ }
}
async function enablePush() {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { toast("Bez zgody na powiadomienia przypomnienia przyjdą tylko przy otwartej aplikacji."); render(); return; }
    await savePushSub();
    toast("Powiadomienia włączone.");
  } catch (e) { toast("Nie udało się włączyć powiadomień: " + errMsg(e)); }
  render();
}
$("notif-on").onclick = () => (NATIVE ? nativeCall("openSetup") : enablePush());
$("android-app").onclick = linkAndroid;
// Local test: shows the same kind of pop-up a reminder does, so the family can check sound and banner settings
$("notif-test").onclick = async () => {
  if (!("Notification" in window) || Notification.permission !== "granted") { toast("Najpierw włącz powiadomienia."); return; }
  const reg = await navigator.serviceWorker.ready;
  // Through the worker, so it is exactly the notification a real reminder makes (sound, long vibration, buttons)
  (reg.active || navigator.serviceWorker.controller)?.postMessage({ type: "remind-test", delay: 0 });
  toast("Wysłane. Jeśli nie było dźwięku ani wibracji, sprawdź ustawienia powiadomień telefonu.");
};

// Actions from a tapped notification: ?task=<id>&a=done|snooze15 (snooze20 kept for notifications sent before the change)
async function handleUrlAction() {
  const p = new URLSearchParams(location.search);
  const code = p.get("kod"); if (code && !S.device) $("join-code").value = code;
  const id = p.get("task"), a = p.get("a"), call = p.get("call");
  // A call's notification: a button sends that answer at once, a tap on the notification just opens the app
  if (call && S.device && ["coming", "soon"].includes(a)) await answerCall(call, a);
  if (id && a && S.device) {
    const t = S.tasks.find((x) => x.id === id);
    if (t) {
      if (a === "done" && (await act(t, "done"))) cheer();
      const snoozeMin = { snooze15: 15, snooze20: 20 }[a];
      if (snoozeMin) { const ms = Date.now() + snoozeMin * 60000; if (await act(t, "snoozed", ms)) toast("OK, wrócę do Ciebie o " + hm(ms) + "."); }
    }
  }
  if (id || code || call) history.replaceState(null, "", location.pathname + location.hash);
}
navigator.serviceWorker?.addEventListener("message", async (e) => { if (e.data?.type === "open") { history.replaceState(null, "", e.data.url); await loadAll(); await handleUrlAction(); render(); } });

// ---------- boot ----------
(async () => {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  let { data: { session } } = await sb.auth.getSession();
  if (!session) {
    const { data, error } = await sb.auth.signInAnonymously();
    if (error) { status("Nie mogę się połączyć: " + errMsg(error)); return; }
    session = data.session;
  }
  S.uid = session.user.id;
  await loadAll();
  status(null);
  subscribe();
  await handleUrlAction();
  render();
  syncPush();
})();
