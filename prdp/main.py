from fastapi import FastAPI, HTTPException, Query
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List, Dict, Any, Optional
import json
import re
import mimetypes
from pathlib import Path
from datetime import datetime, timezone
import httpx

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")

app = FastAPI(title="FMPT Board")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = Path(__file__).parent
DATA_DIR = BASE_DIR / "data"
PROJECTS_DIR = DATA_DIR / "projects"
STATIC_DIR = BASE_DIR / "static"


class ProjectCreate(BaseModel):
    name: str


class ProjectUpdate(BaseModel):
    name: Optional[str] = None
    nodes: Optional[List[Dict[str, Any]]] = None
    edges: Optional[List[Dict[str, Any]]] = None


class BoardData(BaseModel):
    nodes: List[Dict[str, Any]]
    edges: List[Dict[str, Any]]


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def read_project(project_id: str) -> dict:
    path = PROJECTS_DIR / f"{project_id}.json"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Project not found")
    return json.loads(path.read_text(encoding="utf-8"))


def write_project(data: dict):
    PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
    path = PROJECTS_DIR / f"{data['id']}.json"
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")


# ── Projects CRUD ─────────────────────────────────────────

@app.get("/api/projects")
def list_projects():
    PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
    projects = []
    for f in sorted(PROJECTS_DIR.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            projects.append({
                "id": data["id"],
                "name": data.get("name", "Untitled"),
                "created_at": data.get("created_at", ""),
                "updated_at": data.get("updated_at", ""),
                "node_count": len(data.get("nodes", [])),
                "edge_count": len(data.get("edges", [])),
            })
        except (json.JSONDecodeError, KeyError):
            continue
    return projects


@app.post("/api/projects")
def create_project(body: ProjectCreate):
    import hashlib, time
    project_id = hashlib.md5(f"{time.time()}{body.name}".encode()).hexdigest()[:12]
    ts = now_iso()
    data = {
        "id": project_id,
        "name": body.name,
        "created_at": ts,
        "updated_at": ts,
        "nodes": [],
        "edges": [],
    }
    write_project(data)
    return data


@app.get("/api/projects/{project_id}")
def get_project(project_id: str):
    return read_project(project_id)


@app.put("/api/projects/{project_id}")
def save_project(project_id: str, body: BoardData):
    existing = read_project(project_id)
    existing["nodes"] = body.nodes
    existing["edges"] = body.edges
    existing["updated_at"] = now_iso()
    write_project(existing)
    return {"status": "saved"}


@app.patch("/api/projects/{project_id}")
def update_project_meta(project_id: str, body: ProjectUpdate):
    existing = read_project(project_id)
    if body.name is not None:
        existing["name"] = body.name
    existing["updated_at"] = now_iso()
    write_project(existing)
    return {"status": "updated"}


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str):
    path = PROJECTS_DIR / f"{project_id}.json"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Project not found")
    path.unlink()
    return {"status": "deleted"}


# ── Browser proxy (strips X-Frame-Options so sites load in iframe) ──

STRIP_HEADERS = {
    "x-frame-options",
    "content-security-policy",
    "content-security-policy-report-only",
}

LINK_INTERCEPTOR = """
<script>
(function(){
  document.addEventListener('click', function(e) {
    var a = e.target.closest('a[href]');
    if (!a) return;
    var href = a.href;
    if (!href || href.startsWith('javascript:') || href.startsWith('#')) return;
    if (a.target === '_blank') a.removeAttribute('target');
    e.preventDefault();
    window.location.href = '/api/proxy?url=' + encodeURIComponent(href);
  }, true);

  var origSubmit = HTMLFormElement.prototype.submit;
  document.addEventListener('submit', function(e) {
    var form = e.target;
    if (form.method && form.method.toLowerCase() === 'get' && form.action) {
      e.preventDefault();
      var fd = new FormData(form);
      var params = new URLSearchParams(fd).toString();
      var url = form.action + (form.action.includes('?') ? '&' : '?') + params;
      window.location.href = '/api/proxy?url=' + encodeURIComponent(url);
    }
  }, true);
})();
</script>
"""


@app.get("/api/proxy")
async def proxy_page(url: str = Query(...)):
    if not url.startswith(("http://", "https://")):
        raise HTTPException(400, "URL must start with http:// or https://")

    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                       "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }

    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=15) as client:
            resp = await client.get(url, headers=headers)
    except httpx.RequestError as exc:
        raise HTTPException(502, f"Failed to fetch: {exc}")

    resp_headers = {}
    for k, v in resp.headers.multi_items():
        if k.lower() not in STRIP_HEADERS and k.lower() != "transfer-encoding":
            resp_headers[k] = v

    content_type = resp.headers.get("content-type", "")
    body = resp.content

    if "text/html" in content_type:
        text = body.decode("utf-8", errors="replace")
        base_tag = f'<base href="{url}">'
        if "<head" in text:
            text = re.sub(r"(<head[^>]*>)", rf"\1{base_tag}", text, count=1, flags=re.I)
        else:
            text = base_tag + text
        if "</body>" in text.lower():
            text = text.replace("</body>", LINK_INTERCEPTOR + "</body>")
            text = text.replace("</BODY>", LINK_INTERCEPTOR + "</BODY>")
        else:
            text += LINK_INTERCEPTOR
        body = text.encode("utf-8")
        resp_headers.pop("content-length", None)
        resp_headers.pop("Content-Length", None)

    return Response(content=body, status_code=resp.status_code,
                    media_type=content_type.split(";")[0] if content_type else None,
                    headers=resp_headers)


# ── Serve frontend ────────────────────────────────────────

@app.get("/")
def serve_index():
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/", StaticFiles(directory=str(STATIC_DIR)), name="static")
