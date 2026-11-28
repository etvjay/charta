import { Outlet } from "react-router-dom";
import { Footer } from "./Footer";
import { NavBar } from "./NavBar";

export function Layout() {
  return (
    <div className="frame">
      <div className="sheet">
        <NavBar />
        <Outlet />
      </div>
      <Footer />
    </div>
  );
}
