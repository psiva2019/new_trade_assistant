import { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../../config/env";
import { query } from "../../db/client";
import { encrypt, maskSecret } from "../../lib/encryption";
import jwt from "jsonwebtoken";

const GoogleVerifySchema = z.object({
  credential: z.string(),
});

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
}
