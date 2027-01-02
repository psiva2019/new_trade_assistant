import { env } from "../config/env";
import { query } from "../db/client";
import { evaluateAdminAccess, type AdminEvalResult } from "../modules/admin/admin-core";

export async function resolveUserAdminAccess(userId: string): Promise<
  AdminEvalResult & { email: string; role: string }
> {
  const [userRows, countRows] = await Promise.all([
    query("SELECT id, email, role FROM users WHERE id = $1 LIMIT 1", [userId]) as Promise<any[]>,
    query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE role = 'admin')::int AS admins
       FROM users`
    ) as Promise<any[]>,
  ]);

  const user = userRows[0];
  if (!user) {
    return { isAdmin: false, reason: "denied", email: "", role: "user" };
  }
  const totalUsersCount = Number(countRows[0]?.total ?? 0);
  const existingAdminsCount = Number(countRows[0]?.admins ?? 0);
  const evalRes = evaluateAdminAccess({
    email: String(user.email ?? ""),
    dbRole: user.role,
    adminEmailsEnv: env.ADMIN_EMAILS,
    totalUsersCount,
    existingAdminsCount,
  });

  // Persist bootstrap promotion so a single owner stays admin safely
  if (evalRes.isAdmin && evalRes.reason === "single-owner-bootstrap" && user.role !== "admin") {
    await query("UPDATE users SET role = 'admin', updated_at = NOW() WHERE id = $1", [userId]).catch(
      () => {}
    );
  }

  return {
    ...evalRes,
    email: String(user.email ?? ""),
    role: evalRes.isAdmin ? "admin" : String(user.role ?? "user"),
  };
}

export async function requireAdmin(request: any, reply: any) {
  const userId = request.user?.sub as string | undefined;
  if (!userId) {
    return reply.status(401).send({ error: "Missing user context" });
  }
  const access = await resolveUserAdminAccess(userId);
  if (!access.isAdmin) {
    return reply.status(403).send({ error: "Admin access required" });
  }
  request.adminAccess = access;
}
