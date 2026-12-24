// Serves the public website (apps/site/public) for the browser tests, with clean
// URLs (/privacy → privacy.html) as Cloudflare Pages does. The early-list function
// itself is covered by apps/site's own tests; here the tests stand in for it.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp" };

/** Serves one folder of static pages on a port. A missing page gets the folder's 404.html, if it has one. */
function serve(root, port) {
  createServer(async (req, res) => {
    let path = normalize(decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
    if (path.endsWith("/")) path += "index.html";
    if (!extname(path)) path += ".html";
    try {
      const body = await readFile(join(root, path));
      res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" }).end(body);
    } catch {
      const notFound = await readFile(join(root, "404.html")).catch(() => null);
      if (notFound) res.writeHead(404, { "content-type": types[".html"] }).end(notFound);
      else res.writeHead(404).end("Not found");
    }
  }).listen(port);
}

// nosasbusiness.com (apps/site) and the owner's practice site, bcswellnessmhk.com (sites/bcswellnessmhk).
serve(fileURLToPath(new URL("../../site/public/", import.meta.url)), 5175);
serve(fileURLToPath(new URL("../../../sites/bcswellnessmhk/public/", import.meta.url)), 5176);
