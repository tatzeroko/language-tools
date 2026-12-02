"""Compares certain metadata links with Python's XML parser. Usage: links-check.py <project> < links-dump output"""
import os, re, sys, collections
import xml.etree.ElementTree as ET

root = sys.argv[1]
ours, possible, misplaced = collections.defaultdict(set), collections.defaultdict(set), 0
for line in sys.stdin:
    f, target, how, bad = line.rstrip("\n").split("\t")
    (ours if how == "certain" else possible)[f].add(target)
    misplaced += bad == "MISPLACED"
clean = lambda v: re.sub(r"%%%\w+%%%", "", (v or "").strip())
tag = lambda e: e.tag.rsplit("}", 1)[-1]
kid = lambda e, n: next((clean(c.text) for c in e if tag(c) == n and clean(c.text)), None)
def expect(path, tree):
    out, name = set(), os.path.basename(path)
    kind = re.sub(r"-meta\.xml$", "", name).rsplit(".", 1)[-1]
    if kind in ("permissionset", "profile"):
        for e in tree.iter():
            if tag(e) == "apexClass" and clean(e.text): out.add("class:" + clean(e.text))
            if tag(e) == "fieldPermissions" and kid(e, "field"): out.add("field:" + kid(e, "field"))
            if tag(e) == "objectPermissions" and kid(e, "object"): out.add("object:" + kid(e, "object"))
    elif kind == "layout":
        obj = name.split("-")[0]
        # Fields of a related list belong to the list's child object, which a custom
        # list names as Child.Lookup; standard lists do not say, so they are left out.
        in_lists = set()
        for rl in tree.iter():
            if tag(rl) != "relatedLists": continue
            child = (kid(rl, "relatedList") or "").split(".")
            for c in rl:
                in_lists.add(id(c))
                if tag(c) == "fields" and len(child) == 2 and re.fullmatch(r"\w+", clean(c.text)): out.add(f"field:{child[0]}.{clean(c.text)}")
        for e in tree.iter():
            v = clean(e.text)
            if tag(e) in ("field", "fields") and id(e) not in in_lists and re.fullmatch(r"\w+", v): out.add(f"field:{obj}.{v}")
            if tag(e) == "relatedList" and "." in v: out.add("field:" + v)
            if tag(e) == "targetObject" and v: out.add("object:" + v)
    elif kind == "flow":
        for e in tree.iter():
            v = clean(e.text)
            if tag(e) == "actionCalls" and kid(e, "actionType") == "apex": out.add("class:" + kid(e, "actionName"))
            if tag(e) == "actionCalls" and kid(e, "actionType") == "flow": out.add("flow:" + kid(e, "actionName"))
            if tag(e) == "apexClass" and v: out.add("class:" + v)
            if tag(e) in ("object", "objectType") and v: out.add("object:" + v)
            if re.match(r"^record|^start$", tag(e)) and kid(e, "object"):
                for d in e.iter():
                    if tag(d) == "field" and re.fullmatch(r"\w+", clean(d.text)): out.add(f"field:{kid(e,'object')}.{clean(d.text)}")
    elif kind == "flexipage":
        obj = next((clean(e.text) for e in tree.iter() if tag(e) == "sobjectType"), None)
        for e in tree.iter():
            v = clean(e.text)
            if tag(e) == "componentName" and v: out.add("component:" + (v.replace(":", "/") if ":" in v else "c/" + v))
            if tag(e) == "fieldItem" and v.startswith("Record.") and "." not in v[7:] and obj: out.add(f"field:{obj}.{v[7:]}")
            if tag(e) == "sobjectType" and v: out.add("object:" + v)
    else: return None
    return {t.lower() for t in out if re.fullmatch(r"[\w./*:]+", t)}
n = collections.Counter(); shown = 0
for d, dirs, files in os.walk(root):
    dirs[:] = [x for x in dirs if not x.startswith(".") and x not in ("node_modules", "coverage", "dist", "__mocks__")]
    for f in files:
        p = os.path.join(d, f); rel = os.path.relpath(p, root)
        if not re.search(r"\.(permissionset|profile|layout|flow|flexipage)(-meta\.xml)?$", f): continue
        try: tree = ET.parse(p).getroot()
        except ET.ParseError: n["unparsable"] += 1; continue
        want = expect(p, tree)
        if want is None: continue
        got = ours.get(rel, set()); n["files"] += 1; n["expected"] += len(want); n["missing"] += len(want - got); n["extra"] += len(got - want)
        for t in sorted((want - got) | (got - want))[:2]:
            if shown < 12: shown += 1; print("  ", "MISSING" if t in want else "EXTRA", rel[-70:], t)
print(os.path.basename(root), dict(n), "misplaced", misplaced, "possible", sum(map(len, possible.values())))
