"""Tool Belts for Hermes.

Hermes shares one connection to an MCP server between all chats, and the server
is not told which chat is calling. This plugin runs one Tool Belts process for
each conversation instead, so a belt that one chat loads stays in that chat.
"""

import atexit
import json
import os
import shutil
import subprocess
import threading
from pathlib import Path

PREFIX = "toolbelts_"
MAX_PROCESSES = 16
_lock = threading.Lock()
_running = {}


def _command():
    """The installed command, or the one in the repository this file is part of."""
    chosen = os.environ.get("CT_TOOLBELTS_COMMAND")
    if chosen:
        return [chosen]
    here = Path(__file__).resolve()
    if len(here.parents) > 4:
        script = here.parents[4] / "bin" / "ct-toolbelts.mjs"
        if script.is_file():
            return ["node", str(script)]
    found = shutil.which("ct-toolbelts")
    if found:
        return [found]
    raise RuntimeError("The ct-toolbelts command was not found.")


def _ask(message, schema):
    """Shows the question on the surface of the running call. Never raises."""
    try:
        from tools.mcp.elicitation import ask_form, current_form_asker

        asker = current_form_asker()
        if asker is None:
            return {"action": "cancel"}
        outcome = ask_form(asker, "ct-toolbelts", message, schema, lambda: False)
        if outcome.action == "accept":
            return {"action": "accept", "content": outcome.content or {}}
        return {"action": "decline" if outcome.action == "decline" else "cancel"}
    except Exception:  # A question that can't be shown is not a yes.
        return {"action": "cancel"}


class _Server:
    def __init__(self, args):
        self.lock = threading.Lock()
        self.last_id = 0
        self.process = subprocess.Popen(
            [*_command(), "serve", "--agent", "hermes", *args],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )

    def request(self, method, params, ask=None):
        with self.lock:
            self.last_id += 1
            wanted = self.last_id
            self._send({"id": wanted, "method": method, "params": params})
            for line in self.process.stdout:
                try:
                    message = json.loads(line)
                except ValueError:
                    continue
                if message.get("method") == "elicitation/create":
                    form = message.get("params") or {}
                    answer = (
                        ask(form.get("message", ""), form.get("requestedSchema") or {})
                        if ask
                        else {"action": "cancel"}
                    )
                    self._send({"id": message["id"], "result": answer})
                elif message.get("id") == wanted:
                    if "error" in message:
                        raise RuntimeError(message["error"].get("message", "Failed."))
                    return message["result"]
            raise RuntimeError("Tool Belts stopped.")

    def _send(self, message):
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        self.process.stdin.flush()

    def alive(self):
        return self.process.poll() is None

    def stop(self):
        try:
            self.process.stdin.close()
        except OSError:
            pass


def _stop_all():
    with _lock:
        servers = list(_running.values())
        _running.clear()
    for server in servers:
        server.stop()


def _server_for(conversation):
    with _lock:
        server = _running.pop(conversation, None)
        if server is not None and server.alive():
            _running[conversation] = server  # The newest is last.
            return server
        # Its belts are saved, so a stopped conversation continues where it was.
        while len(_running) >= MAX_PROCESSES:
            idle = next((k for k, s in _running.items() if not s.lock.locked()), None)
            if idle is None:
                break
            _running.pop(idle).stop()
        server = _Server(["--session", conversation])
        _running[conversation] = server
    server.request(
        "initialize",
        {
            "protocolVersion": "2025-11-25",
            "capabilities": {"elicitation": {"form": {}}},
            "clientInfo": {"name": "ct-toolbelts-hermes", "version": "0.0.0"},
        },
    )
    return server


def _handler(name):
    def handle(args, **context):
        try:
            # Hermes fills these in. The model has no way to set them.
            conversation = context.get("conversation_id") or context.get("session_id")
            if not isinstance(conversation, str) or not conversation.strip():
                raise RuntimeError("The conversation could not be identified.")
            result = _server_for(conversation).request(
                "tools/call", {"name": name, "arguments": args or {}}, _ask
            )
            text = "\n".join(
                part.get("text", "")
                if part.get("type") == "text"
                else f"[{part.get('type', 'unknown')} result left out]"
                for part in result.get("content", [])
            )
            return json.dumps({"error" if result.get("isError") else "result": text})
        except Exception as error:
            return json.dumps({"error": str(error)})

    return handle


def register(ctx):
    tools = json.loads((Path(__file__).parent / "tools.json").read_text("utf-8"))
    for tool in tools:
        name = PREFIX + tool["name"]
        ctx.register_tool(
            name=name,
            toolset="toolbelts",
            schema={
                "name": name,
                "description": tool["description"],
                "parameters": tool["inputSchema"],
            },
            handler=_handler(tool["name"]),
        )
    atexit.register(_stop_all)
