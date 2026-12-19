"""Serve only the generated review page, bound to loopback. No write endpoints."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path not in {"/", "/review.html"}:
            self.send_error(404)
            return
        content = (Path(__file__).parent / "private/review.html").read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    server = HTTPServer(("127.0.0.1", 8785), Handler)
    print("Review page: http://127.0.0.1:8785/review.html", flush=True)
    server.serve_forever()
