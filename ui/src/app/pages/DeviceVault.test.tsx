import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Wallet } from "ethers";
import { SessionProvider } from "../session";
import { DeviceVault } from "./DeviceVault";
import { createKeystore } from "../../vault/keystore";
import { memoryKV } from "../../vault/kv";

const wallet = new Wallet("0x" + "21".repeat(32));
const key = { privateKey: "0x" + "11".repeat(32), publicKey: "0x02" + "11".repeat(32) };

function mount(persist = true) {
  return render(
    <SessionProvider keystore={persist ? createKeystore(memoryKV()) : null} initial={{ baseUrl: "http://x", apiKey: "k", signer: wallet, address: wallet.address, noteKey: key }}>
      <DeviceVault />
    </SessionProvider>
  );
}

describe("DeviceVault", () => {
  it("says the key is stored encrypted, and that funds are not at risk", () => {
    mount();
    expect(screen.getByText("Stored, encrypted")).toBeInTheDocument();
    expect(screen.getByText(/Funds are never at risk/)).toBeInTheDocument();
  });

  it("says when the browser cannot store anything", () => {
    mount(false);
    expect(screen.getByText("Not stored")).toBeInTheDocument();
  });

  it("keeps Export off until the password is long enough", async () => {
    mount();
    const exportBtn = screen.getByRole("button", { name: "Export backup" });
    expect(exportBtn).toBeDisabled();
    await userEvent.setup().type(screen.getByLabelText("Backup password"), "correct horse");
    expect(exportBtn).toBeEnabled();
  });

  it("asks before erasing, then clears this device", async () => {
    mount();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Forget this device" }));
    expect(screen.getByText(/Erase the stored key and notes/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Erase now" }));
    await waitFor(() => expect(screen.getByText("This device has been cleared.")).toBeInTheDocument());
  });

  it("tells the user to choose a file before importing", async () => {
    mount();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Backup password"), "correct horse");
    expect(screen.getByRole("button", { name: "Import backup" })).toBeDisabled();
  });
});
