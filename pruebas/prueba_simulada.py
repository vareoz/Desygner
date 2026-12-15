import base64, json, sys, time, urllib.request
BASE = "http://127.0.0.1:4790"
def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={"X-Trazo": "1", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")
def stream(pid, run):
    req = urllib.request.Request(BASE + "/api/projects/%s/events?run=%s&from=0" % (pid, run))
    with urllib.request.urlopen(req, timeout=300) as r:
        buf = b""
        while True:
            chunk = r.read1(65536) if hasattr(r, "read1") else r.read(1024)
            if not chunk: break
            buf += chunk
            while b"\n\n" in buf:
                block, buf = buf.split(b"\n\n", 1)
                for line in block.split(b"\n"):
                    if line.startswith(b"data: "):
                        yield json.loads(line[6:])
ref = open(sys.argv[1], "rb").read()
t0 = time.time()
code, out = call("POST", "/api/projects", {"template": "recreate", "text": "Es una tarjeta de precios.", "passes": 1,
    "reference": {"name": "captura koru.png", "dataUrl": "data:image/png;base64," + base64.b64encode(ref).decode(), "dpr": 2}})
print("crear:", code, out.get("error") or out["project"]["name"])
proj = out["project"]; pid = proj["id"]
deltas = 0
for e in stream(pid, proj["run"]["id"]):
    t = e["t"]
    if t == "delta": deltas += 1; continue
    if t == "message":
        m = e["message"]; print("  [%5.1fs] message %s/%s: %r %s" % (time.time()-t0, m["role"], m.get("kind"), m["text"][:60], {k: m[k] for k in ("version","scoreBefore","scoreAfter","status") if k in m}))
    elif t == "reference":
        r = e["reference"]; print("  [%5.1fs] reference %dx%d px @%sx -> %dx%d css, step %d, tiles %d, paleta %d colores" % (time.time()-t0, r["pxWidth"], r["pxHeight"], r["dpr"], r["width"], r["height"], r["step"], len(r["tiles"]), len(r["palette"])))
        for c in r["palette"][:8]: print("        ", c)
    else:
        print("  [%5.1fs] %s %s" % (time.time()-t0, t, json.dumps({k: v for k, v in e.items() if k != "t"}, ensure_ascii=False)[:170]))
print("deltas:", deltas)
code, out = call("GET", "/api/projects/" + pid)
p = out["project"]
print("proyecto:", p["name"], "| modo", p["mode"], "| viewport", p["viewport"], "| score", p["score"], "| versiones", [(v["n"], v["kind"], (v.get("score") or {}).get("detail")) for v in p["versions"]], "| actual", p["currentVersion"])
print("archivos:", p["files"])
print(pid)
