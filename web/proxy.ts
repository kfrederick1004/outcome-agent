import { type NextRequest, NextResponse } from "next/server";

/** Routes of the private review app. It has no login, so the public demo must never serve them. */
const PRIVATE = ["/pipeline", "/outbox", "/match", "/resume", "/today"];

/**
 * In demo mode (OUTCOME_MODE=demo, the public deployment): `/` shows the landing page, the
 * private review app's routes return 404, and server actions are refused outright (the demo
 * uses route handlers only, so an action call can only be an attempt to reach the private app).
 */
export function proxy(req: NextRequest) {
  if (process.env.OUTCOME_MODE !== "demo") return NextResponse.next();
  const path = req.nextUrl.pathname;
  if (req.headers.has("next-action")) return new NextResponse("Not found", { status: 404 });
  if (PRIVATE.some((p) => path === p || path.startsWith(`${p}/`))) return new NextResponse("Not found", { status: 404 });
  if (path === "/") return NextResponse.rewrite(new URL("/welcome", req.url));
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|svg|ico|txt)$).*)"] };
