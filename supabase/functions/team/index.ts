// Creates and removes panel sign-ins. Deployed with verify_jwt = false because
// "setup" runs before anyone can sign in; every other action checks the caller here.
import { createClient } from "npm:@supabase/supabase-js@2.121.0";

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!)["default"],
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });

async function sha256(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function createMember(email: string, password: string, role: string) {
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) return error.message;
  const { error: memberError } = await admin.from("members").insert({ user_id: data.user.id, email, role });
  if (memberError) {
    await admin.auth.admin.deleteUser(data.user.id);
    return memberError.message;
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  try {
    const { action, email, password, role, code, user_id } = await req.json();

    if (action === "setup") {
      if (!email || !password || !code) return reply(400, { error: "Fill in the code, email and password" });
      const code_hash = await sha256(String(code).trim());
      const { data: used } = await admin.from("setup_codes").delete().eq("code_hash", code_hash).select();
      if (!used?.length) return reply(403, { error: "This setup code is wrong or already used" });
      const problem = await createMember(email, password, "admin");
      if (problem) {
        await admin.from("setup_codes").insert({ code_hash });
        return reply(400, { error: problem });
      }
      return reply(200, { ok: true });
    }

    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const { data: { user } } = await admin.auth.getUser(token);
    if (!user) return reply(401, { error: "Sign in first" });
    const { data: caller } = await admin.from("members").select("role").eq("user_id", user.id).maybeSingle();
    if (caller?.role !== "admin") return reply(403, { error: "Only an admin can manage the team" });

    if (action === "add") {
      if (!email || !password || !["admin", "viewer"].includes(role)) {
        return reply(400, { error: "Fill in the email, password and role" });
      }
      const problem = await createMember(email, password, role);
      return problem ? reply(400, { error: problem }) : reply(200, { ok: true });
    }
    if (action === "remove") {
      if (user_id === user.id) return reply(400, { error: "You can't remove yourself" });
      const { error } = await admin.auth.admin.deleteUser(user_id);
      return error ? reply(400, { error: error.message }) : reply(200, { ok: true });
    }
    return reply(400, { error: "Unknown action" });
  } catch (e) {
    console.error(e);
    return reply(500, { error: "Something went wrong. Try again." });
  }
});
