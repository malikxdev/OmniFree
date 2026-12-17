import { getSessionUser, unauthorized } from "@/lib/auth";
import { decrypt } from "@/lib/vault";
import { providerById } from "@/lib/catalog";
import { fetchProviderAccountCached, type ProviderAccountInfo } from "@/lib/provider-api";
import { effectiveStatus, repairProviderKeys } from "@/lib/gateway";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return unauthorized();

  const rows = await repairProviderKeys(user.id);
  const accounts = await Promise.all(
    rows.map(async (k) => {
      const provider = providerById(k.providerId);
      const apiKey = decrypt(k.encryptedApiKey);
      let account: ProviderAccountInfo;
      if (!provider) {
        account = { ok: false, message: `Unknown provider "${k.providerId}".` };
      } else if (!apiKey) {
        account = { ok: false, message: "Stored API key could not be decrypted." };
      } else {
        account = await fetchProviderAccountCached(
          `${k.id}:${k.customBaseUrl ?? provider.baseUrl}`,
          provider,
          apiKey,
          k.customBaseUrl,
        );
      }
      return {
        keyId: k.id,
        providerId: k.providerId,
        label: k.label,
        account,
        tracked: {
          status: effectiveStatus(k),
          dailyRequestsUsed: k.dailyRequestsUsed,
          dailyRequestLimit: k.dailyRequestLimit,
          monthlyTokensUsed: k.monthlyTokensUsed,
        },
      };
    }),
  );

  return Response.json({ accounts });
}
