import ast
import io
import json
import sys
import tokenize

DOCSTRING_DECORATORS = {
    "click": {"command", "group"},
    "rich_click": {"command", "group"},
    "typer": {"command", "callback"},
    "invoke": {"task"},
    "mcp": {"tool", "resource", "prompt"},
    "fastmcp": {"tool", "resource", "prompt"},
    "fastapi": {"get", "post", "put", "patch", "delete", "head", "options", "trace", "api_route"},
    "langchain": {"tool"},
    "langchain_core": {"tool"},
    "crewai": {"tool"},
    "smolagents": {"tool"},
    "strands": {"tool"},
    "agents": {"function_tool"},
    "pydantic_ai": {"tool", "tool_plain"},
    "anthropic": {"beta_tool", "beta_async_tool"},
}
FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
DOCUMENTED = (ast.Module, ast.ClassDef, *FUNCTIONS)


def imported_packages(tree):
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            yield from (alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
            yield node.module.split(".")[0]


def last_name(node):
    if isinstance(node, ast.Call):
        return last_name(node.func)
    return node.attr if isinstance(node, ast.Attribute) else getattr(node, "id", None)


def documented_names_read(tree):
    for node in ast.walk(tree):
        if isinstance(node, ast.Attribute) and node.attr == "__doc__":
            yield last_name(node.value)
        elif isinstance(node, ast.Call) and last_name(node) == "getdoc" and node.args:
            yield last_name(node.args[0])


def reads_module_docstring(tree):
    return any(isinstance(node, ast.Name) and node.id == "__doc__" and isinstance(node.ctx, ast.Load) for node in ast.walk(tree))


def docstring_of(node):
    first = node.body[0] if node.body else None
    return first if is_bare_string(first) else None


def is_bare_string(node):
    return isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str)


def docstrings_read_at_run_time(tree, decorators):
    names_read = set(documented_names_read(tree))
    registering = set(decorators).union(*(DOCSTRING_DECORATORS.get(package, set()) for package in imported_packages(tree)))
    for node in ast.walk(tree):
        if not isinstance(node, DOCUMENTED):
            continue
        if isinstance(node, ast.Module):
            read = reads_module_docstring(tree)
        else:
            reads_itself = isinstance(node, ast.ClassDef) and bool({"self", "cls", "__class__"} & set(documented_names_read(node)))
            read = node.name in names_read or reads_itself or any(last_name(d) in registering for d in node.decorator_list)
        if read:
            yield docstring_of(node)


def prose_strings(text, decorators):
    tree = ast.parse(text)
    read = {id(node) for node in docstrings_read_at_run_time(tree, decorators)}
    for node in ast.walk(tree):
        if is_bare_string(node) and id(node) not in read:
            yield {"line": node.lineno, "raw": ast.get_source_segment(text, node), "language": "docstring"}


def hash_comments(source):
    for token in tokenize.tokenize(io.BytesIO(source).readline):
        if token.type == tokenize.COMMENT:
            yield {"line": token.start[0], "raw": token.string}


def read_comments(file, decorators):
    comments = []
    try:
        with open(file, "rb") as opened:
            source = opened.read()
        encoding, _ = tokenize.detect_encoding(io.BytesIO(source).readline)
        for comment in hash_comments(source):
            comments.append(comment)
        comments.extend(prose_strings(source.decode(encoding), decorators))
    except (tokenize.TokenError, SyntaxError, UnicodeDecodeError, ValueError) as error:
        return {"file": file, "comments": comments, "unreadable": f"python3 could not parse it: {error}"}
    return {"file": file, "comments": sorted(comments, key=lambda comment: comment["line"])}


request = json.load(sys.stdin)
print(json.dumps([read_comments(file, request["decorators"]) for file in request["files"]]))
