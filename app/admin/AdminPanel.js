"use client";

// מסך הניהול (/admin): כל הנרשמים והנתונים שלהם, פעולות על משתמשים, והגדרות האפליקציה.
// הכניסה עם אותו חשבון של האפליקציה. ההרשאה נבדקת בשרת (app/api/admin) מול טבלת admins.

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";

const ERRORS = {
  not_configured: "השרת עוד לא מחובר ל-Supabase (חסר SUPABASE_SECRET_KEY ב-Vercel).",
  schema_missing: "חסרות טבלאות הניהול במסד הנתונים. הריצו את supabase/schema.sql ב-SQL Editor של Supabase.",
  forbidden: "לחשבון הזה אין הרשאת מנהל.",
  unauthorized: "צריך להתחבר מחדש.",
  not_self: "אי אפשר לבצע את הפעולה הזו על החשבון שלך.",
  bad_value: "ערך לא תקין.",
};
const errText = (code) => ERRORS[code] || "משהו השתבש. נסו שוב.";

const QUIZ_LABELS = { type: "תחום", nets: "רשתות", style: "סגנון", aud: "קהל יעד" };
const fmtDate = (s) => (s ? new Date(s).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) : "—");
const daysAgo = (s) => (s ? (Date.now() - new Date(s).getTime()) / 86400000 : Infinity);
const show = (v) => (Array.isArray(v) ? v.join(", ") : String(v));

function csv(users) {
  const head = ["אימייל", "שם", "נרשם", "התחברות אחרונה", "אימייל אושר", "חסום", "מנהל", "יצירות", "פרופילים", "תחום", "סגנון", "קהל יעד", "רשתות"];
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = users.map((u) => {
    const q = u.profiles[0]?.quiz || {};
    return [u.email, u.name, fmtDate(u.created_at), fmtDate(u.last_sign_in_at), u.confirmed ? "כן" : "לא", u.banned ? "כן" : "לא", u.admin ? "כן" : "לא",
      u.credits ?? "", u.profiles.map((p) => p.name).join(" | "), q.type || "", q.style || "", q.aud || "", show(q.nets || "")].map(cell).join(",");
  });
  // BOM כדי שאקסל יקרא עברית נכון
  return "﻿" + [head.map(cell).join(","), ...rows].join("\n");
}

export default function AdminPanel() {
  const [session, setSession] = useState(null);
  const [ready, setReady] = useState(() => !supabase);
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [tab, setTab] = useState("users");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState(null);
  const [confirmDel, setConfirmDel] = useState(null);
  const [note, setNote] = useState("");
  const [login, setLogin] = useState({ mail: "", pass: "" });
  const [form, setForm] = useState(null); // ההגדרות בעריכה


  const flash = (m) => { setNote(m); setTimeout(() => setNote((x) => (x === m ? "" : x)), 3500); };

  const api = useCallback(async (method, body, token = session?.access_token) => {
    const res = await fetch("/api/admin", {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => null);
    const json = await res?.json().catch(() => ({}));
    if (!res) return { error: "network" };
    return res.ok ? json : { error: json?.error || "server_error" };
  }, [session]);

  const load = useCallback(async (token) => {
    setBusy("load");
    const res = await api("GET", null, token);
    setBusy("");
    if (res.error) { setErr(res.error); return; }
    setErr("");
    setData(res);
    setForm(res.settings);
  }, [api]);

  // החיבור הקיים נטען פעם אחת; כניסה חדשה טוענת את הנתונים מיד
  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data: d }) => {
      setSession(d.session);
      setReady(true);
      if (d.session) load(d.session.access_token);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === "SIGNED_IN" && s) load(s.access_token);
    });
    return () => sub.subscription.unsubscribe();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (body, ok) => {
    setBusy(body.action + body.userId);
    const res = await api("POST", body);
    setBusy("");
    if (res.error) return flash(errText(res.error));
    flash(ok);
    load();
  };

  const signIn = async (e) => {
    e.preventDefault();
    setBusy("login");
    const { error } = await supabase.auth.signInWithPassword({ email: login.mail.trim(), password: login.pass });
    setBusy("");
    setLogin((l) => ({ ...l, pass: "" }));
    if (error) flash(error.code === "email_not_confirmed" ? "האימייל עוד לא אושר." : "אימייל או סיסמה שגויים.");
  };
  const signOut = async () => { await supabase.auth.signOut(); setData(null); setErr(""); };

  const users = useMemo(() => data?.users || [], [data]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return users.filter((u) => {
      if (filter === "unconfirmed" && u.confirmed) return false;
      if (filter === "banned" && !u.banned) return false;
      if (filter === "admins" && !u.admin) return false;
      if (filter === "recent" && daysAgo(u.created_at) > 7) return false;
      if (!s) return true;
      return [u.email, u.name, ...u.profiles.map((p) => p.name), ...u.profiles.flatMap((p) => Object.values(p.quiz).map(show))]
        .some((x) => String(x || "").toLowerCase().includes(s));
    });
  }, [users, q, filter]);

  const stats = useMemo(() => ({
    total: users.length,
    week: users.filter((u) => daysAgo(u.created_at) <= 7).length,
    active: users.filter((u) => daysAgo(u.last_sign_in_at) <= 7).length,
    unconfirmed: users.filter((u) => !u.confirmed).length,
    profiles: users.reduce((a, u) => a + u.profiles.length, 0),
  }), [users]);

  const download = () => {
    const url = URL.createObjectURL(new Blob([csv(shown)], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `gilos-users-${new Date().toISOString().slice(0, 10)}.csv` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const saveSettings = async () => {
    const values = {
      member_credits: Number(form.member_credits),
      guest_credits: Number(form.guest_credits),
      signup_open: !!form.signup_open,
      announcement: String(form.announcement || "").trim(),
    };
    await act({ action: "settings", values }, "ההגדרות נשמרו");
  };

  /* ---------- מסכים ---------- */
  const shell = (children) => (
    <main className="admin" dir="rtl">
      <header className="admin-top">
        <div><span className="logo" style={{ fontSize: 20 }}>GILOS</span> <span className="muted">· ניהול</span></div>
        {session && <div className="row" style={{ gap: 8 }}>
          <span className="muted small ltr ellipsis" style={{ maxWidth: 200 }}>{session.user.email}</span>
          <button className="chip small" onClick={signOut}>התנתקות</button>
        </div>}
      </header>
      {children}
      {note && <div className="admin-note" role="status">{note}</div>}
    </main>
  );

  if (!ready) return shell(<p className="muted">טוען…</p>);
  if (!supabase) return shell(<div className="card">האפליקציה לא מחוברת ל-Supabase בסביבה הזו, אז אין נתונים לנהל.</div>);

  if (!session) return shell(
    <form className="card stack admin-login" onSubmit={signIn}>
      <h2 style={{ margin: 0 }}>כניסת מנהל</h2>
      <span className="muted small">נכנסים עם החשבון הרגיל של האפליקציה. רק חשבון שמוגדר כמנהל יראה נתונים.</span>
      <input type="email" dir="ltr" autoComplete="username" placeholder="אימייל" aria-label="אימייל" value={login.mail} onChange={(e) => setLogin({ ...login, mail: e.target.value })} />
      <input type="password" dir="ltr" autoComplete="current-password" placeholder="סיסמה" aria-label="סיסמה" value={login.pass} onChange={(e) => setLogin({ ...login, pass: e.target.value })} />
      <button className="btn btn-primary" disabled={busy === "login" || !login.mail || !login.pass}>{busy === "login" ? "מתחברים…" : "כניסה"}</button>
    </form>
  );

  if (err) return shell(
    <div className="card stack">
      <h3 style={{ margin: 0 }}>אין גישה לנתונים</h3>
      <span>{errText(err)}</span>
      {err === "forbidden" && <span className="muted small">כדי להפוך חשבון למנהל, מריצים פעם אחת ב-SQL Editor של Supabase את הפקודה שבסוף הקובץ supabase/schema.sql, עם האימייל של החשבון.</span>}
      <div className="row start"><button className="chip small" onClick={() => load()}>לנסות שוב</button></div>
    </div>
  );

  if (!data) return shell(<p className="muted">טוען נתונים…</p>);

  return shell(<>
    <div className="admin-stats">
      {[["נרשמים", stats.total], ["חדשים השבוע", stats.week], ["פעילים השבוע", stats.active], ["לא אישרו אימייל", stats.unconfirmed], ["פרופילים", stats.profiles]].map(([l, v]) => (
        <div key={l} className="card"><b>{v}</b><span className="muted small">{l}</span></div>
      ))}
    </div>

    <div className="seg admin-tabs">
      <button className={tab === "users" ? "on" : ""} onClick={() => setTab("users")}>נרשמים</button>
      <button className={tab === "settings" ? "on" : ""} onClick={() => setTab("settings")}>הגדרות האפליקציה</button>
    </div>

    {tab === "users" ? <>
      <div className="admin-tools">
        <input type="search" placeholder="חיפוש לפי אימייל, שם, תחום…" aria-label="חיפוש" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="סינון" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">כולם</option>
          <option value="recent">נרשמו השבוע</option>
          <option value="unconfirmed">לא אישרו אימייל</option>
          <option value="banned">חסומים</option>
          <option value="admins">מנהלים</option>
        </select>
        <button className="chip small" onClick={download} disabled={!shown.length}>⬇ ייצוא לאקסל (CSV)</button>
        <button className="chip small" onClick={() => load()} disabled={busy === "load"}>{busy === "load" ? "מרעננים…" : "↻ רענון"}</button>
      </div>
      <span className="muted small">{shown.length} מתוך {users.length}</span>

      <div className="admin-list">
        {shown.map((u) => {
          const me = u.id === data.me, isOpen = open === u.id;
          return (
            <div key={u.id} className={`card stack admin-user${u.banned ? " banned" : ""}`}>
              <div className="row" style={{ alignItems: "flex-start" }}>
                <button className="admin-who" onClick={() => setOpen(isOpen ? null : u.id)} aria-expanded={isOpen}>
                  <b className="ltr">{u.email}</b>
                  <span className="muted small">{u.name || "—"} · נרשם {fmtDate(u.created_at)} · התחברות אחרונה {fmtDate(u.last_sign_in_at)}</span>
                </button>
                <div className="admin-badges">
                  {me && <span className="badge" style={{ "--c": "var(--blue)" }}>את/ה</span>}
                  {u.admin && <span className="badge" style={{ "--c": "var(--yellow)" }}>מנהל</span>}
                  {!u.confirmed && <span className="badge" style={{ "--c": "#ff8a00" }}>לא אושר</span>}
                  {u.banned && <span className="badge" style={{ "--c": "var(--red)" }}>חסום</span>}
                </div>
              </div>

              <div className="admin-actions">
                <CreditBox key={`${u.id}-${u.credits}`} value={u.credits} busy={busy === "credits" + u.id}
                  onSave={(n) => act({ action: "credits", userId: u.id, credits: n }, "היצירות עודכנו")} />
                {!u.confirmed && <button className="chip small" disabled={!!busy} onClick={() => act({ action: "confirm", userId: u.id }, "האימייל סומן כמאושר")}>✓ אישור אימייל</button>}
                {!me && <button className="chip small" disabled={!!busy} onClick={() => act({ action: "ban", userId: u.id, banned: !u.banned }, u.banned ? "החסימה בוטלה" : "המשתמש נחסם")}>{u.banned ? "ביטול חסימה" : "חסימה"}</button>}
                {!me && <button className="chip small" disabled={!!busy} onClick={() => act({ action: "admin", userId: u.id, on: !u.admin }, u.admin ? "הוסר ממנהלים" : "נוסף למנהלים")}>{u.admin ? "הסרת מנהל" : "הפיכה למנהל"}</button>}
                {!me && (confirmDel === u.id
                  ? <button className="chip small danger" disabled={!!busy} onClick={() => { setConfirmDel(null); act({ action: "delete", userId: u.id }, "המשתמש נמחק"); }}>לחצו שוב למחיקה לצמיתות</button>
                  : <button className="chip small" disabled={!!busy} onClick={() => setConfirmDel(u.id)}>מחיקה</button>)}
              </div>

              {isOpen && (
                <div className="admin-profiles">
                  {u.profiles.length ? u.profiles.map((p) => (
                    <div key={p.id} className="admin-profile">
                      <b>{p.name}</b> <span className="muted small">· עודכן {fmtDate(p.updated_at)}</span>
                      <dl>
                        {Object.entries(p.quiz).map(([k, v]) => (<div key={k}><dt>{QUIZ_LABELS[k] || k}</dt><dd>{show(v)}</dd></div>))}
                        <div><dt>חשבונות מחוברים</dt><dd>{p.connected.length ? show(p.connected) : "—"}</dd></div>
                        <div><dt>פוסטים מתוזמנים</dt><dd>{p.queue}</dd></div>
                        <div><dt>גרסאות שמורות</dt><dd>{p.saved}</dd></div>
                      </dl>
                    </div>
                  )) : <span className="muted small">אין פרופילים</span>}
                  <span className="muted small ltr">ID: {u.id}</span>
                </div>
              )}
            </div>
          );
        })}
        {!shown.length && <div className="card muted">אין נרשמים שמתאימים לחיפוש.</div>}
      </div>
    </> : form && (
      <div className="card stack admin-settings">
        <label className="row"><span><b>יצירות למשתמש חדש</b><br /><span className="muted small">כמה יצירות מקבל מי שנרשם מעכשיו</span></span>
          <input type="number" min="0" max="10000" dir="ltr" value={form.member_credits} onChange={(e) => setForm({ ...form, member_credits: e.target.value })} /></label>
        <label className="row"><span><b>יצירות לאורח</b><br /><span className="muted small">ניסיון בלי הרשמה</span></span>
          <input type="number" min="0" max="100" dir="ltr" value={form.guest_credits} onChange={(e) => setForm({ ...form, guest_credits: e.target.value })} /></label>
        <div className="row"><span><b>הרשמה פתוחה</b><br /><span className="muted small">כשכבוי, האפליקציה לא מאפשרת להירשם</span></span>
          <button className={`switch${form.signup_open ? " on" : ""}`} role="switch" aria-checked={!!form.signup_open} aria-label="הרשמה פתוחה" onClick={() => setForm({ ...form, signup_open: !form.signup_open })} /></div>
        <label className="col" style={{ gap: 6 }}><span><b>הודעה לכל המשתמשים</b> <span className="muted small">· מוצגת במסך הבית. ריק = בלי הודעה</span></span>
          <textarea dir="auto" maxLength={300} style={{ height: 80 }} value={form.announcement || ""} onChange={(e) => setForm({ ...form, announcement: e.target.value })} placeholder="למשל: מבצע השקה — 10 יצירות במתנה לכל מי שנרשם השבוע" /></label>
        <button className="btn btn-primary" disabled={busy.startsWith("settings")} onClick={saveSettings}>{busy.startsWith("settings") ? "שומרים…" : "שמירת ההגדרות"}</button>
      </div>
    )}
  </>);
}

function CreditBox({ value, busy, onSave }) {
  const [v, setV] = useState(value ?? 0);
  const changed = String(v) !== String(value ?? 0);
  return (
    <span className="creditbox">
      <span className="small muted">יצירות</span>
      <input type="number" min="0" dir="ltr" aria-label="יצירות" value={v} onChange={(e) => setV(e.target.value)} />
      {changed && <button className="chip small" disabled={busy} onClick={() => onSave(Number(v))}>{busy ? "…" : "שמירה"}</button>}
    </span>
  );
}
