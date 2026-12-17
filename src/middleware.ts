import { NextResponse, type NextRequest } from "next/server";

/**
 * Route-level guard: console pages require a session cookie.
 * The cookie is only a hint here (middleware cannot hit the database) —
 * every API route re-validates the token against auth.sessions, so an
 * expired or forged cookie still gets a 401 from the data layer.
 */
export function middleware(req: NextRequest) {
  const hasSession = Boolean(req.cookies.get("omni_session")?.value);
  if (hasSession) return NextResponse.next();

  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  url.searchParams.set("next", req.nextUrl.pathname);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/keys/:path*",
    "/models/:path*",
    "/routing/:path*",
    "/playground/:path*",
    "/connect/:path*",
  ],
};
