import { createClient } from "@supabase/supabase-js";

// מסך הניהול: רשימת הנרשמים, שינוי יצירות, חסימה, אישור אימייל, מחיקה, מנהלים והגדרות האפליקציה.
// רץ בשרת בלבד עם המפתח הסודי. כל בקשה נבדקת: הטוקן של המשתמש המחובר, ושהוא נמצא בטבלת admins.

const SETTINGS = {
  member_credits: (v) => Number.isInteger(v) && v >= 0 && v <= 10000,
  guest_credits: (v) => Number.isInteger(v) && v >= 0 && v <= 100,
  signup_open: (v) => typeof v === "boolean",
  announcement: (v) => typeof v === "string" && v.length <= 300,
};
const BAN_FOREVER = "876000h"; // 100 שנה

const fail = (error, status) => Response.json({ error }, { status });

async function gate(request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) return { res: fail("not_configured", 503) };
  const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return { res: fail("unauthorized", 401) };
  const db = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) return { res: fail("unauthorized", 401) };
  const { data: row, error: aErr } = await db.from("admins").select("user_id").eq("user_id", data.user.id).maybeSingle();
  if (aErr) return { res: fail(aErr.code === "42P01" || aErr.code === "PGRST205" ? "schema_missing" : "server_error", 500) };
  if (!row) return { res: fail("forbidden", 403) };
  return { db, me: data.user };
}

async function allUsers(db) {
  const users = [];
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    users.push(...data.users);
    if (data.users.length < 1000) break;
  }
  return users;
}

// סיכום קצר של הפרופיל (מה שהמשתמש ענה בשאלון), בלי כל לוח התוכן והמדיה
const quizOf = (d = {}) => {
  const q = d.quiz && typeof d.quiz === "object" ? d.quiz : {};
  const pick = Object.fromEntries(Object.entries(q).filter(([, v]) => v != null && v !== "" && !(Array.isArray(v) && !v.length)));
  return {
    quiz: pick,
    connected: Array.isArray(d.connected) ? d.connected : [],
    queue: Array.isArray(d.queue) ? d.queue.length : 0,
    saved: Array.isArray(d.saved) ? d.saved.length : 0,
  };
};

export async function GET(request) {
  const g = await gate(request);
  if (g.res) return g.res;
  const { db, me } = g;
  try {
    const [users, acc, profs, admins, settings] = await Promise.all([
      allUsers(db),
      db.from("accounts").select("user_id, credits, created_at"),
      db.from("profiles").select("id, user_id, name, data, created_at, updated_at"),
      db.from("admins").select("user_id"),
      db.from("app_settings").select("key, value, updated_at"),
    ]);
    for (const r of [acc, profs, admins, settings]) if (r.error) throw r.error;
    const credits = new Map(acc.data.map((a) => [a.user_id, a.credits]));
    const adminSet = new Set(admins.data.map((a) => a.user_id));
    const byUser = new Map();
    for (const p of profs.data) {
      if (!byUser.has(p.user_id)) byUser.set(p.user_id, []);
      byUser.get(p.user_id).push({ id: p.id, name: p.name, created_at: p.created_at, updated_at: p.updated_at, ...quizOf(p.data) });
    }
    const now = Date.now();
    const list = users.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.user_metadata?.name || "",
      created_at: u.created_at,
      last_sign_in_at: u.last_sign_in_at || null,
      confirmed: !!u.email_confirmed_at,
      banned: !!u.banned_until && new Date(u.banned_until).getTime() > now,
      credits: credits.get(u.id) ?? null,
      admin: adminSet.has(u.id),
      profiles: byUser.get(u.id) || [],
    })).sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
    return Response.json({
      me: me.id,
      users: list,
      settings: Object.fromEntries(settings.data.map((s) => [s.key, s.value])),
    });
  } catch {
    return fail("server_error", 500);
  }
}

export async function POST(request) {
  const g = await gate(request);
  if (g.res) return g.res;
  const { db, me } = g;
  const body = await request.json().catch(() => ({}));
  const { action, userId } = body;
  const self = userId === me.id;
  const done = (error) => (error ? fail("action_failed", 500) : Response.json({ ok: true }));

  switch (action) {
    case "credits": {
      const n = Number(body.credits);
      if (!Number.isInteger(n) || n < 0 || n > 100000) return fail("bad_value", 400);
      const { error } = await db.from("accounts").upsert({ user_id: userId, credits: n });
      return done(error);
    }
    case "ban": {
      if (self) return fail("not_self", 400);
      const { error } = await db.auth.admin.updateUserById(userId, { ban_duration: body.banned ? BAN_FOREVER : "none" });
      return done(error);
    }
    case "confirm": {
      const { error } = await db.auth.admin.updateUserById(userId, { email_confirm: true });
      return done(error);
    }
    case "admin": {
      if (self) return fail("not_self", 400);
      const { error } = body.on
        ? await db.from("admins").upsert({ user_id: userId })
        : await db.from("admins").delete().eq("user_id", userId);
      return done(error);
    }
    case "delete": {
      if (self) return fail("not_self", 400);
      const { error } = await db.auth.admin.deleteUser(userId); // החשבון והפרופילים נמחקים איתו (cascade)
      return done(error);
    }
    case "settings": {
      const vals = body.values && typeof body.values === "object" ? body.values : {};
      const rows = Object.entries(vals).filter(([k]) => SETTINGS[k]);
      if (!rows.length || rows.some(([k, v]) => !SETTINGS[k](v))) return fail("bad_value", 400);
      const now = new Date().toISOString();
      const { error } = await db.from("app_settings").upsert(rows.map(([key, value]) => ({ key, value, updated_at: now })));
      return done(error);
    }
    default:
      return fail("bad_action", 400);
  }
}
