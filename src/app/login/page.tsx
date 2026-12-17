import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; mode?: string }>;
}) {
  const sp = await searchParams;
  return (
    <LoginForm
      next={sp.next && sp.next.startsWith("/") ? sp.next : "/dashboard"}
      initialMode={sp.mode === "signup" ? "signup" : "signin"}
    />
  );
}
