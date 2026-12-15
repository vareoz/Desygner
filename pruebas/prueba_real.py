import base64, json, sys, time, urllib.request
BASE = "http://127.0.0.1:4747"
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
    with urllib.request.urlopen(req, timeout=3600) as r:
        buf = b""
        while True:
            chunk = r.read1(65536)
            if not chunk: break
            buf += chunk
            while b"\n\n" in buf:
                block, buf = buf.split(b"\n\n", 1)
                for line in block.split(b"\n"):
                    if line.startswith(b"data: "):
                        yield json.loads(line[6:])
def follow(pid, run, t0):
    deltas = 0
    for e in stream(pid, run):
        t = e["t"]; dt = time.time() - t0
        if t == "delta": deltas += 1; continue
        if t == "message":
            m = e["message"]
            extra = {k: m[k] for k in ("version", "scoreBefore", "scoreAfter", "status", "error", "errorKind", "duration") if m.get(k) is not None}
            u = m.get("usage") or {}
            print("  [%6.1fs] MSG %s/%s %s tokens=%s\n            %r" % (dt, m["role"], m.get("kind"), extra, u.get("total_tokens"), (m["text"] or "")[:400]))
        elif t == "tool":
            if e.get("state") != "ACTIVE": print("  [%6.1fs] tool %-12s %-5s %s %s" % (dt, e["name"], e["state"], e.get("path") or e.get("command") or "", ("ERR: " + e["error"][:120]) if e.get("error") else ""))
        elif t == "reference":
            r = e["reference"]; print("  [%6.1fs] reference %dx%d px @%sx -> %dx%d css, paso %d, piezas %d, colores %d" % (dt, r["pxWidth"], r["pxHeight"], r["dpr"], r["width"], r["height"], r["step"], len(r["tiles"]), len(r["palette"])))
        elif t in ("file", "thumb"): pass
        else:
            print("  [%6.1fs] %s %s" % (dt, t, json.dumps({k: v for k, v in e.items() if k not in ("t",)}, ensure_ascii=False)[:200]))
    print("  deltas de texto:", deltas)
mode = sys.argv[1]
t0 = time.time()
if mode == "create":
    body = json.load(open(sys.argv[2]))
    if len(sys.argv) > 3:
        ref = open(sys.argv[3], "rb").read()
        body["reference"] = {"name": sys.argv[3].split("/")[-1], "dataUrl": "data:image/png;base64," + base64.b64encode(ref).decode(), "dpr": body.pop("dpr", None)}
    code, out = call("POST", "/api/projects", body)
    if code >= 300: sys.exit("ERROR %s %s" % (code, out))
    pid = out["project"]["id"]; run = out["project"]["run"]["id"]
    print("proyecto", pid, "| modelo", out["project"]["model"])
elif mode == "message":
    pid = sys.argv[2]
    code, out = call("POST", "/api/projects/%s/messages" % pid, json.load(open(sys.argv[3])))
    if code >= 300: sys.exit("ERROR %s %s" % (code, out))
    run = out["runId"]
elif mode == "refine":
    pid = sys.argv[2]
    code, out = call("POST", "/api/projects/%s/refine" % pid, {"passes": int(sys.argv[3])})
    if code >= 300: sys.exit("ERROR %s %s" % (code, out))
    run = out["runId"]
follow(pid, run, t0)
code, out = call("GET", "/api/projects/" + pid)
p = out["project"]
print("RESUMEN:", p["name"], "| versiones", [(v["n"], v["kind"], (v.get("score") or {}).get("detail")) for v in p["versions"]], "| actual", p["currentVersion"], "| score", p.get("score"), "| archivos", [(f["path"], f["size"]) for f in p["files"]])
print("PID=" + pid)
