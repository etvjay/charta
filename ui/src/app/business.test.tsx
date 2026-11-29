import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { AppLayout } from "./AppLayout";
import { SessionProvider, useSession } from "./session";
import { appChildren } from "./routes";
import { ChartaApiError } from "../api/client";

vi.mock("./spendingKey", () => ({ spendingPubKeyFromSigner: vi.fn(async () => "0x02" + "ab".repeat(32)) }));

const ADDR = "0xAbC0000000000000000000000000000000000001";
const signer = { getAddress: async () => ADDR, signMessage: async () => "0xsig" } as never;

function mount(client: Record<string, unknown>) {
  const router = createMemoryRouter(
    [{
      path: "/app",
      element: (
        <SessionProvider makeClient={() => client as never} connectWallet={async () => signer} now={() => 1800000000000} initial={{ baseUrl: "http://x", apiKey: "", signer, address: ADDR }}>
          <AppLayout />
        </SessionProvider>
      ),
      children: appChildren,
    }],
    { initialEntries: ["/app/business"] }
  );
  render(<RouterProvider router={router} />);
}

const profile = (verified: boolean, actor = ADDR) => ({ qieId: "acme.qie", actorAddress: actor, legalName: "Acme Ltd", jurisdiction: "SG", operatorVerifiedAt: verified ? "2026-11-29T00:00:00Z" : null });

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("QIE ID"), "acme.qie");
  await user.type(screen.getByLabelText("Legal name"), "Acme Ltd");
  await user.type(screen.getByLabelText("Country code"), "sg");
}

describe("business onboarding page", () => {
  it("registers a business and shows it is waiting for a verifier, with key creation disabled", async () => {
    const user = userEvent.setup();
    const client = {
      resolveQieId: vi.fn().mockRejectedValue(new ChartaApiError(404, "QIE ID not established")),
      establishBusiness: vi.fn(async () => profile(false)),
      listApiKeys: vi.fn(async () => ({ keys: [] })),
      issueApiKey: vi.fn(),
    };
    mount(client);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Register business" }));
    expect(client.establishBusiness).toHaveBeenCalledWith({ qieId: "acme.qie", legalName: "Acme Ltd", jurisdiction: "SG", spendingPubKey: "0x02" + "ab".repeat(32) });
    expect(await screen.findByText(/Waiting for a verifier/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create API key" })).toBeDisabled();
  });

  it("adds .qie when the name is typed without it, and says why the button is off", async () => {
    const user = userEvent.setup();
    const client = {
      resolveQieId: vi.fn().mockRejectedValue(new ChartaApiError(404, "QIE ID not established")),
      establishBusiness: vi.fn(async () => profile(false)),
      listApiKeys: vi.fn(async () => ({ keys: [] })),
      issueApiKey: vi.fn(),
    };
    mount(client);
    const button = screen.getByRole("button", { name: "Register business" });
    expect(button).toBeDisabled();
    expect(screen.getByText(/Enter a name/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("QIE ID"), "Acme");
    expect(screen.getByText(/Will register as acme\.qie/)).toBeInTheDocument();
    expect(screen.getByText(/Enter the legal name/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Legal name"), "Acme Ltd");
    await user.type(screen.getByLabelText("Country code"), "sg");
    await user.click(button);
    expect(client.establishBusiness).toHaveBeenCalledWith(expect.objectContaining({ qieId: "acme.qie" }));
  });

  it("does not ask the wallet to sign while the name is being typed", async () => {
    const user = userEvent.setup();
    const client = { resolveQieId: vi.fn(), establishBusiness: vi.fn(), listApiKeys: vi.fn(), issueApiKey: vi.fn() };
    mount(client);
    await user.type(screen.getByLabelText("QIE ID"), "acmecorp");
    expect(client.resolveQieId).not.toHaveBeenCalled();
  });

  it("creates a key once verified and shows it with a copy button", async () => {
    const user = userEvent.setup();
    const client = {
      resolveQieId: vi.fn(async () => profile(true)),
      establishBusiness: vi.fn(),
      listApiKeys: vi.fn(async () => ({ keys: [{ keyId: "key_1", role: "ORG_ADMIN" }] })),
      issueApiKey: vi.fn(async () => ({ keyId: "key_1", rawApiKey: "qie_live_secret123", role: "ORG_ADMIN" })),
    };
    mount(client);
    await user.type(screen.getByLabelText("QIE ID"), "acme.qie");
    await user.click(screen.getByRole("button", { name: "Check status" }));
    expect(await screen.findByText(/Verified\. You can create API keys/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create API key" }));
    expect(client.issueApiKey).toHaveBeenCalledWith(ADDR, "acme.qie", "ORG_ADMIN");
    expect(await screen.findByText("qie_live_secret123")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy API key" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Your API keys")).toHaveTextContent("key_1"));
  });

  it("blocks a name that belongs to another wallet", async () => {
    const user = userEvent.setup();
    const client = { resolveQieId: vi.fn(async () => profile(true, "0x" + "22".repeat(20))), establishBusiness: vi.fn(), listApiKeys: vi.fn(), issueApiKey: vi.fn() };
    mount(client);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Check status" }));
    expect(await screen.findByText(/belongs to another wallet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Register business" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Create API key" })).toBeNull();
  });

  it("shows the API error when registration fails", async () => {
    const user = userEvent.setup();
    const client = {
      resolveQieId: vi.fn().mockRejectedValue(new ChartaApiError(404, "nope")),
      establishBusiness: vi.fn().mockRejectedValue(new ChartaApiError(409, "QIE ID acme.qie is already bound to another address")),
      listApiKeys: vi.fn(),
      issueApiKey: vi.fn(),
    };
    mount(client);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Register business" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already bound to another address");
  });
});

describe("network switching and the API address", () => {
  it("uses the mainnet API when one is published, unless the address was set by hand", async () => {
    const { loadRuntimeConfig } = await import("../runtimeConfig");
    await loadRuntimeConfig("https://cfg.example/config.json", (async () => ({ ok: true, json: async () => ({ apiUrl: "https://t.example", mainnetApiUrl: "https://m.example" }) })) as never);
    const seen: string[] = [];
    const client = { listDeals: vi.fn(async () => ({ deals: [], total: 0 })) };
    function Probe() {
      const s = useSession();
      seen.push(s.baseUrl);
      return (
        <>
          <button onClick={() => s.selectNetwork("mainnet")}>go main</button>
          <button onClick={() => s.selectNetwork("testnet")}>go test</button>
          <button onClick={() => s.setBaseUrl("https://mine.example")}>pin</button>
        </>
      );
    }
    const user = userEvent.setup();
    render(
      <SessionProvider makeClient={() => client as never} connectWallet={async () => signer}>
        <Probe />
      </SessionProvider>
    );
    expect(seen.at(-1)).toBe("https://t.example");
    await user.click(screen.getByText("go main"));
    expect(seen.at(-1)).toBe("https://m.example");
    await user.click(screen.getByText("go test"));
    expect(seen.at(-1)).toBe("https://t.example");
    await user.click(screen.getByText("pin"));
    await user.click(screen.getByText("go main"));
    expect(seen.at(-1)).toBe("https://mine.example");
  });
});
