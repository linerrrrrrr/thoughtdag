"""Run a canvas's explicitly submitted Python cells in one interpreter."""
import ast
import json
import linecache
import os
import sys
import traceback
import types


def run_cell(source, scope, number):
    filename = f"<cell {number}>"
    linecache.cache[filename] = (len(source), None, source.splitlines(True), filename)
    module = ast.parse(source, filename)
    final = module.body.pop() if module.body and isinstance(module.body[-1], ast.Expr) else None
    exec(compile(module, filename, "exec"), scope)
    if final is not None:
        sys.displayhook(eval(compile(ast.Expression(final.value), filename, "eval"), scope))


def main():
    # Keep the control channel out of input() and of subprocesses started by cells.
    requests = os.fdopen(os.dup(0), "r", encoding="utf-8")
    with open(os.devnull, "rb") as empty:
        os.dup2(empty.fileno(), 0)
    os.dup2(1, 2)
    reply = os.dup(1)
    # A cell can import its neighbours in the canvas working directory.
    sys.path[0] = ""
    module = types.ModuleType("__main__")
    sys.modules["__main__"] = module
    for number, line in enumerate(requests, 1):
        request = json.loads(line)
        code = 0
        try:
            run_cell(request["source"], module.__dict__, number)
        except BaseException as error:
            code = 1
            tb = error.__traceback__
            while tb and tb.tb_frame.f_code.co_filename == __file__:
                tb = tb.tb_next
            traceback.print_exception(type(error), error, tb)
        finally:
            for stream in (sys.stdout, sys.stderr):
                try:
                    stream.flush()
                except (AttributeError, ValueError, OSError):
                    pass
        os.write(reply, f"\x00{request['id']}:{code}\x00".encode("ascii"))


if __name__ == "__main__":
    main()
