"""Downloads the source art listed in tools/assets.txt (Poly Haven, CC0) into assets-src/.
Every Poly Haven file is verified against its published MD5. Re-running skips finished files."""
import concurrent.futures as cf, hashlib, json, pathlib, urllib.request
ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "assets-src"
UA = {"User-Agent": "asset-fetch/1.0"}
def get(u): return urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=180).read()
def files_for(kind, name):
    f = json.loads(get(f"https://api.polyhaven.com/files/{name}"))
    if kind == "tex":
        return [(f[m]["2k"]["jpg"], f"tex/{name}/{o}.jpg") for m, o in (("Diffuse", "diff"), ("nor_gl", "nor"), ("arm", "arm"))]
    if kind == "hdri": return [(f["hdri"]["4k"]["hdr"], f"hdri/{name}.hdr")]
    g = f["gltf"]["1k"]["gltf"]
    return [(g, f"model/{name}/{name}.gltf")] + [(v, f"model/{name}/{p}") for p, v in g.get("include", {}).items()]
def fetch(e, rel):
    p = (OUT / rel).resolve()
    if not p.is_relative_to(OUT): raise ValueError(f"unsafe path {rel}")
    if p.exists() and hashlib.md5(p.read_bytes()).hexdigest() == e["md5"]: return 0
    for attempt in range(4):
        try:
            b = get(e["url"])
            if hashlib.md5(b).hexdigest() == e["md5"]: break
        except OSError as err: print("retry", rel, err)
    else: raise RuntimeError(f"failed {rel}")
    p.parent.mkdir(parents=True, exist_ok=True); p.write_bytes(b); return len(b)
jobs = [j for l in (ROOT / "tools/assets.txt").read_text().splitlines() if l.strip() and l[0] != "#"
        for n in l.split()[1:] for j in files_for(l.split()[0], n)]
with cf.ThreadPoolExecutor(6) as ex: total = sum(ex.map(lambda j: fetch(*j), jobs))
s = OUT / "model/Soldier.glb"
if not s.exists():
    s.write_bytes(get("https://raw.githubusercontent.com/mrdoob/three.js/r180/examples/models/gltf/Soldier.glb"))
print(f"done: {len(jobs)} files, {total/1e6:.0f} MB fetched")
