"""One private loopback server. The host owns its lifetime via stdin."""

import json
import os
import secrets
import sys
import tempfile
import threading
from importlib.util import find_spec


def serve(runtime_dir):
    # Keep Jupyter's temporary config and cookie files inside our lifetime.
    tempfile.tempdir = runtime_dir
    # Do not inherit another server's authentication, extensions or gateway.
    for name in list(os.environ):
        if name.startswith("JUPYTER_"):
            del os.environ[name]
    os.environ.update(
        JUPYTER_NO_CONFIG="1",
        JUPYTER_RUNTIME_DIR=runtime_dir,
        JUPYTER_DATA_DIR=runtime_dir,
        IPYTHONDIR=os.path.join(runtime_dir, "ipython"),
    )
    from jupyter_server import version_info
    if version_info[0] < 2:
        print(json.dumps({"missing": ["jupyter_server>=2"]}), flush=True)
        sys.exit(1)
    from jupyter_server.serverapp import ServerApp
    from tornado.httpserver import HTTPServer
    from tornado.netutil import bind_sockets
    from traitlets.config import Config

    config = Config()
    config.IdentityProvider.token = secrets.token_urlsafe(32)
    config.ServerApp.ip = "127.0.0.1"
    config.ServerApp.root_dir = os.getcwd()
    config.ServerApp.open_browser = False
    config.ServerApp.terminals_enabled = False
    if sys.platform == "win32":
        from subprocess import CREATE_NO_WINDOW
        from jupyter_server.services.kernels.kernelmanager import AsyncMappingKernelManager

        # A hidden server does not automatically hide its console children.
        # Pass the flag through the local provisioner, also on kernel restarts.
        class BackgroundKernelManager(AsyncMappingKernelManager):
            async def start_kernel(self, **kwargs):
                kwargs["creationflags"] = kwargs.get("creationflags", 0) | CREATE_NO_WINDOW
                return await super().start_kernel(**kwargs)

        config.ServerApp.kernel_manager_class = BackgroundKernelManager
    # The native python3 spec uses sys.executable from this interpreter.
    # Never resolve a user-wide python3 spec pointing to another environment.
    config.KernelSpecManager.kernel_dirs = []
    config.KernelSpecManager.ensure_native_kernel = True
    app = ServerApp.instance(config=config)
    app.initialize(argv=[], find_extensions=False, new_httpserver=False)
    # Keep the OS-assigned port bound from allocation through serving.
    sockets = bind_sockets(0, app.ip)
    server = HTTPServer(app.web_app)
    server.add_sockets(sockets)
    port = sockets[0].getsockname()[1]

    def shutdown():
        server.stop()
        app.stop()

    def watch_host():
        try:
            os.read(0, 1)
        finally:
            app.io_loop.add_callback(shutdown)

    threading.Thread(target=watch_host, daemon=True).start()
    # A private pipe, never a command line, server-info file or public URL.
    print(json.dumps({"port": port, "token": config.IdentityProvider.token,
                      "pythonPath": sys.executable}), flush=True)
    app.start_ioloop()


if __name__ == "__main__":
    missing = [name for name in ("jupyter_server", "ipykernel") if find_spec(name) is None]
    if missing:
        print(json.dumps({"missing": missing}), flush=True)
        sys.exit(1)
    with tempfile.TemporaryDirectory(prefix="thoughtdag-notebook-") as directory:
        serve(directory)
