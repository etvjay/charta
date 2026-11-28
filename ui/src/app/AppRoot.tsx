import { AppLayout } from "./AppLayout";
import { SessionProvider } from "./session";

export function AppRoot() {
  return (
    <SessionProvider>
      <AppLayout />
    </SessionProvider>
  );
}
