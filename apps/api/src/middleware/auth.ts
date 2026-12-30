import { FastifyInstance } from "fastify";
import jwt from "jsonwebtoken";
import { env } from "../config/env";

export function authenticate(
  request: any,
  reply: any,
  done: (err?: Error) => void
) {
  const auth = request.headers.authorization;
  if (!auth?.startsWith("Bearer ")) {
    return reply.status(401).send({ error: "Missing bearer token" });
  }

  const token = auth.slice(7);
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET) as {
      sub: string;
      googleSub: string;
      email: string;
    };
    request.user = decoded;
    done();
  } catch {
    reply.status(401).send({ error: "Invalid or expired token" });
  }
}
