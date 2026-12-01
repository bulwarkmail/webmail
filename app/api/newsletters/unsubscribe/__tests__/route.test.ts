// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  identity: vi.fn(),
  fetch: vi.fn(),
  reserve: vi.fn(),
  thirdParty: vi.fn(),
}));
vi.mock("@/lib/auth/instance-details", () => ({
  signedInIdentity: mocks.identity,
}));
vi.mock("@/lib/security/url-guard", () => ({ fetchPublicUrl: mocks.fetch }));
vi.mock("@/lib/shared-store", () => ({
  getStore: () => ({ counters: { reserve: mocks.reserve } }),
}));
vi.mock("@/lib/admin/third-party-mode", () => ({
  isNoThirdPartyTrafficOn: mocks.thirdParty,
  thirdPartyRefusal: () => new Response(null, { status: 403 }),
}));
import { POST } from "../route";

function request(
  url = "https://publisher.example/leave?token=secret",
  headers: Record<string, string> = {},
) {
  return new NextRequest("https://mail.example/api/newsletters/unsubscribe", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Sec-Fetch-Site": "same-origin",
      ...headers,
    },
    body: JSON.stringify({ url }),
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.identity.mockResolvedValue({
    admin: false,
    addresses: ["reader@example.com"],
  });
  mocks.reserve.mockResolvedValue({ ok: true });
  mocks.thirdParty.mockResolvedValue(false);
  mocks.fetch.mockResolvedValue(new Response("", { status: 200 }));
});

describe("native newsletter unsubscribe", () => {
  it("posts the RFC 8058 body without forwarding any browser credentials", async () => {
    const response = await POST(
      request(undefined, {
        Cookie: "secret=browser",
        Authorization: "Bearer secret",
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.fetch).toHaveBeenCalledWith(
      "https://publisher.example/leave?token=secret",
      {
        method: "POST",
        body: "List-Unsubscribe=One-Click",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        signal: expect.any(AbortSignal),
      },
    );
  });

  it("rejects anonymous and cross-origin requests before contacting the publisher", async () => {
    expect(
      (await POST(request(undefined, { "Sec-Fetch-Site": "cross-site" })))
        .status,
    ).toBe(403);
    mocks.identity.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(401);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it.each([
    "http://publisher.example/leave",
    "https://user:password@publisher.example/leave",
    "file:///etc/passwd",
  ])("rejects an unsafe URL %s", async (url) => {
    expect((await POST(request(url))).status).toBe(400);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("treats redirects and publisher failures as unsuccessful", async () => {
    mocks.fetch.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { Location: "https://other.example" },
      }),
    );
    expect((await POST(request())).status).toBe(502);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("enforces the third-party policy and rate limit", async () => {
    mocks.thirdParty.mockResolvedValue(true);
    expect((await POST(request())).status).toBe(403);
    mocks.thirdParty.mockResolvedValue(false);
    mocks.reserve.mockResolvedValue({ ok: false });
    expect((await POST(request())).status).toBe(429);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
