"""Runs the Hermes plugin with a stand-in for the parts of Hermes it uses."""
import importlib.util, json, sys, types
from pathlib import Path

plugin, answers = Path(sys.argv[1]), json.loads(sys.argv[2])
asked = []


class Outcome:
    def __init__(self, action, content=None):
        self.action, self.content = action, content


def ask_form(asker, server, message, schema, ended):
    asked.append({"message": message, "choices": schema["properties"]["answer"]["enum"]})
    answer = answers.pop(0)
    if answer == "crash":
        raise RuntimeError("no screen")
    return Outcome("accept", {"answer": answer}) if answer else Outcome("cancel")


for name in ("tools", "tools.mcp", "tools.mcp.elicitation"):
    sys.modules[name] = types.ModuleType(name)
form = sys.modules["tools.mcp.elicitation"]
form.ask_form, form.current_form_asker = ask_form, lambda: None if answers == ["nobody"] else object()

spec = importlib.util.spec_from_file_location("belts", plugin / "__init__.py", submodule_search_locations=[str(plugin)])
belts = importlib.util.module_from_spec(spec)
spec.loader.exec_module(belts)
tools = {}


class Context:
    def register_tool(self, name, toolset, schema, handler):
        assert schema["name"] == name
        tools[name] = handler


belts.register(Context())
results = []
for step in json.load(sys.stdin):
    results.append(json.loads(tools["toolbelts_" + step["tool"]](step.get("args", {}), **step.get("context", {}))))
print(json.dumps({"tools": list(tools), "asked": asked, "results": results, "processes": len(belts._running)}))
