import type { ReactNode } from "react";
import { Link } from "react-router-dom";

interface ButtonProps {
  variant: "dark" | "light" | "outline";
  href?: string;
  children: ReactNode;
  onClick?: () => void;
}

function isInternal(href: string): boolean {
  return href.startsWith("/") && !href.startsWith("//");
}

export function Button({ variant, href, children, onClick }: ButtonProps) {
  const className = `btn btn-${variant}`;
  if (href && isInternal(href)) {
    return (
      <Link className={className} to={href}>
        {children}
      </Link>
    );
  }
  if (href) {
    return (
      <a className={className} href={href} rel="noreferrer">
        {children}
      </a>
    );
  }
  return (
    <button type="button" className={className} onClick={onClick}>
      {children}
    </button>
  );
}
