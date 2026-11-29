import type { HTMLAttributes } from "react";

type Props = HTMLAttributes<HTMLDivElement> & { hover?: boolean; pad?: boolean };

export function Glass({ hover, pad = true, className = "", children, ...rest }: Props) {
  return (
    <div className={`glass ${hover ? "glass-hover" : ""} ${pad ? "p-5" : ""} ${className}`} {...rest}>
      {children}
    </div>
  );
}
