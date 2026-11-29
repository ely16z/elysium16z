// API plumbing: typed errors, a route wrapper that maps zod/ApiError to JSON
// {error, code} responses, and a JSON helper.
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";

/**
 * Turn a database failure into something an operator can act on. Only Prisma's
 * error codes and fixed strings are exposed — never the driver's message, which
 * can contain the connection string.
 */
function describeDbFailure(e: unknown): { reason: string; prismaCode?: string } | null {
  if (e instanceof Prisma.PrismaClientInitializationError) {
    const reason =
      e.errorCode === "P1000"
        ? "database rejected the credentials in DATABASE_URL"
        : e.errorCode === "P1001"
          ? "cannot reach the database server named in DATABASE_URL"
          : e.errorCode === "P1003"
            ? "the database named in DATABASE_URL does not exist"
            : "could not initialise the database client — DATABASE_URL may not match the schema's provider";
    return { reason, prismaCode: e.errorCode };
  }
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === "P2021" || e.code === "P2022") {
      return { reason: "the database has no tables yet — run `npm run db:push` against it", prismaCode: e.code };
    }
    return { reason: "the database rejected the query", prismaCode: e.code };
  }
  return null;
}

export class ApiError extends Error {
  status: number;
  code: string;
  extra?: Record<string, unknown>;

  constructor(status: number, code: string, message?: string, extra?: Record<string, unknown>) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function json(data: unknown, init?: number | ResponseInit): Response {
  const base: ResponseInit = typeof init === "number" ? { status: init } : (init ?? {});
  return new Response(JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v)), {
    ...base,
    headers: { "content-type": "application/json", ...(base.headers ?? {}) },
  });
}

type RouteFn<Ctx> = (req: Request, ctx: Ctx) => Promise<Response>;

export function handler<Ctx = unknown>(fn: RouteFn<Ctx>): RouteFn<Ctx> {
  return async (req, ctx) => {
    try {
      return await fn(req, ctx);
    } catch (e) {
      if (e instanceof ApiError) {
        return json({ error: e.message, code: e.code, ...(e.extra ?? {}) }, e.status);
      }
      if (e instanceof ZodError) {
        const first = e.issues[0];
        return json(
          { error: `${first?.path.join(".") || "body"}: ${first?.message || "invalid"}`, code: "BAD_REQUEST" },
          400,
        );
      }
      const db = describeDbFailure(e);
      if (db) {
        console.error("[api] database unavailable", db.prismaCode, e);
        return json({ error: db.reason, code: "DATABASE_UNAVAILABLE", prismaCode: db.prismaCode }, 503);
      }
      console.error("[api] unhandled", e);
      return json({ error: "internal error", code: "INTERNAL" }, 500);
    }
  };
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new ApiError(400, "BAD_REQUEST", "body must be JSON");
  }
}
