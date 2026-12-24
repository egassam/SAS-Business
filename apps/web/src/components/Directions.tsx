import { directionsLink } from "@sas/core";

/** Opens the phone's own map app with the address only, never whose it is. */
export function Directions({ address, label }: { address: string; label?: string }) {
  const href = directionsLink(address, navigator.userAgent);
  const web = href.startsWith("https:");
  return (
    <a className="btn btn-secondary" href={href} {...(web ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
      Directions<span className="visually-hidden">{label ? ` to ${label}` : ""} (opens a map)</span>
    </a>
  );
}
