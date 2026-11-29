import { NETWORKS, type NetworkKey } from "../networks";
import { useSession } from "../session";

export function SettingsPage() {
  const s = useSession();

  return (
    <section>
      <h1>Settings</h1>
      <p className="app-note">
        You do not need anything here to use the app: your wallet signature is enough when the API allows wallet-only access. Only add an
        API key if the operator of the API you use (whoever runs it) issued you one. The key stays in this page's memory. It is not saved, and a reload clears it.
      </p>

      <form className="app-form" onSubmit={(e) => e.preventDefault()}>
        <fieldset>
          <legend>API</legend>
          <label>
            API URL
            <input value={s.baseUrl} onChange={(e) => s.setBaseUrl(e.target.value)} inputMode="url" autoComplete="off" />
          </label>
          <label>
            API key (optional)
            <input type="password" value={s.apiKey} onChange={(e) => s.setApiKey(e.target.value)} autoComplete="off" />
          </label>
        </fieldset>

        <details>
          <summary>Network and contract addresses</summary>
          <fieldset>
            <label>
              Network
              <select value={s.network} onChange={(e) => s.selectNetwork(e.target.value as NetworkKey)}>
                <option value="testnet">{NETWORKS.testnet.label}</option>
                <option value="mainnet">{NETWORKS.mainnet.label}</option>
              </select>
            </label>
            <label>
              Chain ID
              <input
                value={String(s.chain.chainId)}
                onChange={(e) => s.setChain({ ...s.chain, chainId: Number(e.target.value) || 0 })}
                inputMode="numeric"
              />
            </label>
            <label>
              Vault address
              <input value={s.chain.vault} onChange={(e) => s.setChain({ ...s.chain, vault: e.target.value.trim() })} autoComplete="off" />
            </label>
            <label>
              QUSDC address
              <input value={s.chain.token} onChange={(e) => s.setChain({ ...s.chain, token: e.target.value.trim() })} autoComplete="off" />
            </label>
          </fieldset>
        </details>
      </form>
    </section>
  );
}
