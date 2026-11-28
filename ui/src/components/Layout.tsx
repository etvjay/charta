import { Outlet, useLocation } from "react-router-dom";
import { Footer } from "./Footer";
import { NavBar } from "./NavBar";

export function Layout() {
  const { pathname } = useLocation();
  const bare = pathname === "/app" || pathname.startsWith("/app/") || pathname === "/docs" || pathname.startsWith("/docs/");
  return (
    <div className="frame">
      <div className="sheet">
        <NavBar />
        <Outlet />
      </div>
      {!bare && <Footer />}
    </div>
  );
}
