"""Tests for Flake Generate Animation (#434): video size and frame count per
family, and the core node pipeline each family runs. The core nodes are stubs
that record their calls; flake_anim_nodes and full_flake_node are the real
modules, loaded like test_anim_preset_nodes.py."""
import importlib.util
import json
import os
import sys
import types

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PKG = "_fpkg_anim_generate"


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
    for name in ("comfy", "comfy.sd", "comfy.utils", "comfy.model_management", "comfy.cli_args", "comfy.ldm",
                 "comfy.ldm.modules", "comfy.ldm.modules.attention", "comfy_api", "comfy_api.latest"):
        sys.modules.setdefault(name, types.ModuleType(name))
    sys.modules["comfy.cli_args"].args = types.SimpleNamespace(disable_metadata=False)
    mm = sys.modules["comfy.model_management"]
    mm.EXTRA_RESERVED_VRAM = 100
    sys.modules["comfy"].model_management = mm
    # As registered on a machine with Comfy Kitchen and Sage but no Sage 3 / Flash.
    attention = sys.modules["comfy.ldm.modules.attention"]
    attention.REGISTERED_ATTENTION_FUNCTIONS = {name: f"attention_{name}" for name in ("comfy_kitchen_int8", "sage", "pytorch", "split")}
    attention.get_attention_function = lambda name: attention.REGISTERED_ATTENTION_FUNCTIONS[name]
    sys.modules["comfy"].ldm = sys.modules["comfy.ldm"]
    sys.modules["comfy.ldm"].modules = sys.modules["comfy.ldm.modules"]
    sys.modules["comfy.ldm.modules"].attention = attention
    sys.modules["comfy_api.latest"].io = types.SimpleNamespace(
        Hidden=types.SimpleNamespace(prompt="PROMPT", extra_pnginfo="EXTRA_PNGINFO"))

    nodes = types.ModuleType("nodes")
    for attr in ("CLIPTextEncode", "EmptyLatentImage", "ControlNetApplyAdvanced", "ControlNetLoader", "LoraLoader"):
        setattr(nodes, attr, object)
    sys.modules["nodes"] = nodes

    pkg = types.ModuleType(PKG)
    pkg.__path__ = [ROOT]
    sys.modules[PKG] = pkg
    compose = types.ModuleType(f"{PKG}.flake_compose")
    compose._load_lora = compose._load_cn_image = None
    sys.modules[f"{PKG}.flake_compose"] = compose

    _load("flake_io")
    _load("full_flake_node")
    return nodes, mm, _load("flake_anim_nodes")


nodes, mm, anim = _setup()
CALLS = []


@pytest.fixture(autouse=True)
def _output_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(anim.folder_paths, "get_output_directory", lambda: str(tmp_path), raising=False)


class _Out:
    def __init__(self, *result, ui=None):
        self.result, self.ui = result, ui


def _v1(name, method):
    """A legacy node: instance method returning a 1-tuple of its name."""
    def run(*args, **kwargs):
        CALLS.append((name, args, kwargs, mm.EXTRA_RESERVED_VRAM))
        return (name,)
    return lambda: types.SimpleNamespace(**{method: run})


def _v3(name, outputs=1):
    """A V3 node: ``execute`` returning a NodeOutput-like result."""
    def execute(*args, **kwargs):
        CALLS.append((name, args, kwargs, mm.EXTRA_RESERVED_VRAM))
        return _Out(*([name] if outputs == 1 else [f"{name}{i}" for i in range(outputs)]))
    return types.SimpleNamespace(execute=execute)


def _save_video():
    def prepare(v3_data):
        def execute(*args):
            CALLS.append(("SaveVideo", args, v3_data["hidden_inputs"], mm.EXTRA_RESERVED_VRAM))
            return _Out(ui=types.SimpleNamespace(as_dict=lambda: {
                "images": [{"filename": "clip_00001_.mp4", "subfolder": "video", "type": "output"}]}))
        return types.SimpleNamespace(execute=execute)
    return types.SimpleNamespace(PREPARE_CLASS_CLONE=prepare)


nodes.NODE_CLASS_MAPPINGS = {
    "ModelSamplingSD3": _v1("ModelSamplingSD3", "patch"),
    "CLIPTextEncode": _v1("CLIPTextEncode", "encode"),
    "KSamplerAdvanced": _v1("KSamplerAdvanced", "sample"),
    "KSampler": _v1("KSampler", "sample"),
    "VAEDecode": _v1("VAEDecode", "decode"),
    "WanImageToVideo": _v3("WanImageToVideo", 3),
    "MiniMaxH3SigmaShift": _v3("MiniMaxH3SigmaShift"),
    "MiniMaxH3ImageToVideo": _v3("MiniMaxH3ImageToVideo", 2),
    "VAEDecodeAudio": _v3("VAEDecodeAudio"),
    "UpscaleModelLoader": _v3("UpscaleModelLoader"),
    "ImageUpscaleWithModel": _v3("ImageUpscaleWithModel"),
    "FrameInterpolationModelLoader": _v3("FrameInterpolationModelLoader"),
    "FrameInterpolate": _v3("FrameInterpolate"),
    "CreateVideo": _v3("CreateVideo"),
    "SaveVideo": _save_video(),
}

IMAGE = types.SimpleNamespace(shape=(1, 600, 800, 3))


def _data(family, **preset):
    base = dict(steps=4, cfg=1.0, sampler="euler", scheduler="simple", fps=16, duration=5.0, resolution="720p",
                shift_high=5.0, shift_low=3.0, refiner_step=2, shift_video=10.0, shift_audio=3.0)
    models = {"high": "high", "low": "low"} if family == "wan22" else {"model": "model"}
    return {
        "family": family, "preset": {**base, **preset}, "models": models,
        "clip": "clip", "vae": "vae", "audio_vae": "audio_vae" if family == "mh3" else None,
        "image": IMAGE, "pos_text": "fennec ears twitch", "neg_text": "blurry",
        "filename_state": {"preset": "", "stems": [f"video/{family}/", "fennec"]},
    }


def _run(data, **kw):
    CALLS.clear()
    return anim.FlakeGenerateAnimation().execute(data, 7, prompt={"1": {}}, extra_pnginfo={"workflow": {}}, **kw)


def _call(name):
    return [c for c in CALLS if c[0] == name]


def test_video_size_keeps_aspect_at_the_preset_short_edge():
    assert anim._video_size(IMAGE, "720p", 16) == (960, 720)
    assert anim._video_size(IMAGE, "720p", 32) == (960, 704)
    assert anim._video_size(IMAGE, "580p", 32) == (768, 576)
    assert anim._video_size(types.SimpleNamespace(shape=(1, 1920, 1080, 3)), "480p", 16) == (480, 848)


def test_timing_per_family():
    assert anim._timing("wan22", {"duration": 5.0, "fps": 16}) == (81, 16)
    assert anim._timing("wan22", {"duration": 3.0, "fps": 24}) == (73, 24)
    assert anim._timing("mh3", {"duration": 5.0, "fps": 30}) == (120, 24)


def test_wan22_pipeline(tmp_path):
    out = _run(_data("wan22"))
    assert [c[1][1] for c in _call("ModelSamplingSD3")] == [5.0, 3.0]
    assert [c[1][1] for c in _call("CLIPTextEncode")] == ["fennec ears twitch", "blurry"]
    (_, args, kwargs, _), = _call("WanImageToVideo")
    assert args[2:] == ("vae", 960, 720, 81, 1) and kwargs == {"start_image": IMAGE}
    high, low = _call("KSamplerAdvanced")
    assert high[1] == ("ModelSamplingSD3", "enable", 7, 4, 1.0, "euler", "simple",
                       "WanImageToVideo0", "WanImageToVideo1", "WanImageToVideo2", 0, 2, "enable")
    assert low[1][1:3] == ("disable", 7) and low[1][9:] == ("KSamplerAdvanced", 2, 10000, "disable")
    (_, args, _, _), = _call("CreateVideo")
    assert args == ("VAEDecode", 16, None)
    (_, args, hidden, _), = _call("SaveVideo")
    assert args[0] == "CreateVideo" and args[1].startswith("video/wan22/") and args[1].endswith("_fennec")
    assert args[2] == "mp4" and hidden == {"PROMPT": None, "EXTRA_PNGINFO": None}
    with open(tmp_path / "video" / ".flake_metadata" / "clip_00001_.mp4.json", encoding="utf-8") as f:
        assert json.load(f) == {"prompt": {"1": {}}, "workflow": {}}
    assert out["ui"] == {"flake_videos": [{"filename": "clip_00001_.mp4", "subfolder": "video", "type": "output"}],
                         "seed": [7]}


def test_disable_metadata_writes_no_sidecar(tmp_path, monkeypatch):
    monkeypatch.setattr(anim.args, "disable_metadata", True)
    _run(_data("wan22"))
    assert not (tmp_path / "video" / ".flake_metadata").exists()


def test_mh3_pipeline_decodes_audio():
    _run(_data("mh3", fps=30))
    (_, args, _, _), = _call("MiniMaxH3SigmaShift")
    assert args == ("model", 10.0, 3.0)
    (_, args, kwargs, _), = _call("MiniMaxH3ImageToVideo")
    assert args == ("clip", "vae", "fennec ears twitch", 960, 704, 120) and kwargs == {"first_frame": IMAGE}
    (_, args, kwargs, _), = _call("KSampler")
    assert args[:3] == ("MiniMaxH3SigmaShift", 7, 4) and args[6:] == ("MiniMaxH3ImageToVideo0", "CLIPTextEncode", "MiniMaxH3ImageToVideo1")
    assert _call("VAEDecodeAudio")[0][2] == {"vae": "audio_vae", "samples": "KSampler"}
    assert _call("CreateVideo")[0][1] == ("VAEDecode", 24, "VAEDecodeAudio")


def test_headroom_applies_only_while_sampling():
    _run(_data("mh3"), use_headroom=True, headroom=2.0, upscale=True, upscale_model="4x.pth")
    assert _call("KSampler")[0][3] == 100 + 2 * 1024 ** 3
    assert _call("VAEDecodeAudio")[0][3] == 100 + 2 * 1024 ** 3
    assert _call("ImageUpscaleWithModel")[0][3] == 100
    assert mm.EXTRA_RESERVED_VRAM == 100


def test_upscale_and_interpolation_double_the_fps():
    _run(_data("wan22"), upscale=True, upscale_model="4x.pth", interpolate=True, interpolation_model="rife.pth")
    assert _call("UpscaleModelLoader")[0][1] == ("4x.pth",)
    assert _call("ImageUpscaleWithModel")[0][1] == ("UpscaleModelLoader", "VAEDecode")
    assert _call("FrameInterpolate")[0][1] == ("FrameInterpolationModelLoader", "ImageUpscaleWithModel", 2)
    assert _call("CreateVideo")[0][1] == ("FrameInterpolate", 32, None)


def test_toggles_off_ignore_their_models_and_headroom():
    _run(_data("wan22"), upscale_model="4x.pth", interpolation_model="rife.pth", headroom=2.0)
    assert _call("KSamplerAdvanced")[0][3] == 100
    assert not _call("UpscaleModelLoader") and not _call("FrameInterpolationModelLoader")
    assert _call("CreateVideo")[0][1] == ("VAEDecode", 16, None)


@pytest.mark.parametrize("toggle", ["upscale", "interpolate"])
def test_toggle_on_without_a_model_is_a_clear_error(toggle):
    with pytest.raises(ValueError, match="is on but no"):
        _run(_data("wan22"), **{toggle: True})
    assert CALLS == []


def test_missing_image_is_a_clear_error():
    data = _data("wan22")
    data["image"] = None
    with pytest.raises(ValueError, match="Flake Animate Stack/Combo grid item"):
        _run(data)
    assert CALLS == []


class _Model:
    def __init__(self, name, attention=None):
        self.name, self.attention = name, attention

    def clone(self):
        return _Model(self.name, self.attention)

    def set_model_optimized_attention(self, func):
        self.attention = func


def test_attention_options_list_the_registered_backends():
    options, extra = anim.FlakeGenerateAnimation.INPUT_TYPES()["optional"]["attention"]
    assert options == ["default", "PyTorch", "Comfy Kitchen INT8", "Sage"] and extra["default"] == "default"


def test_attention_patches_clones_of_both_wan22_models():
    data = _data("wan22")
    data["models"] = {"high": _Model("high"), "low": _Model("low")}
    _run(data, attention="Sage")
    high, low = [c[1][0] for c in _call("ModelSamplingSD3")]
    assert (high.name, high.attention) == ("high", "attention_sage")
    assert (low.name, low.attention) == ("low", "attention_sage")
    assert all(m.attention is None for m in data["models"].values())


def test_default_attention_keeps_the_models():
    data = _data("mh3")
    data["models"] = {"model": _Model("model")}
    _run(data)
    assert _call("MiniMaxH3SigmaShift")[0][1][0] is data["models"]["model"]


def test_caption_replaces_the_positive_prompt():
    out = _run(_data("wan22"), caption="a fennec girl waves at the camera")
    assert [c[1][1] for c in _call("CLIPTextEncode")] == ["a fennec girl waves at the camera", "blurry"]
    assert out["ui"]["flake_caption"] == ["a fennec girl waves at the camera"]
    _run(_data("mh3"), caption="she hums")
    assert _call("MiniMaxH3ImageToVideo")[0][1][2] == "she hums"
    assert "flake_caption" not in _run(_data("mh3"))["ui"]


# Caption pre-pass (#483): inline flakes, a toggler switching an upstream option.
FOX = {"inline": True, "content": {"prompt": {"positive": "fox girl", "negative": "static"},
                                   "prompt_options": [{"name": "tails", "positive": "nine tails", "default": True}]}}
CLOSE = {"inline": True, "content": {"prompt": {"positive": "close-up"}, "toggler": "-tails"}}


def _anim_preset(name, caption_model, **kw):
    base = dict(steps=4, cfg=1.0, sampler="euler", scheduler="simple", clip_type="WAN", fps=16, duration=5.0,
                resolution="720p", family="wan22", positive=" a fennec girl ", negative="blurry")
    return anim.flake_io.AnimPreset(name=name, caption_model=caption_model, **{**base, **kw})


@pytest.fixture
def caption_env(monkeypatch):
    presets = {p.name: p for p in (
        _anim_preset("wan", "qwen3vl_8b.safetensors"),
        _anim_preset("mh3", "qwen3vl_4b.safetensors", family="mh3", caption_instruction="Be brief."),
        _anim_preset("wan_too", "qwen3vl_8b.safetensors", positive="tail wag"),
        _anim_preset("none", None),
    )}
    monkeypatch.setattr(anim.flake_io, "load_anim_preset", lambda name: presets[name])
    monkeypatch.setattr(anim, "_resolve_model_name", lambda category, name: f"{category}/{name}")
    monkeypatch.setattr(anim, "_load_cn_image", lambda ref: f"loaded:{ref}")
    loads = []

    def load_clip(name, type):
        loads.append((name, type))
        return (f"clip:{name}",)

    def generate(clip, prompt, max_length, sampling_mode, **kw):
        CALLS.append(("TextGenerate", (clip, prompt, max_length, sampling_mode), kw, None))
        return _Out(f" {clip} | {prompt} \n", "")

    monkeypatch.setitem(nodes.NODE_CLASS_MAPPINGS, "CLIPLoader", lambda: types.SimpleNamespace(load_clip=load_clip))
    monkeypatch.setitem(nodes.NODE_CLASS_MAPPINGS, "TextGenerate", types.SimpleNamespace(execute=generate))
    CALLS.clear()
    return loads


def _caption(jobs):
    return anim.FlakeAnimCaption().execute(json.dumps(jobs))["ui"]["flake_captions"]


def test_caption_direction_text_matches_the_chain(caption_env):
    chain = [json.dumps([FOX]), json.dumps([CLOSE])]
    data = {"pos_text": "a fennec girl", "neg_text": "blurry", "models": {}, "image": None,
            "filename_state": {"stems": [], "loras": []}}
    for flakes_json in chain:
        data = anim.FlakeAnimStack().execute("Wan 2.2", data, flakes_json)[0]
    assert data["pos_text"] == "a fennec girl BREAK fox girl BREAK close-up"
    assert _caption([{"preset": "wan", "flakes": chain, "image": "fennec.png"}]) == [
        f"clip:text_encoders/qwen3vl_8b.safetensors | {data['pos_text']}"]


def test_caption_loads_each_model_once_and_keeps_job_order(caption_env):
    captions = _caption([
        {"preset": "wan", "flakes": [], "image": "a.png"},
        {"preset": "mh3", "flakes": [json.dumps([FOX])], "image": "b.png"},
        {"preset": "wan_too", "flakes": [], "image": "c.png"},
    ])
    assert caption_env == [("text_encoders/qwen3vl_8b.safetensors", "stable_diffusion"),
                           ("text_encoders/qwen3vl_4b.safetensors", "stable_diffusion")]
    assert captions == ["clip:text_encoders/qwen3vl_8b.safetensors | a fennec girl",
                        "clip:text_encoders/qwen3vl_4b.safetensors | a fennec girl BREAK fox girl, nine tails",
                        "clip:text_encoders/qwen3vl_8b.safetensors | tail wag"]
    calls = _call("TextGenerate")
    assert [c[2]["image"] for c in calls] == ["loaded:a.png", "loaded:c.png", "loaded:b.png"]
    assert calls[2][2]["system_prompt"] == "Be brief."
    assert calls[0][2]["system_prompt"].startswith("You write the video prompt for Wan 2.2")
    assert all(c[2]["thinking"] is False and c[1][3]["sampling_mode"] == "on" for c in calls)


def test_caption_without_caption_model_is_a_clear_error(caption_env):
    with pytest.raises(ValueError, match="'none' has no Caption model"):
        _caption([{"preset": "wan", "flakes": [], "image": "a.png"}, {"preset": "none", "flakes": [], "image": "b.png"}])
    assert caption_env == []


def test_caption_job_without_image_is_a_clear_error(caption_env):
    with pytest.raises(ValueError, match="job 1 .* no start image"):
        _caption([{"preset": "wan", "flakes": []}])


def test_empty_caption_is_a_clear_error(caption_env, monkeypatch):
    monkeypatch.setitem(nodes.NODE_CLASS_MAPPINGS, "TextGenerate",
                        types.SimpleNamespace(execute=lambda *a, **kw: _Out("  ", "")))
    with pytest.raises(ValueError, match="empty caption"):
        _caption([{"preset": "wan", "flakes": [], "image": "a.png"}])
