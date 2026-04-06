import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import url from "node:url";

const host = "127.0.0.1";
const port = Number(process.env.PORT || 4173);
const rootDir = path.dirname(url.fileURLToPath(import.meta.url));

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

const securityHeaders = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

function safePathname(requestPath) {
  const cleanPath = requestPath === "/" ? "/index.html" : requestPath;
  const normalized = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, "");
  return path.join(rootDir, normalized);
}

async function handler(req, res) {
  const requestUrl = new URL(req.url, `http://${req.headers.host}`);
  const filePath = safePathname(requestUrl.pathname);

  try {
    const file = await fs.readFile(filePath);
    const extension = path.extname(filePath);
    res.writeHead(200, {
      "Content-Type": contentTypes[extension] || "application/octet-stream",
      ...securityHeaders,
    });
    res.end(file);
  } catch (error) {
    if (requestUrl.pathname !== "/" && requestUrl.pathname !== "/index.html") {
      res.writeHead(404, {
        "Content-Type": "text/plain; charset=utf-8",
        ...securityHeaders,
      });
      res.end("Not found");
      return;
    }

    const fallback = await fs.readFile(path.join(rootDir, "index.html"));
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      ...securityHeaders,
    });
    res.end(fallback);
  }
}

http.createServer(handler).listen(port, host, () => {
  console.log(`viewtfplan running at http://${host}:${port}`);
});
