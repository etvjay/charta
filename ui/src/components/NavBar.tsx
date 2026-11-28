import { useEffect, useState } from "react";
import { Link, NavLink } from "react-router-dom";
import { Button } from "./Button";
import { Logo } from "./Logo";

const NARROW_PX = 720;

const LINKS = [
  { to: "/", label: "Product", end: true },
  { to: "/docs", label: "Docs", end: true },
  { to: "/docs/api", label: "API", end: false },
];

function useIsNarrow() {
  const [narrow, setNarrow] = useState(() => window.innerWidth < NARROW_PX);
  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < NARROW_PX);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return narrow;
}

export function NavBar() {
  const narrow = useIsNarrow();
  const [open, setOpen] = useState(false);

  return (
    <header className="nav">
      <Link to="/" className="nav-brand" aria-label="Charta home">
        <Logo />
        <span>Charta</span>
      </Link>
      {narrow ? (
        <button
          type="button"
          className="nav-menu"
          aria-expanded={open}
          aria-controls="nav-links"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Close menu" : "Menu"}
        </button>
      ) : null}
      {(!narrow || open) && (
        <nav id="nav-links" className={narrow ? "nav-links nav-links-stacked" : "nav-links"} aria-label="Primary">
          {LINKS.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              end={l.end}
              className={({ isActive }) => (isActive ? "nav-link active" : "nav-link")}
              onClick={() => setOpen(false)}
            >
              {l.label}
            </NavLink>
          ))}
          <Button variant="dark" href="/app">
            Open app
          </Button>
        </nav>
      )}
    </header>
  );
}
