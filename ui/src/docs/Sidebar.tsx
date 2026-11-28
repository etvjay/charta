import { NavLink } from "react-router-dom";
import { DOCS_NAV } from "./nav";

export function Sidebar() {
  return (
    <nav className="docs-sidebar" aria-label="Docs">
      {DOCS_NAV.map((section) => (
        <div key={section.title}>
          <h3>{section.title}</h3>
          <ul>
            {section.items.map((item) => (
              <li key={item.path}>
                <NavLink to={item.path} end className={({ isActive }) => (isActive ? "active" : undefined)}>
                  {item.title}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}
