import { FastifyRequest } from "fastify";

declare module "fastify" {
  interface FastifyRequest {
    user?: { sub: string; googleSub: string; email: string };
  }
}
