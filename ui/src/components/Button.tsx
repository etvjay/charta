import type { ReactNode } from "react";

interface ButtonProps {
  variant: "dark" | "light" | "outline";
  href?: string;
  children: ReactNode;
  onClick?: () => void;
}

export function Button({ variant, href, children, onClick }: ButtonProps) {
  const className = `btn btn-${variant}`;
  if (href) {
    return (
      <a className={className} href={href}>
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
