/** "SAS" letters (Inter Black, drawn as a shape so the mark looks the same on every device). */
const SAS_LETTERS = "M7.54 0.19C11.59 0.19 14.03 -1.56 14.03 -4.73C14.03 -7.15 12.56 -8.87 9.02 -9.62L7.71 -9.9C6.2 -10.23 5.56 -10.67 5.56 -11.43C5.56 -12.14 6.16 -12.65 7.5 -12.65C8.91 -12.65 9.57 -12.04 9.65 -11H13.81C13.79 -14.14 11.38 -16.22 7.5 -16.22C3.7 -16.22 1.03 -14.17 1.03 -11.13C1.03 -8.63 2.76 -7.22 5.59 -6.62L7.2 -6.27C8.97 -5.9 9.6 -5.45 9.6 -4.73C9.6 -3.93 8.86 -3.37 7.48 -3.37C5.8 -3.37 4.82 -4.16 4.75 -5.63H0.62C0.64 -1.61 3.36 0.19 7.54 0.19ZM14.65 0H19.5L20.38 -3.07H25.3L26.23 0H31.15L25.76 -16.01H19.83ZM21.31 -6.32C21.87 -8.27 22.32 -10.36 22.76 -12.45C23.24 -10.36 23.76 -8.27 24.34 -6.32ZM38.68 0.19C42.73 0.19 45.17 -1.56 45.17 -4.73C45.17 -7.15 43.7 -8.87 40.16 -9.62L38.85 -9.9C37.34 -10.23 36.71 -10.67 36.71 -11.43C36.71 -12.14 37.3 -12.65 38.64 -12.65C40.05 -12.65 40.71 -12.04 40.79 -11H44.96C44.93 -14.14 42.52 -16.22 38.64 -16.22C34.84 -16.22 32.17 -14.17 32.17 -11.13C32.17 -8.63 33.9 -7.22 36.73 -6.62L38.34 -6.27C40.11 -5.9 40.74 -5.45 40.74 -4.73C40.74 -3.93 40 -3.37 38.62 -3.37C36.94 -3.37 35.96 -4.16 35.89 -5.63H31.76C31.79 -1.61 34.5 0.19 38.68 0.19Z";

/**
 * The exclamation mark after SAS: the owner's daughter's silhouette, traced from a
 * photo (outline only, no features), standing over the dot.
 */
const SILHOUETTE = "M8.21 99.71C5.72 98.74 4.30 96.94 3.08 93.20C2.42 91.17 2.35 91.00 1.61 90.12C0.09 88.28 -0.37 85.95 0.51 84.46C0.85 83.88 2.91 81.90 4.57 80.56C9.88 76.25 10.22 75.68 10.23 70.99C10.24 68.85 10.24 68.85 9.48 67.15C8.08 64.02 7.66 61.56 7.66 56.62C7.66 53.95 7.46 52.78 6.65 50.65C5.58 47.85 5.38 46.65 5.60 44.57C5.75 43.15 5.74 43.00 5.37 41.61C4.86 39.70 4.87 38.85 5.44 37.20C5.79 36.19 5.89 35.62 5.89 34.77C5.90 32.82 6.11 31.91 6.97 30.07C9.80 24.05 10.07 22.80 10.31 14.21C10.46 8.65 10.50 8.09 10.84 7.03C11.29 5.66 13.19 3.42 14.80 2.39C15.37 2.02 16.21 1.43 16.68 1.08C17.87 0.16 18.34 0.00 19.85 0.00C22.52 0.00 23.51 0.51 25.13 2.72C27.30 5.69 27.49 6.17 27.69 9.43C27.91 12.86 28.04 13.53 28.86 15.30C29.85 17.43 29.91 17.73 30.00 21.41C30.09 25.06 30.04 25.46 29.12 27.74C28.48 29.34 28.38 30.39 28.70 31.82C28.79 32.19 28.93 33.42 29.01 34.55C29.10 35.68 29.20 36.70 29.24 36.82C29.27 36.94 29.40 37.87 29.53 38.88C29.65 39.89 29.92 41.55 30.11 42.56C30.82 46.27 31.07 48.86 31.07 52.67C31.07 54.29 31.15 56.48 31.24 57.53C31.52 60.78 31.51 60.88 30.74 62.53C29.80 64.54 29.78 64.82 30.32 67.02C31.18 70.48 31.10 72.64 30.04 74.84C29.71 75.54 29.33 76.66 29.17 77.42C28.68 79.71 28.40 79.94 25.78 80.20C22.71 80.51 21.32 81.24 20.45 83.01C19.46 85.01 20.09 87.61 21.98 89.36C24.42 91.63 24.59 91.88 24.59 93.24C24.60 95.97 23.16 97.01 19.09 97.22C14.80 97.44 14.79 97.45 12.53 99.18C11.39 100.05 9.63 100.27 8.21 99.71Z";

/** The No SAS Business mark: "SAS!" on a blue rounded square, with a light-blue check for "done right". */
export function SasMark({ size = 32, title }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title} focusable="false">
      <rect width="64" height="64" rx="14" fill="#1d4ed8" />
      <path d={SAS_LETTERS} fill="#ffffff" transform="translate(4 40.5) scale(0.95)" />
      <path d={SILHOUETTE} fill="#ffffff" transform="translate(51.1 10) scale(0.26)" />
      <circle cx="55.2" cy="39" r="2.3" fill="#ffffff" />
      <path d="M10 49 L21 52 L44 45" fill="none" stroke="#93c5fd" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The name, with some sass: a light "No", a bold blue "SAS" on a swoosh, and "Business". Reads as plain text. */
export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`wordmark ${className}`.trim()}>
      <span className="wm-no">No</span> <span className="wm-sas">SAS</span> <span className="wm-biz">Business</span>
    </span>
  );
}

/** The tagline. */
export const TAGLINE = "All business. No SAS.";

/** Mark plus the words "No SAS Business". */
export function SasLogo({ size = 32 }: { size?: number }) {
  return (
    <span className="sas-logo">
      <SasMark size={size} />
      <Wordmark className="sas-logo-text" />
    </span>
  );
}

/** Small attribution at the bottom of the screen and on each business's own pages: the logo and "Powered by No SAS Business". */
export function PoweredBy() {
  return (
    <p className="powered-by">
      <SasMark size={24} />
      <span>
        Powered by <Wordmark />
      </span>
    </p>
  );
}
