import { createClient } from "@supabase/supabase-js";

// יצירה ועריכה של תמונה מפרומפט, דרך מודל התמונות של OpenAI (ChatGPT).
// POST multipart: prompt (חובה), image (לא חובה: קובץ JPEG/PNG לעריכה), size: portrait / square / landscape
// → { image: "data:image/jpeg;base64,…", credits } או { error: { code } }
// רק למשתמש מחובר: כל תמונה עולה יצירה אחת (use_credit). אם OpenAI נכשל, היצירה מוחזרת.
// דורש OPENAI_API_KEY ב-Vercel. אפשר להחליף מודל עם OPENAI_IMAGE_MODEL (ברירת מחדל: gpt-image-1).

export const maxDuration = 120;

const API = "https://api.openai.com/v1/images";
const SIZES = { portrait: "1024x1536", square: "1024x1024", landscape: "1536x1024" };
const MAX_BYTES = 4 * 1024 * 1024; // מתחת למגבלת הגוף של Vercel (4.5MB); הדפדפן מקטין לפני השליחה
const MAX_PROMPT = 1500;

const fail = (code, status) => Response.json({ error: { code } }, { status });

export async function POST(request) {
  const key = process.env.OPENAI_API_KEY;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, pub = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!key || !url || !pub) return fail("not_configured", 503);

  const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return fail("login_required", 401);

  let form;
  try { form = await request.formData(); } catch { return fail("invalid_request", 400); }
  const prompt = String(form.get("prompt") || "").trim().slice(0, MAX_PROMPT);
  const image = form.get("image");
  const size = SIZES[String(form.get("size") || "")] || SIZES.portrait;
  if (!prompt) return fail("invalid_request", 400);
  const editing = image && typeof image !== "string" && image.size > 0;
  if (editing && image.size > MAX_BYTES) return fail("too_large", 413);

  // יורדת יצירה אחת, בשם המשתמש (הטוקן שלו), לפני הפנייה ל-OpenAI
  const db = createClient(url, pub, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: user } = await db.auth.getUser(token);
  if (!user?.user) return fail("login_required", 401);
  const { data: left, error: credErr } = await db.rpc("use_credit");
  if (credErr) return fail(/no_credits/.test(credErr.message) ? "no_credits" : "server_error", /no_credits/.test(credErr.message) ? 402 : 500);

  const refund = async () => {
    const secret = process.env.SUPABASE_SECRET_KEY;
    if (!secret) return left;
    const admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data } = await admin.from("accounts").select("credits").eq("user_id", user.user.id).single();
    if (data) await admin.from("accounts").update({ credits: data.credits + 1 }).eq("user_id", user.user.id);
    return data ? data.credits + 1 : left;
  };

  const model = process.env.OPENAI_IMAGE_MODEL || "gpt-image-1";
  try {
    let res;
    if (editing) {
      const body = new FormData();
      body.append("model", model);
      body.append("image", image, image.name || "image.jpg");
      body.append("prompt", prompt);
      body.append("size", size);
      body.append("quality", "medium");
      body.append("output_format", "jpeg");
      body.append("output_compression", "90");
      res = await fetch(`${API}/edits`, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body });
    } else {
      res = await fetch(`${API}/generations`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ model, prompt, size, quality: "medium", output_format: "jpeg", output_compression: 90, n: 1 }),
      });
    }
    const data = await res.json().catch(() => ({}));
    const b64 = data?.data?.[0]?.b64_json;
    if (!res.ok || !b64) {
      const credits = await refund();
      const code = data?.error?.code === "moderation_blocked" || /safety|moderation/i.test(data?.error?.message || "") ? "blocked"
        : res.status === 429 ? "rate_limited" : "upstream_error";
      if (code === "upstream_error") console.warn("openai image error:", res.status, data?.error?.code, data?.error?.message);
      return Response.json({ error: { code }, credits }, { status: code === "blocked" ? 422 : res.status === 429 ? 429 : 502 });
    }
    return Response.json({ image: `data:image/jpeg;base64,${b64}`, credits: left }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    const credits = await refund();
    return Response.json({ error: { code: "server_error" }, credits }, { status: 502 });
  }
}
