import crypto from "node:crypto";
import { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../../config/env";
import { query } from "../../db/client";
import { encrypt, maskSecret } from "../../lib/encryption";
import { authenticate } from "../../middleware/auth";
import { getWorkerConnection } from "../../bull/queues";
import jwt from "jsonwebtoken";

const GoogleVerifySchema = z.object({
  credential: z.string(),
});

const PairRedeemSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, "Code must be 6 digits"),
});

const PAIR_TTL_SEC = 300;

export function authRoutes(app: FastifyInstance, prefix = "") {
  app.post(`${prefix}/auth/google`, async (request, reply) => {
    const { credential } = GoogleVerifySchema.parse(request.body);

    const res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${credential}`
    );
    if (!res.ok) {
      return reply.status(401).send({ error: "Invalid Google ID token" });
    }

    const payload = await res.json();
    const googleSub = payload.sub;
    const email = payload.email;
    const name = payload.name;

    let userId: string;
    const existing = await query(
      "SELECT id FROM users WHERE google_sub = $1",
      [googleSub]
    );
    if (existing.length > 0) {
      userId = existing[0].id;
    } else {
      const inserted = await query(
        "INSERT INTO users (google_sub, email, name) VALUES ($1, $2, $3) RETURNING id",
        [googleSub, email, name]
      );
      userId = inserted[0].id;
    }

    const token = jwt.sign(
      { sub: userId, googleSub, email },
      env.JWT_SECRET,
      { expiresIn: env.JWT_EXPIRES_IN } as any
    );

    return reply.send({ token, user: { id: userId, email, name } });
  });

  // Create a short-lived 6-digit pairing code so the iPhone app can link without pasting a JWT
  app.post(
    `${prefix}/auth/pair/create`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const user = request.user as { sub: string; googleSub?: string; email?: string };
      const rows = (await query(
        "SELECT id, google_sub, email, name FROM users WHERE id = $1",
        [user.sub]
      )) as any[];
      if (rows.length === 0) {
        return reply.status(404).send({ error: "User not found" });
      }
      const redis = getWorkerConnection();
      let code = "";
      for (let i = 0; i < 5; i++) {
        const candidate = String(crypto.randomInt(100000, 1000000));
        const ok = await redis.set(
          `pair:${candidate}`,
          JSON.stringify({
            userId: rows[0].id,
            googleSub: rows[0].google_sub,
            email: rows[0].email,
            name: rows[0].name,
          }),
          "EX",
          PAIR_TTL_SEC,
          "NX"
        );
        if (ok === "OK") {
          code = candidate;
          break;
        }
      }
      if (!code) {
        return reply.status(503).send({ error: "Could not allocate pairing code, please retry" });
      }
      return reply.send({ ok: true, code, expiresInSec: PAIR_TTL_SEC });
    }
  );

  // Redeem a single-use 6-digit pairing code from the iPhone app
  app.post(`${prefix}/auth/pair`, async (request, reply) => {
    const parsed = PairRedeemSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: "Enter the 6-digit code shown on the web dashboard" });
    }
    const redis = getWorkerConnection();
    const key = `pair:${parsed.data.code}`;
    const raw = await redis.get(key);
    if (!raw) {
      return reply.status(401).send({ error: "Invalid or expired pairing code" });
    }
    await redis.del(key);
    const data = JSON.parse(raw) as {
      userId: string;
      googleSub: string;
      email: string;
      name?: string;
    };
    const token = jwt.sign(
      { sub: data.userId, googleSub: data.googleSub, email: data.email },
      env.JWT_SECRET,
      { expiresIn: env.JWT_EXPIRES_IN } as any
    );
    return reply.send({
      token,
      user: { id: data.userId, email: data.email, name: data.name },
    });
  });
}
