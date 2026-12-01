/** "SAS" letters (Inter Black, drawn as a shape so the mark looks the same on every device). */
const SAS_LETTERS = "M15.2 38.21C19.62 38.21 22.28 36.3 22.28 32.84C22.28 30.2 20.68 28.32 16.82 27.5L15.39 27.2C13.74 26.84 13.05 26.36 13.05 25.53C13.05 24.76 13.69 24.2 15.16 24.2C16.69 24.2 17.42 24.86 17.5 26H22.05C22.02 22.58 19.39 20.3 15.16 20.3C11.01 20.3 8.1 22.54 8.1 25.86C8.1 28.59 9.99 30.12 13.07 30.78L14.83 31.16C16.76 31.57 17.45 32.06 17.45 32.84C17.45 33.71 16.64 34.32 15.13 34.32C13.3 34.32 12.24 33.46 12.16 31.86H7.66C7.68 36.24 10.64 38.21 15.2 38.21ZM23 38H28.3L29.26 34.65H34.62L35.63 38H41L35.13 20.54H28.66ZM30.27 31.11C30.88 28.98 31.37 26.7 31.85 24.42C32.38 26.7 32.94 28.98 33.57 31.11ZM49.27 38.21C53.68 38.21 56.34 36.3 56.34 32.84C56.34 30.2 54.74 28.32 50.88 27.5L49.45 27.2C47.8 26.84 47.11 26.36 47.11 25.53C47.11 24.76 47.75 24.2 49.22 24.2C50.75 24.2 51.48 24.86 51.56 26H56.11C56.09 22.58 53.45 20.3 49.22 20.3C45.07 20.3 42.16 22.54 42.16 25.86C42.16 28.59 44.05 30.12 47.13 30.78L48.89 31.16C50.82 31.57 51.52 32.06 51.52 32.84C51.52 33.71 50.71 34.32 49.2 34.32C47.37 34.32 46.3 33.46 46.22 31.86H41.72C41.74 36.24 44.71 38.21 49.27 38.21Z";

/** The No SAS Business mark: the initials SAS on a blue rounded square, with a light-blue check for "done right". */
export function SasMark({ size = 32, title }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title} focusable="false">
      <rect width="64" height="64" rx="14" fill="#1d4ed8" />
      <path d={SAS_LETTERS} fill="#ffffff" />
      <path d="M14 47 L26 50 L50 41" fill="none" stroke="#93c5fd" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Mark plus the words "No SAS Business", with "powered by SAS Business" underneath. */
export function SasLogo({ size = 32 }: { size?: number }) {
  return (
    <span className="sas-logo">
      <SasMark size={size} />
      <span className="sas-logo-text">
        <span className="sas-logo-name">No SAS Business</span>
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
      <span>No SAS Business, powered by SAS Business</span>
    </p>
  );
}
