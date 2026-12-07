import { createClient } from "@supabase/supabase-js";

// שומר את פרויקט ה-Supabase פעיל. בתוכנית החינמית Supabase משהה פרויקט אחרי כשבוע בלי פעילות,
// ואז ההרשמה, ההתחברות ומסך הניהול מפסיקים לעבוד. Vercel קורא לנתיב הזה פעם ביום (vercel.json),
// והוא מריץ שאילתה קטנה על מסד הנתונים, שנחשבת פעילות.
// אם מוגדר CRON_SECRET ב-Vercel, רק Vercel עצמו יכול לקרוא לנתיב.
export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return Response.json({ error: "not_configured" }, { status: 503 });

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { count, error } = await db.from("app_settings").select("key", { count: "exact", head: true });
  if (error) return Response.json({ ok: false, error: error.code || "db_error" }, { status: 502 });
  return Response.json({ ok: true, settings: count, at: new Date().toISOString() });
}
