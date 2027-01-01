"""Exercise installed native Stage-6 LSP via byte-framed pipes without a PATH."""
import json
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


def run(binary, cwd, data, exit_code=0):
    proc = subprocess.run([binary, "--stdio"], env={"PATH": ""}, cwd=cwd,
                          input=data, capture_output=True, timeout=10)
    assert proc.returncode == exit_code and not proc.stderr, proc
    return decode(proc.stdout)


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
        assert not list(directory.iterdir())
    print("PASS native LSP protocol, CRLF/UTF-16 positions, versions, formatter and refusals")


if __name__ == "__main__":
    main(str(pathlib.Path(sys.argv[1]).resolve()))
