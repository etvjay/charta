import { Outlet, useLocation } from "react-router-dom";
import { Footer } from "./Footer";
import { NavBar } from "./NavBar";

export function Layout() {
  const { pathname } = useLocation();
  const inApp = pathname === "/app" || pathname.startsWith("/app/");
  const bare = pathname === "/app" || pathname.startsWith("/app/") || pathname === "/docs" || pathname.startsWith("/docs/");
  return (
    <div className={inApp ? "frame frame-app" : "frame"}>
      <div className="sheet">
        {!inApp && <NavBar />}
        <Outlet />
      </div>
      {!bare && <Footer />}
    </div>
  );
}
