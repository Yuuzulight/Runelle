"""Exercise installed native Stage-6 LSP via byte-framed pipes without a PATH."""
import json
import os
import pathlib
import subprocess
import sys
import tempfile


def frame(packet):
    if isinstance(packet, bytes):
        raw = packet
    else:
        raw = json.dumps(packet, ensure_ascii=False).encode()
    return b"Content-Length: %d\r\n\r\n" % len(raw) + raw


def rpc(method, i=None, **params):
    packet = dict(jsonrpc="2.0", method=method, params=params)
    if i is not None:
        packet["id"] = i
    return frame(packet)


def decode(raw):
    messages = []
    while raw:
        header, raw = raw.split(b"\r\n\r\n", 1)
        assert header.startswith(b"Content-Length: ")
        length = int(header.split(b": ")[1])
        assert 0 < length <= min(len(raw), 1048576)
        messages.append(json.loads(raw[:length]))
        raw = raw[length:]
    return messages


def run(binary, cwd, data, exit_code=0, args=()):
    # Windows process startup needs SystemRoot, even with an absolute exe.
    # Keep binary pipes and omit all search paths on every host.
    env = {"PATH": ""}
    if os.name == "nt":
        env["SystemRoot"] = os.environ["SystemRoot"]
    proc = subprocess.run([binary, "--stdio", *args], env=env, cwd=cwd,
                          input=data, capture_output=True, timeout=10)
    assert proc.returncode == exit_code and not proc.stderr, proc
    return decode(proc.stdout)


def effects_and_rename(binary, root, uri):
    # Recursive pair reaches the same leaf via two different paths. Strings,
    # comments and unannotated helpers do not create extra violations.
    source = """spell
//@still
//@faults io
art fetch(p: str) -> Handle { return again(p) }
art again(p: str) -> Handle { fetch(p) return read(p) }
//@invokes heap
art read(p: str) -> Handle { return r6_file_read(p) }
//@pure
art keep(x: i64) -> i64 { /* 🌙 x */ bind local: i64 = x return local }
"""
    doc = dict(uri=uri, version=1)
    def configure(value):
        return rpc("workspace/didChangeConfiguration",
                   settings={"runelle": {"lsp": {"enableEffectDiagnostics": value}}})

    changes = [rpc("initialize", 0, initializationOptions={"enableEffectDiagnostics": False}),
               rpc("textDocument/didOpen", textDocument=dict(doc, text=source)),
               configure("true"), configure(True), configure(True), configure(False),
               rpc("shutdown", 1), rpc("exit")]
    batches = [m["params"] for m in run(binary, root, b"".join(changes)) if "method" in m]
    assert [len(m["diagnostics"]) for m in batches] == [0, 3, 0]
    assert all(m["uri"] == uri and m["version"] == 1 for m in batches)

    versioned = dict(workspace=dict(workspaceEdit=dict(documentChanges=True)))
    text = source.splitlines()[8]
    units = lambda pos: len(text[:pos].encode("utf-16-le")) // 2
    query = dict(textDocument=doc, position=dict(line=8, character=units(text.rindex("local"))))
    data = [
        rpc("initialize", 0, capabilities=versioned),
        rpc("textDocument/didOpen", textDocument=dict(doc, text=source)),
        rpc("textDocument/prepareRename", 1, **query),
        rpc("textDocument/rename", 2, **query, newName="counter"),
        rpc("textDocument/rename", 3, **query, newName="x"),
        rpc("textDocument/rename", 4, **query, newName="geis"),
        rpc("textDocument/rename", 5, **query, newName="not valid"),
        rpc("textDocument/didChange", textDocument=dict(doc, version=2),
            contentChanges=[dict(text=source.replace("bind local", "bind local: i64 = x bind local"))]),
        rpc("textDocument/rename", 6, **query, newName="counter"),
        rpc("textDocument/prepareRename", 7, textDocument=dict(doc, version=2),
            position=dict(line=8, character=units(text.index("local")))),
        rpc("shutdown", 8),
        rpc("exit"),
    ]
    messages = run(binary, root, b"".join(data))
    replies = {m["id"]: m for m in messages if "id" in m}
    diagnostics = [m["params"]["diagnostics"] for m in messages if "method" in m]
    assert len(diagnostics) == 2
    for batch in diagnostics:
        assert [(d["code"], d["range"]["start"]["line"]) for d in batch] == [
            ("PureViolation", 3), ("UndeclaredFault", 3), ("UndeclaredCapability", 6)]
        assert all(d["data"]["leafLine"] == 6 and d["data"]["callChainText"] == "r6_file_read" for d in batch)
        assert batch[1]["data"]["missingFault"] == "bounds"
    assert replies[0]["result"]["capabilities"]["renameProvider"]["prepareProvider"]
    assert replies[1]["result"]["placeholder"] == "local"
    change, = replies[2]["result"]["documentChanges"]
    assert change["textDocument"] == doc
    assert [edit["range"]["start"]["character"] for edit in change["edits"]] == [
        units(text.index("local")), units(text.rindex("local"))]
    assert all(edit["newText"] == "counter" for edit in change["edits"])
    assert all(replies[i]["error"]["code"] == -32602 for i in (3, 4, 5, 7))
    assert replies[6]["error"]["code"] == -32801


def indexed_modules(binary, root):
    lib = root / "pricing #1.runelle"
    provider = "module prices\r\nexport fn charge(x: i64) -> i64 { return x }\r\n"
    lib.write_bytes(provider.encode())
    main = (root / "client.runelle").as_uri()
    uri = lib.as_uri()
    client = "program\r\nimport prices.charge\r\nfn main() -> i64 { /* 🌙 */ return charge(1i64) }\r\n"
    prefix = client.splitlines()[2].split("charge")[0]
    query = dict(textDocument=dict(uri=main, version=2),
                 position=dict(line=2, character=len(prefix.encode("utf-16-le")) // 2))
    caps = dict(workspace=dict(workspaceEdit=dict(documentChanges=True)))

    def opened(path, text, version):
        return rpc("textDocument/didOpen", textDocument=dict(uri=path, version=version, text=text))

    def session(*requests, args=()):
        packets = [rpc("initialize", 0, capabilities=caps, initializationOptions={"modules": [uri]}),
                   opened(main, client, 2), *requests, rpc("shutdown", 99), rpc("exit")]
        responses = run(binary, root, b"".join(packets), args=args)
        return {m["id"]: m for m in responses if "id" in m}

    def rename(i, name="priceOf", **kw):
        return rpc("textDocument/rename", i, **query, newName=name, **kw)

    def definition(i):
        return rpc("textDocument/definition", i, **query)

    assert session(definition(1))[1]["result"] is None
    opt = ["--open-module-rename"]
    args = opt + ["--module", str(lib)]
    result = session(definition(1), rename(2),
                     rpc("textDocument/references", 3, **query, context={"includeDeclaration": True}),
                     opened(uri, provider.replace("charge", "cost"), 3), definition(4),
                     opened(uri, provider.replace("prices", "other"), 4), definition(5),
                     rpc("textDocument/didClose", textDocument=dict(uri=uri)), definition(6),
                     rpc("workspace/symbol", 7, query="charge"), args=args)
    assert result[1]["result"]["uri"] == uri and result[1]["result"] == result[6]["result"]
    assert result[2]["error"]["code"] == -32602
    assert len(result[3]["result"]) == 3 and result[1]["result"] in result[3]["result"]
    assert result[4]["result"] is None and result[5]["result"] is None
    assert result[7]["result"][0]["location"]["uri"] == uri

    overflow = session(opened(uri, provider + "0 " * 33000, 4), definition(1), args=args)
    assert overflow[1]["result"] is None

    opened_lib = opened(uri, provider, 5)
    assert session(opened_lib, rename(1))[1]["error"]["code"] == -32602
    shadow = "fn shadow(charge: i64) -> i64 { return charge }\n"
    versions = {uri: 5, main: 2}
    result = session(opened_lib, rpc("textDocument/prepareRename", 1, **query),
                     rename(2, openVersions=versions), rename(3, "x"), rename(4, "geis"),
                     rename(5, "bad.name"), opened(uri, provider + shadow, 6),
                     rename(6, openVersions=versions), rename(7), opened(uri, provider + "{", 7),
                     rename(8), opened(uri, provider, 8), rename(9), definition(10), args=opt)
    assert result[1]["result"]["placeholder"] == "charge"
    edits = result[2]["result"]["documentChanges"]
    assert [d["textDocument"] for d in edits] == [dict(uri=p, version=versions[p]) for p in sorted(versions)]
    by_path = {d["textDocument"]["uri"]: d["edits"] for d in edits}
    assert len(by_path[uri]) == 1 and len(by_path[main]) == 2
    assert by_path[main][1]["range"]["start"] == query["position"]
    assert all(e["newText"] == "priceOf" for d in edits for e in d["edits"])
    for i in [3, 4, 5, 7, 8]:
        assert result[i]["error"]["code"] == -32602
    assert result[6]["error"]["code"] == -32801
    assert result[9]["result"]["documentChanges"][1]["textDocument"]["version"] == 8
    assert result[10]["result"] == dict(uri=uri, range=by_path[uri][0]["range"])
    assert lib.read_bytes() == provider.encode() and list(root.iterdir()) == [lib]
    for bad in [lib.name, str(root), str(root / "missing.runelle")]:
        assert not run(binary, root, b"", 2, ["--module", bad])
    assert not run(binary, root, b"", 2, args + ["--module", str(lib)])
    link = root / "linked.runelle"
    try:
        link.symlink_to(lib)
    except OSError:
        if os.name != "nt":
            raise
    else:
        assert not run(binary, root, b"", 2, ["--module", str(link)])
        link.unlink()
    # Effects flow through two startup snapshots. Neither receives editor diagnostics.
    helper = root / "helper.runelle"
    helper.write_bytes(b"module helper\nexport fn output(x: i64) -> i64 { return r6_print_i64(x) }\n")
    lib.write_bytes(b"module prices\nimport helper\nexport fn charge(x: i64) -> i64 { return output(x) }\n")
    packets = [rpc("initialize", 0), opened(main, client.replace("fn main", "//@pure\nfn main"), 2),
               rpc("shutdown", 1), rpc("exit")]
    info = [m["params"] for m in run(binary, root, b"".join(packets),
                                      args=args + ["--module", str(helper)]) if "method" in m]
    assert len(info) == 1 and info[0]["uri"] == main
    assert info[0]["diagnostics"][0]["relatedInformation"][0]["location"]["uri"] == helper.as_uri()
    helper.unlink()
    for bad in [b"\xff", b"program", provider.encode() + b"/*", provider.encode() + b" " * 262144]:
        lib.write_bytes(bad)
        assert not run(binary, root, b"", 2, args)
        assert lib.read_bytes() == bad
    lib.unlink()


def modules(binary, root):
    def path(name):
        return (root / (name + ".runelle")).as_uri()

    def opened(name, text):
        return rpc("textDocument/didOpen", textDocument=dict(uri=path(name), text=text, version=1))

    def changed(name, text, version):
        return rpc("textDocument/didChange", textDocument=dict(uri=path(name), version=version),
                   contentChanges=[dict(text=text)])

    def at(name, line, start):
        return dict(textDocument=dict(uri=path(name)), position=dict(line=line, character=start))

    provider = ('module leaf\r\nextern fn r6_print_i64(x: i64) -> i64\r\n'
                'pub fn logval(x: i64) -> i64 { return r6_print_i64(x) }\r\n'
                'fn secret() -> i64 { return 9i64 }\r\n'
                'export struct Vec { value: i64 }\r\n'
                'export service Tick { fn now() -> i64 }\r\n')
    mid = ('domain bridge\naccess leaf\n'
           'manifest art send(x: i64) -> i64 { return logval(x) }\n'
           'grant art echo() -> i64 { return 3i64 }\n')
    consumer = ('program\nimport bridge\n//@pure\nfn main() -> i64 { /* 🌙 */ return send(echo()) }\n'
                'fn shadow(send: i64) -> i64 { return send }\n')
    prefix = consumer.splitlines()[3].split("send")[0]
    column = len(prefix.encode("utf-16-le")) // 2
    use = at("main", 3, column)
    read = ('program\nimport leaf\nfn getVal(v: Vec) -> i64 { return v.value }\n'
            'fn nowTick() -> i64 { return Tick::now() }\n')
    data = [
        rpc("initialize", 0, capabilities={}),
        opened("main", consumer),
        opened("mid", mid),
        opened("leaf", provider),
        rpc("textDocument/definition", 1, **use),
        rpc("textDocument/hover", 2, **use),
        rpc("textDocument/references", 3, **at("mid", 2, 13), context={"includeDeclaration": True}),
        rpc("textDocument/completion", 4, **at("main", 3, column)),
        rpc("textDocument/definition", 5, **at("main", 1, 7)),
        rpc("textDocument/definition", 6, **at("main", 4, consumer.splitlines()[4].rindex("send"))),
        rpc("textDocument/definition", 7, **at("main", 3, column + 5)),
        opened("read", read),
        rpc("textDocument/definition", 8, **at("read", 2, read.splitlines()[2].index("value"))),
        rpc("textDocument/definition", 9, **at("read", 3, read.splitlines()[3].index("now()"))),
        rpc("textDocument/completion", 10, **at("read", 2, read.splitlines()[2].index("value"))),
        rpc("textDocument/completion", 11, **at("read", 1, 7)),
        changed("leaf", provider.replace("return r6_print_i64(x)", "return x"), 3),
        changed("leaf", provider, 2),  # stale
        changed("leaf", provider.replace("pub fn", "fn"), 4),
        changed("leaf", provider.replace("logval", "changed"), 5),
        changed("leaf", provider, 6),
        opened("other", "domain bridge\nmanifest art send() -> i64 { return 0i64 }\n"),
        rpc("textDocument/definition", 12, **use),
        rpc("textDocument/didClose", textDocument=dict(uri=path("other"))),
        opened("extra", "module extra\nexport fn send() -> i64 { return 1i64 }\n"),
        changed("main", consumer + "import extra\n", 2),
        rpc("textDocument/definition", 13, **use),
        changed("main", consumer, 3),
        rpc("textDocument/didClose", textDocument=dict(uri=path("leaf"))),
        rpc("textDocument/definition", 14, **at("mid", 2, mid.splitlines()[2].index("logval"))),
        opened("ops", "domain ops\nmanifest element State { Hot, Cold }\n"
               "manifest foundation Clock { art tick() -> i64 }"),
        opened("user", "spell\naccess ops\nart test(s: State) -> i64 {\n"
               "  channel Clock { unknown: test } { return match s { State::Hot => 1i64 } }\n}"),
        rpc("textDocument/definition", 15, **at("user", 3, len(
            "  channel Clock { unknown: test } { return match s { State::"))),
        changed("ops", "domain ops\nmanifest element State { Hot }\n"
                "manifest foundation Clock { art unknown() -> i64 }", 2),
        changed("ops", "domain ops\nmanifest element State { Hot", 3),
        rpc("textDocument/definition", 16, **at("user", 2, 12)),
        rpc("shutdown", 17),
        rpc("exit"),
    ]
    messages = run(binary, root, b"".join(data))
    res = {m["id"]: m["result"] for m in messages if "id" in m}
    assert res[1]["uri"] == path("mid") and res[1]["range"]["start"] == dict(line=2, character=13)
    hover = res[2]["contents"]["value"]
    assert "bridge" in hover and "manifest art send(x: i64) -> i64" in hover and "Capability: io" in hover, hover
    assert [x["uri"] for x in res[3]] == [path("main"), path("mid")]
    assert res[3][0]["range"]["start"]["character"] == column
    symbols = {x["label"] for x in res[4]["items"]}
    assert {"send", "echo"} <= symbols and not {"logval", "secret"} & symbols
    assert res[5]["uri"] == path("mid") and res[5]["range"]["start"]["line"] == 0
    assert res[6]["uri"] == path("main") and res[6]["range"]["start"]["line"] == 4
    assert res[7]["uri"] == path("mid") and res[7]["range"]["start"]["line"] == 3
    assert res[8]["uri"] == path("leaf") and res[8]["range"]["start"]["line"] == 4
    assert res[9]["uri"] == path("leaf") and res[9]["range"]["start"]["line"] == 5
    assert [item["label"] for item in res[10]["items"]] == ["value"]
    assert [item["label"] for item in res[11]["items"]] == ["bridge", "leaf"]
    assert res[12] is None and res[13] is None and res[14] is None
    diags = [m["params"] for m in messages if "method" in m]
    codes = lambda n: [[d["code"] for d in p["diagnostics"]] for p in diags if p["uri"] == path(n)]
    assert codes("mid") == [["MissingModule"], [], ["PrivateExport"], ["MissingExport"], [], ["MissingModule"]], codes("mid")
    assert codes("main") == [["MissingModule"], [], ["PureViolation"], [], ["PureViolation"],
                             ["AmbiguousModule"], ["PureViolation"], ["AmbiguousImport"],
                             ["PureViolation"], []], codes("main")
    assert codes("read") == [[], ["MissingModule"]]
    assert codes("user") == [["UnknownServiceOp", "NonExhaustiveMatch"], [], ["MissingModule"]], codes("user")
    assert res[15]["uri"] == path("ops") and res[15]["range"]["start"]["line"] == 1
    assert res[16] is None
    for packet in diags:
        for issue in packet["diagnostics"]:
            if issue["code"] == "PureViolation":
                assert issue["relatedInformation"][0]["location"]["uri"] == path("leaf")
                assert issue["data"]["leafLine"] == 2
    # The same frames give the same diagnostics, references and completion order.
    assert run(binary, root, b"".join(data)) == messages


def nested_bindings(binary, root, uri):
    lines = [
        "program",
        "enum Pair { Left(i64), Right(i64) }",
        "fn sum(x: i64, p: Pair) -> i64 {",
        "  let inc: Fn(i64) -> i64 = |x: i64| -> i64 { x + 1i64 }",
        "  let y: i64 = match p {",
        "    Pair::Left(x) => x,",
        "    Pair::Right(x) => inc(x),",
        "  }",
        "  return x + y",
        "}",
    ]
    doc = dict(uri=uri, version=1)
    data = [
        rpc("initialize", 0, capabilities={}),
        rpc("textDocument/didOpen", textDocument=dict(doc, text="\r\n".join(lines))),
    ]
    for line in [3, 5, 6, 8]:
        data.append(rpc("textDocument/definition", line, textDocument=doc,
                        position=dict(line=line, character=lines[line].rindex("x"))))
    for version, bad in enumerate(["program\nfn broken -> i64 { return 1 }",
                                    'program\nfn f() -> str { return "oops',
                                    "spell\nart f() -> i64 { return 'oops",
                                    "unknown\nfn f() -> i64 { return 1 }"], 2):
        data.append(rpc("textDocument/didChange", textDocument=dict(doc, version=version),
                        contentChanges=[dict(text=bad)]))
        data.append(rpc("textDocument/formatting", 10 + version, textDocument=dict(uri=uri)))
    data.extend([rpc("shutdown", 20), rpc("exit")])
    messages = run(binary, root, b"".join(data))
    replies = {m["id"]: m["result"] for m in messages if "id" in m}
    for line, declaration in [(3, 3), (5, 5), (6, 6), (8, 2)]:
        assert replies[line]["range"]["start"] == dict(line=declaration, character=lines[declaration].index("x"))
    issues = [m["params"]["diagnostics"] for m in messages if "method" in m]
    assert not issues[0]
    assert [batch[0]["code"] for batch in issues[1:]] == ["Syntax", "StringEnd", "Syntax", "Syntax"]
    assert all(replies[version + 10] == [] for version in range(2, 6))


def main(binary):
    with tempfile.TemporaryDirectory(prefix="native lsp ") as root:
        directory = pathlib.Path(root)
        uri = (directory / "β.runelle").as_uri()
        source = 'spell\r\nart id(x:i64)->i64{return x}\r\nart main()->i64{ /* 🌙 */return id(3i64)}\r\n'
        doc = dict(uri=uri, version=1)
        prefix = source.splitlines()[2].split("id(")[0]
        col = len(prefix.encode("utf-16-le")) // 2
        query = dict(textDocument=doc, position=dict(line=2, character=col))
        malformed = 'spell\r\nart main(x:i64 ->i64 { return 0i64 }'
        data = [
            frame(b'{"invalid":}'),
            frame(b'{"duplicate":1,"duplicate":2}'),
            frame(b'{"text":"\\ud800"}'),
            frame(b'{"text":"\xc0\x80"}'),
            rpc("workspace/symbol", 0),
            rpc("initialize", "hello", capabilities={}),
            rpc("initialized"),
            rpc("textDocument/didOpen", textDocument=dict(doc, text=source)),
            rpc("textDocument/definition", 1, **query),
            rpc("textDocument/references", 2, **query, context={"includeDeclaration": False}),
            rpc("textDocument/formatting", 3, textDocument=doc),
            rpc("textDocument/didChange", textDocument=dict(doc, version=3),
                contentChanges=[dict(text=malformed)]),
            rpc("textDocument/didChange", textDocument=dict(doc, version=2),
                contentChanges=[dict(text=source)]),
            rpc("textDocument/hover", 4, **query),
            rpc("textDocument/formatting", 5, textDocument=dict(doc, version=3)),
            rpc("workspace/executeCommand", 6, command="run"),
            rpc("textDocument/didClose", textDocument=dict(uri=uri)),
            rpc("workspace/symbol", 7, query=""),
            rpc("shutdown", 8),
            rpc("exit"),
        ]
        messages = run(binary, directory, b"".join(data))
        assert [m["error"]["code"] for m in messages[:4]] == [-32700] * 4
        assert all(m["jsonrpc"] == "2.0" for m in messages)
        replies = {m["id"]: m for m in messages if "id" in m}
        diagnostics = [m["params"] for m in messages if m.get("method") == "textDocument/publishDiagnostics"]
        assert len(diagnostics) == 3 and not diagnostics[0]["diagnostics"] and not diagnostics[2]["diagnostics"]
        assert diagnostics[1]["version"] == 3 and diagnostics[1]["diagnostics"][0]["code"] == "Syntax"
        assert replies[0]["error"]["code"] == -32002
        assert replies["hello"]["result"]["capabilities"]["textDocumentSync"]["change"] == 1
        assert replies[1]["result"]["range"]["start"] == dict(line=1, character=4)
        assert replies[2]["result"] == [dict(uri=uri, range=dict(
            start=query["position"], end=dict(line=2, character=col + 2)))]
        edit, = replies[3]["result"]
        assert edit["range"]["end"] == dict(line=3, character=0)
        assert edit["newText"].count("\r\n") == 3 and "/* 🌙 */" in edit["newText"]
        assert replies[4]["error"]["code"] == -32801
        assert replies[5]["result"] == [] and replies[6]["error"]["code"] == -32601
        assert replies[7]["result"] == [] and replies[8]["result"] is None
        assert not run(binary, directory, b"Content-Length: 1048577\r\n\r\n", 1)
        assert not run(binary, directory, b"Content-Length: 2\r\nContent-Length: 2\r\n\r\n{}", 1)
        assert not run(binary, directory, b"Content-Length: 99\r\n\r\n{}", 1)
        effects_and_rename(binary, directory, uri)
        modules(binary, directory)
        indexed_modules(binary, directory.resolve())
        nested_bindings(binary, directory, uri)
        assert not list(directory.iterdir())
    print("PASS native LSP stdio, CRLF/UTF-16, versions, format, versioned rename, imports, snapshots and effects")


if __name__ == "__main__":
    main(str(pathlib.Path(sys.argv[1]).resolve()))
