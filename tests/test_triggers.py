"""Tests for flake triggers (#489): `trigger:` parses into `Flake.trigger` and
its tag leads the flake's positive, and `_resolve_with_triggers` fills
`<category#n>` placeholders across chained nodes, activating temp-linked and
Activatable flakes only when a placeholder names them. flake_io and
full_flake_node are the real modules, loaded like test_prompt_options.py."""
import importlib.util
import json
import logging
import os
import sys
import types

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PKG = "_fpkg_triggers"


def _load(modname):
    spec = importlib.util.spec_from_file_location(f"{PKG}.{modname}", os.path.join(ROOT, f"{modname}.py"))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[f"{PKG}.{modname}"] = mod
    spec.loader.exec_module(mod)
    return mod


def _setup():
    fp = types.ModuleType("folder_paths")
    fp.get_filename_list = lambda category: []
    fp.get_full_path = lambda category, name: None
    fp.get_folder_paths = lambda category: []
    fp.base_path = os.getcwd()
    fp.folder_names_and_paths = {}
    sys.modules["folder_paths"] = fp
    for name in ("comfy", "comfy.sd", "comfy.utils", "comfy.model_management", "comfy.cli_args",
                 "comfy.ldm", "comfy.ldm.modules", "comfy.ldm.modules.attention", "comfy_api", "comfy_api.latest"):
        sys.modules.setdefault(name, types.ModuleType(name))
    # Other test modules stub these too; only add what is missing.
    if not hasattr(sys.modules["comfy.cli_args"], "args"):
        sys.modules["comfy.cli_args"].args = types.SimpleNamespace(disable_metadata=False)
    if not hasattr(sys.modules["comfy_api.latest"], "io"):
        sys.modules["comfy_api.latest"].io = types.SimpleNamespace()
    nodes = sys.modules.setdefault("nodes", types.ModuleType("nodes"))
    for attr in ("CLIPTextEncode", "EmptyLatentImage", "ControlNetApplyAdvanced", "ControlNetLoader", "LoraLoader"):
        if not hasattr(nodes, attr):
            setattr(nodes, attr, object)
    pkg = types.ModuleType(PKG)
    pkg.__path__ = [ROOT]
    sys.modules[PKG] = pkg
    compose = types.ModuleType(f"{PKG}.flake_compose")
    compose._load_lora = compose._load_cn_image = None
    sys.modules[f"{PKG}.flake_compose"] = compose
    return _load("flake_io"), _load("full_flake_node"), _load("flake_anim_nodes")


fio, ffn, anim = _setup()

FLAKES = {
    "okabe": {"prompt": {"positive": "lab coat"}, "trigger": {"category": "char", "tag": "orintaro"}},
    "suzuha": {"prompt": {"positive": "braid"}, "trigger": {"category": "char", "tag": "samane"},
               "loras": [{"name": "suzuha", "path": "suzuha.safetensors"}]},
    "luffy": {"prompt": {"positive": "straw hat"}, "trigger": {"category": "char", "tag": "luffy"}},
    "duo": {"prompt": {"positive": "left is <char#1>, right is <char#2>"}},
    "solo": {"prompt": {"positive": "standing"}},
    "lamp": {"prompt": {"positive": "glowing"}, "trigger": {"category": "obj", "tag": "lava lamp"}},
    "hug": {"prompt": {"positive": "hugging <obj#1>"}},
    "plain": {"prompt": {"positive": "plain"}},
}


def _load_flake(name):
    if name not in FLAKES:
        raise FileNotFoundError(name)
    return fio._flake_from_raw(name, FLAKES[name])


fio.load_flake = _load_flake


def _chain(*nodes):
    """Run `_resolve_with_triggers` + `_join_prompts` over nodes of grid entries, like chained FlakeStack nodes."""
    pos, parts, triggers, all_flakes = "", None, [], []
    for entries in nodes:
        flakes, triggers = ffn._resolve_with_triggers(json.dumps(entries), triggers)
        pos, _, parts = ffn._join_prompts(pos, "", flakes, parts)
        all_flakes.append(flakes)
    return pos, all_flakes, triggers


def test_trigger_parsing_and_tag_leads_the_positive():
    assert fio._parse_trigger({"trigger": {"category": " char ", "tag": " orintaro "}}) == ("char", "orintaro")
    assert fio._parse_trigger({"trigger": {"category": "char", "tag": ""}}) is None
    assert fio._parse_trigger({}) is None
    assert fio.resolve({"name": "okabe"}).positive == "orintaro, lab coat"
    assert fio.resolve({"name": "plain"}).trigger is None


def test_linked_flake_contributes_its_tag():
    FLAKES["host"] = {"prompt": {"positive": "host"}, "flake_links": [{"target": "okabe"}]}
    assert fio.resolve({"name": "host"}).positive == "host, orintaro, lab coat"


def test_temp_links_activate_only_when_a_placeholder_names_them():
    chars = [{"name": "okabe", "temp_links": [{"name": "suzuha"}, {"name": "luffy"}]}]
    pos, _, triggers = _chain(chars, [{"name": "solo"}])
    assert pos == "orintaro, lab coat BREAK standing"
    assert [t["active"] for t in triggers] == [True, False, False]

    pos, flakes, triggers = _chain(chars, [{"name": "duo"}])
    assert pos == "orintaro, lab coat BREAK left is orintaro, right is samane BREAK samane, braid"
    assert [f.name for f in flakes[1]] == ["duo", "suzuha"]
    assert [t["active"] for t in triggers] == [True, True, False]


def test_activated_flake_loras_are_returned():
    _, flakes, _ = _chain([{"name": "okabe", "temp_links": [{"name": "suzuha"}]}], [{"name": "duo"}])
    assert [lr.path for f in flakes[1] for lr in f.loras] == ["suzuha.safetensors"]


def test_activatable_entry_on_and_off():
    node = [{"name": "okabe"}, {"name": "lamp", "activatable": True}]
    pos, flakes, _ = _chain(node + [{"name": "solo"}])
    assert [f.name for f in flakes[0]] == ["okabe", "solo"]
    pos, flakes, _ = _chain(node, [{"name": "hug"}])
    assert pos == "orintaro, lab coat BREAK hugging lava lamp BREAK lava lamp, glowing"
    assert [f.name for f in flakes[1]] == ["hug", "lamp"]


def test_activated_flakes_placeholders_fill_too():
    FLAKES["bridge"] = {"prompt": {"positive": "with <char#2>"}, "trigger": {"category": "obj", "tag": "bridge"}}
    _, flakes, _ = _chain([{"name": "okabe", "temp_links": [{"name": "suzuha"}]}, {"name": "bridge", "activatable": True}],
                          [{"name": "hug"}])
    assert [(f.name, f.positive) for f in flakes[1]] == [
        ("hug", "hugging bridge"), ("bridge", "bridge, with samane"), ("suzuha", "samane, braid")]


def test_no_double_activation():
    FLAKES["twice"] = {"prompt": {"positive": "<char#2> and <char#2>", "negative": "no <char#2>"}}
    _, flakes, triggers = _chain([{"name": "okabe", "temp_links": [{"name": "suzuha"}]}],
                                 [{"name": "twice"}], [{"name": "duo"}])
    assert [f.name for f in flakes[1]] == ["twice", "suzuha"]
    assert [f.name for f in flakes[2]] == ["duo"]
    assert flakes[1][0].negative == "no samane"


def test_placeholder_on_an_active_flake_only_fills_text():
    _, flakes, _ = _chain([{"name": "okabe"}, {"name": "suzuha"}], [{"name": "duo"}])
    assert [f.name for f in flakes[1]] == ["duo"]
    assert flakes[1][0].positive == "left is orintaro, right is samane"


def test_unmatched_placeholders_are_removed_with_one_warning(caplog):
    FLAKES["odd"] = {"prompt": {"positive": "a, <char#3>, <mob#1>, b"}}
    with caplog.at_level(logging.WARNING):
        pos, _, _ = _chain([{"name": "okabe"}], [{"name": "odd"}])
    assert pos == "orintaro, lab coat BREAK a, b"
    assert [r.getMessage() for r in caplog.records] == ["[flakes] <char#3>, <mob#1> has no matching flake"]


def test_other_angle_brackets_stay_literal():
    FLAKES["lit"] = {"prompt": {"positive": "<lora:x:0.5>, <embedding>, <char#0>, <char#x>"}}
    _, flakes, _ = _chain([{"name": "okabe"}, {"name": "lit"}])
    assert flakes[0][1].positive == "<lora:x:0.5>, <embedding>, <char#0>, <char#x>"


def test_placeholders_in_scheduled_prompts_and_options():
    FLAKES["sched"] = {
        "prompts": [{"positive": "late <char#1>", "schedule": [{"start": 0.5, "strength": 1.0}]}],
        "prompt_options": [{"name": "o", "positive": "near <char#1>", "negative": "far <char#1>", "default": True}],
    }
    _, flakes, _ = _chain([{"name": "okabe"}], [{"name": "sched"}])
    flake = flakes[1][0]
    assert flake.scheduled_prompts[0].positive == "late orintaro"
    assert (flake.options["o"].positive, flake.options["o"].negative) == ("near orintaro", "far orintaro")


def test_bypassed_entries_are_ignored():
    pos, flakes, triggers = _chain(
        [{"name": "okabe", "bypassed": True, "temp_links": [{"name": "suzuha"}]},
         {"name": "lamp", "activatable": True, "bypassed": True}, {"name": "luffy"}],
        [{"name": "duo"}, {"name": "hug"}])
    assert [t["tag"] for t in triggers] == ["luffy"]
    assert pos == "luffy, straw hat BREAK left is luffy, right is BREAK hugging"


def test_missing_temp_link_is_skipped():
    _, _, triggers = _chain([{"name": "okabe", "temp_links": [{"name": "gone"}, {"name": "luffy"}]}])
    assert [t["tag"] for t in triggers] == ["orintaro", "luffy"]


def test_upstream_triggers_are_not_mutated():
    _, _, upstream = _chain([{"name": "okabe", "temp_links": [{"name": "suzuha"}]}])
    ffn._resolve_with_triggers(json.dumps([{"name": "duo"}]), upstream)
    assert [t["active"] for t in upstream] == [True, False]


def test_resolve_chain_tags_and_activated_per_node():
    chain = [[{"name": "okabe", "temp_links": [{"name": "suzuha"}]}, {"name": "lamp", "activatable": True}],
             [{"name": "duo"}], [{"name": "hug"}, {"name": "luffy"}]]
    nodes = ffn._resolve_chain([json.dumps(n) for n in chain])
    assert nodes == [
        {"tags": {"char": ["orintaro", "samane"], "obj": ["lava lamp"]}, "activated": []},
        {"tags": {"char": ["orintaro", "samane"], "obj": ["lava lamp"]}, "activated": [{"name": "suzuha"}]},
        {"tags": {"char": ["orintaro", "samane", "luffy"], "obj": ["lava lamp"]},
         "activated": [{"name": "lamp", "activatable": True}]},
    ]


def test_resolve_chain_stops_at_a_missing_flake():
    chain = [[{"name": "okabe"}], [{"name": "gone"}], [{"name": "luffy"}]]
    assert ffn._resolve_chain([json.dumps(n) for n in chain]) == [{"tags": {"char": ["orintaro"]}, "activated": []}]


def test_anim_stack_and_caption_job_resolve_the_same(monkeypatch):
    chain = [json.dumps([{"name": "okabe", "temp_links": [{"name": "suzuha"}]}]), json.dumps([{"name": "duo"}])]
    monkeypatch.setattr(anim, "_apply_anim_loras", lambda models, loras: (models, [lr.path for lr in loras]))
    data = {"pos_text": "base", "neg_text": "", "models": {}, "image": None, "filename_state": {"stems": [], "loras": []}}
    for flakes_json in chain:
        data = anim.FlakeAnimStack().execute("Wan 2.2", data, flakes_json)[0]
    assert data["pos_text"] == "base BREAK orintaro, lab coat BREAK left is orintaro, right is samane BREAK samane, braid"
    assert data["filename_state"]["loras"] == ["suzuha.safetensors"]

    seen = []

    def generate(clip, prompt, *args, **kwargs):
        seen.append(prompt)
        return types.SimpleNamespace(result=["a caption"])

    monkeypatch.setattr(anim.nodes, "NODE_CLASS_MAPPINGS", {
        "CLIPLoader": lambda: types.SimpleNamespace(load_clip=lambda name, type: (None,)),
        "TextGenerate": types.SimpleNamespace(execute=generate)}, raising=False)
    monkeypatch.setattr(anim, "_load_cn_image", lambda ref: ref)
    monkeypatch.setattr(anim, "_resolve_model_name", lambda category, name: name)
    monkeypatch.setattr(anim.flake_caption, "instruction_for", lambda p: "")
    monkeypatch.setattr(anim.flake_io, "load_anim_preset", lambda name: types.SimpleNamespace(
        name=name, caption_model="cap", positive="base", negative=""))
    anim.FlakeAnimCaption().execute(json.dumps([{"preset": "p", "flakes": chain, "image": "img.png"}]))
    assert seen == [data["pos_text"]]
