/** The No Sass Business mark: a rounded square with rising bars and a check, for growth and trust. */
export function SasMark({ size = 32, title }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title} focusable="false">
      <rect width="64" height="64" rx="14" fill="#1d4ed8" />
      <rect x="13" y="36" width="9" height="15" rx="2" fill="#ffffff" />
      <rect x="27.5" y="27" width="9" height="24" rx="2" fill="#ffffff" />
      <rect x="42" y="18" width="9" height="33" rx="2" fill="#ffffff" />
      <path d="M12 26 L24 14 L32 21 L48 7" fill="none" stroke="#93c5fd" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Mark plus the words "No Sass Business", with "powered by SAS Business" underneath. */
export function SasLogo({ size = 32 }: { size?: number }) {
  return (
    <span className="sas-logo">
      <SasMark size={size} />
      <span className="sas-logo-text">
        <span className="sas-logo-name">No Sass Business</span>
        <span className="sas-logo-by">powered by SAS Business</span>
      </span>
    </span>
  );
}

/** Small attribution shown inside every business's branded app. */
export function PoweredBy() {
  return (
    <p className="powered-by">
      <SasMark size={18} />
      <span>No Sass Business, powered by SAS Business</span>
    </p>
  );
}
