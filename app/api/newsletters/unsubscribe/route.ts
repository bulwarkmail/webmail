import { NextRequest, NextResponse } from "next/server";
import { signedInIdentity } from "@/lib/auth/instance-details";
import { rejectCrossOriginRequest } from "@/lib/security/same-origin";
import { readBodyCapped } from "@/lib/security/capped-body";
import { fetchPublicUrl } from "@/lib/security/url-guard";
import {
  isNoThirdPartyTrafficOn,
  thirdPartyRefusal,
} from "@/lib/admin/third-party-mode";
import { getStore } from "@/lib/shared-store";
import { createHash } from "node:crypto";

export async function POST(request: NextRequest) {
  const refused = rejectCrossOriginRequest(request);
  if (refused) return refused;
  const identity = await signedInIdentity();
  if (!identity || (!identity.admin && !identity.addresses.length)) {
    return NextResponse.json(
      { error: "Sign in to unsubscribe." },
      { status: 401 },
    );
  }
  if (await isNoThirdPartyTrafficOn())
    return thirdPartyRefusal("Newsletter unsubscribe");
  const owner = createHash("sha256")
    .update(identity.admin ? "admin" : [...identity.addresses].sort().join(","))
    .digest("hex");
  const limit = await getStore()
    .counters.reserve([
      { key: `newsletter-unsubscribe:${owner}`, max: 30, windowMs: 60_000 },
    ])
    .catch(() => ({ ok: false }));
  if (!limit.ok)
    return NextResponse.json(
      { error: "Please try again later." },
      { status: 429 },
    );
  try {
    const bytes = await readBodyCapped(request, 16_384);
    if (!bytes)
      return NextResponse.json(
        { error: "Request too large." },
        { status: 413 },
      );
    const body = JSON.parse(new TextDecoder().decode(bytes));
    const url = new URL(body.url);
    if (url.protocol !== "https:" || url.username || url.password) {
      return NextResponse.json(
        { error: "An HTTPS unsubscribe URL is required." },
        { status: 400 },
      );
    }
    // RFC 8058: POST only, no credentials or cookies, and never follow redirects.
    // The public fetch guard validates the socket address, including DNS rebinding.
    const response = await fetchPublicUrl(url.href, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (!response.ok)
      return NextResponse.json(
        { error: "The publisher did not accept the request." },
        { status: 502 },
      );
    return NextResponse.json(
      { ok: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Unable to send the unsubscribe request." },
      { status: 400 },
    );
  }
}
