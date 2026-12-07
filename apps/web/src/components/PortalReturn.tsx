/** "Back to your portal" on the visit and forms pages, when the client came from their portal. */
export function PortalReturn() {
  let path: string | null = null;
  try {
    path = sessionStorage.getItem("sas-portal-return");
  } catch {
    path = null;
  }
  if (!path || !/^\/portal\/[a-z0-9-]+$/.test(path)) return null;
  return (
    <a className="btn btn-secondary" href={path} style={{ justifySelf: "start" }}>
      Back to your client portal
    </a>
  );
}
