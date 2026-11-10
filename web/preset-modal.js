import { openOverlay } from "./modal.js";
import {
    css, makeButton, makeComfyLabel, makeComfyInput,
    makeComfyDropdown, makeSearchableDropdown, makeChipMultiSelect, makeComfySlider,
    makeTextarea, makeHoverRemoveWrapper, attachAutoGrow,
    familyFolder, familyFromFolder, familySpec, ensureFamilies, ANIM_DIR,
} from "./utils.js";
import { fetchPreset, invalidatePresets, fetchPresetRootIndex, fetchCheckpoints, fetchEmbeddings, inputImageUrl, fetchAnimFamilies, fetchAnimFamily } from "./api.js";
import { openFileBrowser, IMAGE_ROOTS, makeImageDropTarget } from "./pickers.js";
import { pickFlakeTarget, renderLoraList, serializeLoras, normalizeLinks, renderLinkList, serializeLinks } from "./list-editors.js";
import { app } from "../../scripts/app.js";

// Animate preset fields per family folder: model files [key, label, browse type]
// and the numbers shown when the family has a default for them.
const ANIM_MODEL_FIELDS = {
    wan22: [["diffusion_model_high", "High-noise Model", "diffusion_models"], ["diffusion_model_low", "Low-noise Model", "diffusion_models"]],
    mh3: [["diffusion_model", "Diffusion Model", "diffusion_models"], ["audio_vae", "Audio VAE", "vae"]],
};
const ANIM_NUMBER_FIELDS = [
    ["shift_high", "Shift High", 0, 30, 0.1], ["shift_low", "Shift Low", 0, 30, 0.1], ["refiner_step", "Refiner Step", 0, 150, 1],
    ["shift_video", "Shift Video", 0, 30, 0.1], ["shift_audio", "Shift Audio", 0, 30, 0.1],
    ["fps", "FPS", 1, 60, 1], ["duration", "Duration (s)", 0.5, 30, 0.5],
];

export async function openPresetEditModal({ mode, name, data, family = "SDXL/Base", kind = "img" }) {
    // Animate presets show the family's fields, blanks filled from its
    // defaults (the loader falls back to them the same way).
    const anim = kind === "anim";
    const animSpec = anim ? await fetchAnimFamily(family) : null;
    const animResolutions = anim ? (await fetchAnimFamilies()).resolutions || [] : [];
    if (animSpec) {
        data = data || {};
        for (const k of ["steps", "cfg", "sampler", "scheduler", "resolution", ...ANIM_NUMBER_FIELDS.map(f => f[0])]) {
            if (data[k] === undefined || data[k] === null || data[k] === "") data[k] = animSpec[k];
        }
    }
    // Seed a brand-new preset from the family's defaults (#360) — 8 steps at
    // cfg 1 with res_multistep for Z-Image, 30 at cfg 4 for Anima base, etc.
    // Done before the widgets are built because the sliders are write-once.
    // Only fills blanks, so an explicitly supplied value always wins, and an
    // existing preset being edited is never touched.
    if (mode === "create" && !anim) {
        await ensureFamilies();
        const spec = familySpec(family);
        if (spec) {
            data = data || {};
            for (const k of ["steps", "cfg", "sampler", "scheduler", "width", "height"]) {
                if (data[k] === undefined || data[k] === null || data[k] === "") data[k] = spec[k];
            }
            if (!data.clip_type && spec.clip_type !== "STABLE_DIFFUSION") data.clip_type = spec.clip_type;
        }
    }
    return new Promise((resolve) => {
        let { content, footer, close, handlers, panel } = openOverlay();
        handlers.onClose = (v) => resolve(v ?? null);

        let dirty = false;
        const markDirty = () => { dirty = true; };
        panel.addEventListener("input", markDirty, true);
        panel.addEventListener("change", markDirty, true);
        handlers.confirmCancel = async () => {
            if (!dirty) return true;
            return window.confirm("Are you sure you want to cancel? Unsaved changes will be lost.");
        };

        const title = document.createElement("h3");
        css(title, "margin:0 0 8px;font-size:16px;color:#fff;font-weight:500;");
        title.textContent = mode === "create" ? (anim ? "New Animate Preset" : "New Model Preset") : `Edit ${name}`;
        content.appendChild(title);

        let pathInput = null;
        let nameInput = null;
        let filenamePrefixInput = null;
        let baseRootDropdown = null;
        let availableRoots = [];
        let resolvedPathLabel = null;

        // Folder -> label, from the shared registry (#355/#360) rather than a
        // local copy that has to be edited every time a family is added.
        const FAMILY_FROM_FOLDER = new Proxy({}, {
            get: (_t, folder) => familyFromFolder(String(folder)) || undefined,
            has: (_t, folder) => !!familyFromFolder(String(folder)),
        });

        function stripPresetPrefix(p) {
            const parts = p.replace(/\\/g, "/").split("/");
            // Any img/<folder>/ is a family folder, registered or not (#470).
            if (parts.length >= 3 && (parts[0] === "img" || parts[0] === ANIM_DIR)) return parts.slice(2).join("/");
            if (parts.length >= 2 && FAMILY_FROM_FOLDER[parts[0]]) return parts.slice(1).join("/");
            return p;
        }

        const nameRow = document.createElement("div");
        css(nameRow, "display:flex;gap:8px;align-items:flex-start;");
        const nameWrap = document.createElement("div");
        css(nameWrap, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
        nameWrap.appendChild(makeComfyLabel("Preset name"));
        nameInput = makeComfyInput(mode === "create" ? "" : (data?.display_name || name), mode === "create" ? "e.g. WAI Illustrious V17" : "");
        nameWrap.appendChild(nameInput);
        nameRow.appendChild(nameWrap);
        const prefixWrap = document.createElement("div");
        css(prefixWrap, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
        prefixWrap.appendChild(makeComfyLabel("Filename prefix"));
        filenamePrefixInput = makeComfyInput(data?.filename_prefix || "", "wai_illustrious_v17");
        prefixWrap.appendChild(filenamePrefixInput);
        nameRow.appendChild(prefixWrap);
        content.appendChild(nameRow);

        // Base path + output path on same line.
        const pathRow = document.createElement("div");
        css(pathRow, "display:flex;gap:8px;align-items:flex-start;");
        const basePathWrap = document.createElement("div");
        css(basePathWrap, "flex:0 0 auto;min-width:0;display:flex;flex-direction:column;gap:4px;");
        basePathWrap.appendChild(makeComfyLabel("Base"));
        const baseRootSelect = document.createElement("select");
        css(baseRootSelect, "background:#1a1a1a;color:#ddd;border:1px solid #333;padding:6px 8px;border-radius:6px;font-size:13px;box-sizing:border-box;");
        basePathWrap.appendChild(baseRootSelect);
        pathRow.appendChild(basePathWrap);
    const pathWrap = document.createElement("div");
    css(pathWrap, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
pathWrap.appendChild(makeComfyLabel("Output path"));
            pathInput = makeComfyInput("", "nova_anime_xl_v18");
            pathWrap.appendChild(pathInput);
            pathRow.appendChild(pathWrap);
        content.appendChild(pathRow);

        const resolvedPathRow = document.createElement("div");
        css(resolvedPathRow, "font-size:10px;color:#666;margin-top:2px;word-break:break-all;");
        resolvedPathLabel = document.createElement("div");
        resolvedPathRow.appendChild(resolvedPathLabel);
        content.appendChild(resolvedPathRow);

        function updateResolvedPath() {
            const raw = (pathInput?.value || "").trim();
            if (!raw) {
                resolvedPathLabel.textContent = "";
                return;
            }
            const rootIdx = parseInt(baseRootSelect?.value || "0", 10);
            const root = (availableRoots.find(r => r.index === rootIdx)) || availableRoots[0];
            const rootPart = root ? (root.path || "").replace(/\\/g, "/").replace(/\/+$/, "") + "/" : "C:/<comfy>/model_presets/";
            const folder = anim ? animSpec?.folder : familyFolderLocal(family);
            const familyPrefix = folder ? `${kind}/${folder}/` : "";
            const fullPath = `${rootPart}${familyPrefix}${raw}.yaml`;
            resolvedPathLabel.textContent = fullPath;
        }

        // pathManuallyEdited: once true, stop auto-syncing from name/family.
        let pathManuallyEdited = mode !== "create";
        pathInput.addEventListener("input", () => { pathManuallyEdited = true; updateResolvedPath(); });

        // Track manual edits to the filename prefix so syncOutputPath() does not
        // clobber a user-cleared/customized value when they touch the name field.
        let filenamePrefixManuallyEdited = mode !== "create";
        filenamePrefixInput.addEventListener("input", () => { filenamePrefixManuallyEdited = true; });

        function familyFolderLocal(fam) {
            return familyFolder(fam) || "";
        }

        function snake(s) {
            return (s || "").trim().replace(/[\s/]+/g, "_").replace(/[^a-zA-Z0-9_-]/g, "").toLowerCase();
        }

        function syncOutputPath() {
            const stem = snake(nameInput.value);
            if (!pathManuallyEdited) pathInput.value = stem;
            // Autofill the filename prefix as a folder (trailing "/") so outputs
            // for this preset land in their own subfolder by default (#296).
            if (!filenamePrefixManuallyEdited) filenamePrefixInput.value = stem ? `${stem}/` : "";
            updateResolvedPath();
        }
        nameInput.addEventListener("input", syncOutputPath);

        // Seed output path from the existing preset name in edit mode.
        if (mode !== "create" && name) {
            pathInput.value = stripPresetPrefix(name);
            updateResolvedPath();
        }

        // Stays disabled until roots load, otherwise Save would send a bogus root index.
        const saveBtn = makeButton("Save", true);
        saveBtn.disabled = true;

        (async () => {
            try {
                const r = await fetch("/flakes/roots?type=model_presets");
                const d = await r.json();
                availableRoots = d.roots || [];
                baseRootSelect.replaceChildren();
                for (const root of availableRoots) {
                    const opt = document.createElement("option");
                    opt.value = String(root.index);
                    const driveLetter = (root.path || "").replace(/\\/g, "/").match(/^\/?([A-Za-z]:)/)?.[1] || "";
                    opt.textContent = driveLetter ? `${root.label} (${driveLetter})` : root.label;
                    opt.title = `${root.label}: ${root.path}`;
                    baseRootSelect.appendChild(opt);
                }
                if (!availableRoots.length) {
                    const opt = document.createElement("option");
                    opt.textContent = "(no roots configured)";
                    opt.value = "0";
                    baseRootSelect.appendChild(opt);
                }
                // On edit, preselect the root the preset actually lives in, so
                // saving doesn't relocate it to "Comfy Install" (root 0).
                if (mode !== "create" && name) {
                    const savedIdx = await fetchPresetRootIndex(name);
                    if (savedIdx != null && availableRoots.some(r => r.index === savedIdx)) {
                        baseRootSelect.value = String(savedIdx);
                    }
                }
                // For new presets, default the base folder to the first Extra Path
                // root when one is configured, instead of Comfy Install.
                if (mode === "create") {
                    const extraRoot = availableRoots.find(r => !r.is_install);
                    if (extraRoot) baseRootSelect.value = String(extraRoot.index);
                }
                if (mode === "create" && !pathManuallyEdited) syncOutputPath();
                updateResolvedPath();
                saveBtn.disabled = !availableRoots.length;
            } catch { /* ignore */ }
        })();

        baseRootSelect.addEventListener("change", updateResolvedPath);

        // Cover image
        let presetCoverUrl = null; // picked image, copied as the cover on save
        let presetCoverImg = null;
        const presetCoverWrap = document.createElement("div");
        css(presetCoverWrap, "display:flex;flex-direction:column;align-items:center;gap:4px;margin:8px 0;");

        const presetCoverBox = document.createElement("div");
        css(presetCoverBox, "width:140px;height:200px;border-radius:6px;background:#1a1a1a;border:1px solid #333;display:flex;align-items:center;justify-content:center;cursor:pointer;overflow:hidden;flex-shrink:0;");

        presetCoverImg = document.createElement("img");
        css(presetCoverImg, "width:100%;height:100%;object-fit:cover;display:none;");
        presetCoverBox.appendChild(presetCoverImg);

        const presetCoverLabel = document.createElement("span");
        presetCoverLabel.textContent = "cover image";
        css(presetCoverLabel, "font-size:10px;color:#666;pointer-events:none;");
        presetCoverBox.appendChild(presetCoverLabel);


        function updatePresetCoverPreview(src) {
            if (src) {
                presetCoverImg.src = src;
                presetCoverImg.style.display = "block";
                presetCoverLabel.style.display = "none";
            } else {
                presetCoverImg.style.display = "none";
                presetCoverLabel.style.display = "block";
            }
        }

        if (mode === "edit" && name) {
            updatePresetCoverPreview(`/flakes/preset_cover?name=${encodeURIComponent(name)}`);
        }

        presetCoverImg.addEventListener("error", () => {
            presetCoverImg.style.display = "none";
            presetCoverLabel.style.display = "block";
        });

        // Animate presets have no checkpoint cover fallback, so their diffusion
        // model's sibling image is copied as the cover on save (#440).
        async function tryAutoCover(val, route = "checkpoint_sibling_image") {
            if (!val || presetCoverUrl || presetCoverImg.style.display === "block") return;
            const url = `/flakes/${route}?path=${encodeURIComponent(val)}`;
            try {
                const resp = await fetch(url);
                if (resp.ok) {
                    if (anim) presetCoverUrl = url;
                    updatePresetCoverPreview(url);
                }
            } catch { /* ignore */ }
        }

        function applyPresetCover(url) {
            presetCoverUrl = url;
            updatePresetCoverPreview(url);
        }
        presetCoverBox.addEventListener("click", async () => {
            const result = await openFileBrowser({ type: "inputs", roots: IMAGE_ROOTS });
            if (!result?.file) return;
            applyPresetCover(result.type === "inputs" ? inputImageUrl(result.file) : `/flakes/image?path=${encodeURIComponent(result.path)}`);
        });
        makeImageDropTarget(presetCoverBox, (paths) => applyPresetCover(inputImageUrl(paths[0])));

        presetCoverWrap.appendChild(presetCoverBox);
        // presetCoverWrap is appended below alongside the Checkpoint column.

        // Update close handler to upload cover
        const origPresetClose = close;
        close = async (value) => {
            if (value && (value.created || value.saved) && presetCoverUrl) {
                try {
                    const form = new FormData();
                    // Presets don't own files: the picked image is copied.
                    const blob = await (await fetch(presetCoverUrl)).blob();
                    form.append("file", blob, `cover.${blob.type.split("/")[1] || "png"}`);
                    await fetch(`/flakes/preset_cover?name=${encodeURIComponent(value.name)}`, { method: "POST", body: form });
                } catch { /* ignore */ }
            }
            origPresetClose(value);
        };

        // Two-column row: Checkpoint (and its URL toggle) on the left,
        // Cover Image preview on the right.
        const ckptCoverRow = document.createElement("div");
        css(ckptCoverRow, "display:flex;gap:12px;align-items:flex-start;margin-top:8px;");
        const ckptCol = document.createElement("div");
        css(ckptCol, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
        ckptCoverRow.appendChild(ckptCol);
        ckptCoverRow.appendChild(presetCoverWrap);
        content.appendChild(ckptCoverRow);

        const ckptUrlInput = makeComfyInput(data.checkpoint_url || "", "https://civitai.com/models/...");
        // On a new preset, expand the checkpoint URL field by default so a
        // download URL can be entered directly without finding the toggle (#295).
        ckptUrlInput.style.display = mode === "create" ? "block" : "none";

        const ckptLabelRow = document.createElement("div");
        css(ckptLabelRow, "display:flex;gap:2px;align-items:center;");
        const ckptLabel = makeComfyLabel("Checkpoint");
        css(ckptLabel, "margin:0;");
        ckptLabelRow.appendChild(ckptLabel);

        const ckptLinkIcon = document.createElement("a");
        ckptLinkIcon.textContent = "\uD83D\uDD17";
        css(ckptLinkIcon, "font-size:12px;text-decoration:none;cursor:pointer;display:none;color:#4a9eff;align-items:center;vertical-align:middle;");
        ckptLinkIcon.addEventListener("click", (e) => {
            e.stopPropagation();
            const url = ckptUrlInput.value;
            if (url) window.open(url, "_blank");
        });
        ckptLabelRow.appendChild(ckptLinkIcon);

        const ckptUrlToggle = document.createElement("button");
        ckptUrlToggle.innerHTML = "&#9662;";
        css(ckptUrlToggle, "background:transparent;color:#888;border:none;padding:0;font-size:12px;cursor:pointer;line-height:1;display:flex;align-items:center;justify-content:center;height:16px;width:16px;");
        ckptUrlToggle.addEventListener("click", (e) => {
            e.stopPropagation();
            const showing = ckptUrlInput.style.display !== "none";
            ckptUrlInput.style.display = showing ? "none" : "block";
            ckptUrlToggle.innerHTML = showing ? "&#9662;" : "&#9652;";
        });
        ckptLabelRow.appendChild(ckptUrlToggle);
        // New presets expand the URL field by default (#295) — point the toggle up.
        if (mode === "create") ckptUrlToggle.textContent = "▲";
        const animModels = {};
        if (anim) {
            const animModelRow = document.createElement("div");
            css(animModelRow, "display:flex;gap:8px;align-items:flex-start;");
            for (const [key, label, type] of ANIM_MODEL_FIELDS[animSpec?.folder] || []) {
                const col = document.createElement("div");
                css(col, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
                col.appendChild(makeComfyLabel(label));
                animModels[key] = makeSearchableDropdown([], data[key] || "", `Select ${label}...`);
                col.appendChild(animModels[key].container);
                attachModelPicker(animModels[key], type, `Select ${label}`);
                if (key === "diffusion_model_high" || key === "diffusion_model") {
                    animModels[key].element.addEventListener("change", () => tryAutoCover(animModels[key].element.value, "diffusion_model_sibling_image"));
                }
                animModelRow.appendChild(col);
            }
            ckptCol.appendChild(animModelRow);
        } else {
            ckptCol.appendChild(ckptLabelRow);
            ckptCol.appendChild(ckptUrlInput);
        }

        const ckptWrap = makeSearchableDropdown([], data.checkpoint || "", "Select checkpoint...");

        const ckptBox = document.createElement("div");
        css(ckptBox, "background:#1a1a1a;color:#ddd;border:1px solid #333;padding:6px 8px;border-radius:6px;font-size:13px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0;");
        ckptBox.textContent = data.checkpoint ? data.checkpoint.replace(/\.safetensors?$/i, "").split(/[\\/]/).pop() : "Select Checkpoint";

        if (!anim) {
            ckptCol.appendChild(ckptBox);
            ckptCol.appendChild(ckptWrap.container);
        }
        ckptWrap.container.style.display = "none";
        (async () => {
            try {
                const ckpts = await fetchCheckpoints();
                for (const c of ckpts) ckptWrap.datalist.appendChild(Object.assign(document.createElement("option"), { value: c }));
            } catch { /* ignore */ }
        })();

        ckptBox.addEventListener("click", async () => {
            const result = await openFileBrowser({ type: "checkpoints", defaultPath: "" });
            if (result && result.file) {
                ckptWrap.element.value = result.file;
                ckptWrap.element.dispatchEvent(new Event("change"));
            }
        });
        ckptWrap.element.addEventListener("change", () => {
            const val = ckptWrap.element.value;
            ckptBox.textContent = val ? val.replace(/\.safetensors?$/i, "").split(/[\\/]/).pop() : "Select Checkpoint";
            ckptWrap.container.style.display = "none";
            tryAutoCover(val);
        });
        ckptWrap.element.addEventListener("blur", () => {
            setTimeout(() => {
                const val = ckptWrap.element.value;
                ckptBox.textContent = val ? val.replace(/\.safetensors?$/i, "").split(/[\\/]/).pop() : "Select Checkpoint";
                ckptWrap.container.style.display = "none";
                tryAutoCover(val);
            }, 200);
        });

        function updateCkptUrlVisibility() {
            const hasUrl = !!ckptUrlInput.value;
            ckptLinkIcon.style.display = hasUrl ? "inline-flex" : "none";
        }
        ckptUrlInput.addEventListener("change", updateCkptUrlVisibility);
        ckptUrlInput.addEventListener("input", updateCkptUrlVisibility);
        updateCkptUrlVisibility();

        // VAE / text encoder / diffusion model are picked with the grid picker,
        // like the checkpoint; the hidden dropdown input keeps the value.
        function attachModelPicker(wrap, type, placeholder) {
            const box = document.createElement("div");
            css(box, "position:relative;background:#1a1a1a;color:#ddd;border:1px solid #333;padding:6px 26px 6px 8px;border-radius:6px;font-size:13px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;");
            const clear = document.createElement("span");
            clear.textContent = "✕";
            clear.title = "Clear";
            css(clear, "position:absolute;right:8px;top:50%;transform:translateY(-50%);color:#888;");
            const show = () => {
                const val = wrap.element.value;
                box.textContent = val ? val.replace(/\.(safetensors|sft|ckpt|pt|pth|bin|gguf)$/i, "").split(/[\\/]/).pop() : placeholder;
                box.title = val;
                if (val) box.appendChild(clear);
            };
            box.addEventListener("click", async (e) => {
                if (e.target === clear) {
                    wrap.element.value = "";
                    show();
                    return;
                }
                const result = await openFileBrowser({ type });
                if (result?.file) {
                    wrap.element.value = result.file;
                    wrap.element.dispatchEvent(new Event("change"));
                    show();
                }
            });
            wrap.container.style.display = "none";
            wrap.container.before(box);
            show();
        }

        const vaeSampRow = document.createElement("div");
        css(vaeSampRow, "display:flex;gap:8px;align-items:flex-start;");
        const vaeColWrap = document.createElement("div");
        css(vaeColWrap, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
        vaeColWrap.appendChild(makeComfyLabel(anim ? "VAE" : "VAE (optional)"));
        const vaeWrap = makeSearchableDropdown([], data.vae || "", "Select VAE...");
        vaeColWrap.appendChild(vaeWrap.container);
        attachModelPicker(vaeWrap, "vae", "Select VAE");
        vaeSampRow.appendChild(vaeColWrap);
        const sampColWrap = document.createElement("div");
        css(sampColWrap, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
        sampColWrap.appendChild(makeComfyLabel("Sampler"));
        const samplerOpts = ["euler", "euler_ancestral", "heun", "heunpp2", "dpm_2", "dpm_2_ancestral", "lms", "dpm_fast", "dpm_adaptive", "dpmpp_2s_ancestral", "dpmpp_sde", "dpmpp_sde_gpu", "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_2m_sde_gpu", "dpmpp_3m_sde", "dpmpp_3m_sde_gpu", "ddpm", "lcm", "ipndm", "ipndm_v", "deis", "res_multistep", "res_multistep_cfg", "res_multistep_turbo", "uni_pc", "uni_pc_bh2"].map(s => ({ value: s, label: s }));
        const samplerDD = makeComfyDropdown(samplerOpts, data.sampler || "euler");
        sampColWrap.appendChild(samplerDD.container);
        vaeSampRow.appendChild(sampColWrap);
        ckptCol.appendChild(vaeSampRow);
        const teSchedRow = document.createElement("div");
        css(teSchedRow, "display:flex;gap:8px;align-items:flex-start;");
        const teColWrap = document.createElement("div");
        css(teColWrap, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
        teColWrap.appendChild(makeComfyLabel(anim ? "Text Encoder" : "Text Encoder (optional)"));
        const teWrap = makeSearchableDropdown([], data.text_encoder || "", "Select text encoder...");
        teColWrap.appendChild(teWrap.container);
        attachModelPicker(teWrap, "text_encoders", "Select Text Encoder");
        teSchedRow.appendChild(teColWrap);
        const schedColWrap = document.createElement("div");
        css(schedColWrap, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
        schedColWrap.appendChild(makeComfyLabel("Scheduler"));
        const schedOpts = ["normal", "karras", "exponential", "sgm_uniform", "simple", "ddim_uniform"].map(s => ({ value: s, label: s }));
        const schedDD = makeComfyDropdown(schedOpts, data.scheduler || "karras");
        schedColWrap.appendChild(schedDD.container);
        teSchedRow.appendChild(schedColWrap);
        ckptCol.appendChild(teSchedRow);

        // Diffusion model + CLIP type (#360). Anima, Krea2 and Z-Image ship as a
        // bare diffusion model with a separate text encoder, and the encoder
        // cannot be loaded without knowing its CLIPType.
        const dmRow = document.createElement("div");
        css(dmRow, "display:flex;gap:8px;align-items:flex-start;");
        const dmColWrap = document.createElement("div");
        css(dmColWrap, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
        dmColWrap.appendChild(makeComfyLabel("Diffusion Model (optional)"));
        const dmWrap = makeSearchableDropdown([], data.diffusion_model || "", "Select diffusion model...");
        dmColWrap.appendChild(dmWrap.container);
        attachModelPicker(dmWrap, "diffusion_models", "Select Diffusion Model");
        dmWrap.container.previousSibling.title = "Use instead of Checkpoint for models shipped as a bare UNET. Requires a Text Encoder and VAE.";
        if (!anim) dmRow.appendChild(dmColWrap);
        const ctColWrap = document.createElement("div");
        css(ctColWrap, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
        ctColWrap.appendChild(makeComfyLabel("Text Encoder Type"));
        const ctDD = makeComfyDropdown([{ value: "", label: "Family default" }], data.clip_type || "");
        ctColWrap.appendChild(ctDD.container);
        dmRow.appendChild(ctColWrap);
        ckptCol.appendChild(dmRow);

        (async () => {
            try {
                const r = await fetch("/flakes/clip_types");
                const d = await r.json();
                const types = d.clip_types || [];
                if (types.length) {
                    const want = data.clip_type || "";
                    ctDD.element.replaceChildren();
                    for (const [value, label] of [["", "Family default"], ...types.map(t => [t, t])]) {
                        const o = document.createElement("option");
                        o.value = value; o.textContent = label;
                        if (value === want) o.selected = true;
                        ctDD.element.appendChild(o);
                    }
                    ctDD.element.value = types.includes(want) ? want : "";
                }
            } catch { /* ignore */ }
        })();
        // Replace the hardcoded sampler/scheduler lists with the installed
        // ComfyUI's KSampler options so the editor matches core's Advanced
        // KSampler. Falls back to the hardcoded lists above on fetch failure.
        (async () => {
            try {
                const r = await fetch("/flakes/samplers");
                const d = await r.json();
                const fill = (dd, values, current) => {
                    if (!Array.isArray(values) || !values.length) return;
                    const want = current || dd.element.value;
                    dd.element.replaceChildren();
                    for (const v of values) {
                        const o = document.createElement("option");
                        o.value = v; o.textContent = v;
                        if (v === want) o.selected = true;
                        dd.element.appendChild(o);
                    }
                    if (values.includes(want)) dd.element.value = want;
                };
                fill(samplerDD, d.samplers, data.sampler);
                fill(schedDD, d.schedulers, data.scheduler);
            } catch { /* keep hardcoded fallback */ }
        })();

        const numRow = document.createElement("div");
        css(numRow, "display:flex;gap:8px;align-items:flex-start;margin-top:-6px;");
        const wWrap = document.createElement("div");
        css(wWrap, "flex:1;min-width:0;");
        wWrap.appendChild(makeComfyLabel("Width"));
        const wSlider = makeComfySlider(data.width ?? 1024, 64, 4096, 64);
        wWrap.appendChild(wSlider);
        if (!anim) numRow.appendChild(wWrap);
        const hWrap = document.createElement("div");
        css(hWrap, "flex:1;min-width:0;");
        hWrap.appendChild(makeComfyLabel("Height"));
        const hSlider = makeComfySlider(data.height ?? 1024, 64, 4096, 64);
        hWrap.appendChild(hSlider);
        if (!anim) numRow.appendChild(hWrap);
        const csWrap = document.createElement("div");
        css(csWrap, "flex:1;min-width:0;");
        csWrap.appendChild(makeComfyLabel("Clip Skip"));
        const csSlider = makeComfySlider(Math.abs(data.clip_skip ?? -2), 1, 24, 1);
        csWrap.appendChild(csSlider);
        if (!anim) numRow.appendChild(csWrap);
        const stepsWrap = document.createElement("div");
        css(stepsWrap, "flex:1;min-width:0;");
        stepsWrap.appendChild(makeComfyLabel("Steps"));
        const stepsSlider = makeComfySlider(data.steps ?? 20, 1, 150, 1);
        stepsWrap.appendChild(stepsSlider);
        numRow.appendChild(stepsWrap);
        const cfgWrap = document.createElement("div");
        css(cfgWrap, "flex:1;min-width:0;");
        cfgWrap.appendChild(makeComfyLabel("CFG"));
        const cfgSlider = makeComfySlider(data.cfg ?? 7.0, 1, 30, 0.5);
        cfgWrap.appendChild(cfgSlider);
        numRow.appendChild(cfgWrap);
        content.appendChild(numRow);

        const animNumbers = {};
        let resolutionDD = null;
        if (anim) {
            const animNumRow = document.createElement("div");
            css(animNumRow, "display:flex;gap:8px;align-items:flex-start;");
            for (const [key, label, min, max, step] of ANIM_NUMBER_FIELDS) {
                if (animSpec?.[key] == null) continue;
                const col = document.createElement("div");
                css(col, "flex:1;min-width:0;");
                col.appendChild(makeComfyLabel(label));
                animNumbers[key] = makeComfySlider(data[key], min, max, step);
                col.appendChild(animNumbers[key]);
                animNumRow.appendChild(col);
            }
            const resCol = document.createElement("div");
            css(resCol, "flex:1;min-width:0;");
            resCol.appendChild(makeComfyLabel("Resolution"));
            resolutionDD = makeComfyDropdown(animResolutions.map(r => ({ value: r, label: r })), data.resolution);
            resCol.appendChild(resolutionDD.container);
            animNumRow.appendChild(resCol);
            content.appendChild(animNumRow);
        }

        // Clip Skip only means something on a CLIP text encoder. Anima, Krea2
        // and Z-Image encode with Qwen3 / Qwen3-VL, so hide it there rather
        // than offer a control the loader ignores (#359/#360). Re-applied once
        // the registry resolves, in case the modal opened before startup did.
        function applyClipSkipVisibility() {
            const spec = familySpec(family);
            csWrap.style.display = (spec && spec.supports_clip_skip === false) ? "none" : "";
        }
        applyClipSkipVisibility();
        ensureFamilies().then(applyClipSkipVisibility).catch(() => {});

        const embRow = document.createElement("div");
        css(embRow, "display:flex;gap:8px;align-items:flex-start;");
        const posEmbCol = document.createElement("div");
        css(posEmbCol, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
        posEmbCol.appendChild(makeComfyLabel("Positive embeddings"));
        // Chip list (#294): add several embeddings in a row without the dropdown
        // collapsing after each pick.
        const posEmbWrap = makeChipMultiSelect({ selected: data.embeddings?.positive || [], placeholder: "add embedding…" });
        posEmbCol.appendChild(posEmbWrap.container);
        embRow.appendChild(posEmbCol);
        const negEmbCol = document.createElement("div");
        css(negEmbCol, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
        negEmbCol.appendChild(makeComfyLabel("Negative embeddings"));
        const negEmbWrap = makeChipMultiSelect({ selected: data.embeddings?.negative || [], placeholder: "add embedding…" });
        negEmbCol.appendChild(negEmbWrap.container);
        embRow.appendChild(negEmbCol);
        if (!anim) content.appendChild(embRow);
        (async () => {
            try {
                const embs = await fetchEmbeddings();
                for (const e of embs) posEmbWrap.datalist.appendChild(Object.assign(document.createElement("option"), { value: e }));
            } catch { /* ignore */ }
        })();
        (async () => {
            try {
                const embs = await fetchEmbeddings();
                for (const e of embs) negEmbWrap.datalist.appendChild(Object.assign(document.createElement("option"), { value: e }));
            } catch { /* ignore */ }
        })();

        // Side-by-side positive/negative prompts (mirrors #209 layout in flake-modal).
        // Negative is hidden by default unless the preset already has one — then a
        // "+ Negative" button reveals it on demand (per #225).
        const prompt = data.prompt || {};
        const promptState = {
            positive: prompt.positive ?? "",
            negative: prompt.negative != null && prompt.negative !== "" ? prompt.negative : null,
        };
        const promptRow = document.createElement("div");
        css(promptRow, "display:flex;gap:8px;align-items:stretch;");
        content.appendChild(promptRow);
        const posCol = document.createElement("div");
        css(posCol, "min-width:0;display:flex;flex-direction:column;gap:4px;");
        promptRow.appendChild(posCol);
        const negCol = document.createElement("div");
        css(negCol, "min-width:0;display:flex;flex-direction:column;gap:4px;");
        promptRow.appendChild(negCol);

        const posLabel = makeComfyLabel("Positive prompt");
        posCol.appendChild(posLabel);
        const posTA = makeTextarea(promptState.positive, "masterpiece, best quality", 3);
        css(posTA, "background:#1a1a1a;color:#ddd;border:1px solid #333;padding:8px;border-radius:6px;font-size:13px;width:100%;box-sizing:border-box;font-family:inherit;outline:none;min-height:78px;flex-shrink:0;");
        posTA.addEventListener("focus", () => posTA.style.borderColor = "#555");
        posTA.addEventListener("blur", () => posTA.style.borderColor = "#333");
        posTA.addEventListener("input", () => { promptState.positive = posTA.value; });
        attachAutoGrow(posTA);
        // Positive prompt is required, but we still wrap it so the styling is
        // consistent with the negative side; no remove button needed though, so
        // hover-X helper isn't applied here — only on negative.
        posCol.appendChild(posTA);

        function renderNegative() {
            negCol.replaceChildren();
            const hasNeg = promptState.negative != null;
            // Equal split when a negative is present; positive spans the width
            // and the "+ Negative" stays compact when it's absent (#264).
            posCol.style.flex = hasNeg ? "1 1 0" : "1 1 auto";
            negCol.style.flex = hasNeg ? "1 1 0" : "0 0 auto";
            if (hasNeg) {
                negCol.appendChild(makeComfyLabel("Negative prompt"));
                const negTA = makeTextarea(promptState.negative, "worst quality, low quality", 3);
                css(negTA, "background:#1a1a1a;color:#ddd;border:1px solid #333;padding:8px;border-radius:6px;font-size:13px;width:100%;box-sizing:border-box;font-family:inherit;outline:none;min-height:78px;flex-shrink:0;");
                negTA.addEventListener("focus", () => negTA.style.borderColor = "#555");
                negTA.addEventListener("blur", () => negTA.style.borderColor = "#333");
                negTA.addEventListener("input", () => { promptState.negative = negTA.value; });
                attachAutoGrow(negTA);
                const negWrap = makeHoverRemoveWrapper(negTA, () => {
                    promptState.negative = null;
                    renderNegative();
                }, "Remove negative prompt");
                negCol.appendChild(negWrap);
            } else {
                // Hidden by default — show a "+ Negative" button.
                negCol.appendChild(makeComfyLabel(" ")); // spacer label to align tops
                const negBtn = document.createElement("button");
                negBtn.type = "button";
                negBtn.textContent = "+ Negative";
                css(negBtn, "align-self:flex-start;cursor:pointer;border-radius:6px;font-size:13px;background:#2a2a2a;color:#999;border:1px dashed #555;transition:background 0.15s ease;user-select:none;white-space:nowrap;padding:8px 12px;");
                negBtn.addEventListener("mouseenter", () => { negBtn.style.background = "#333"; });
                negBtn.addEventListener("mouseleave", () => { negBtn.style.background = "#2a2a2a"; });
                negBtn.addEventListener("click", () => {
                    promptState.negative = "";
                    renderNegative();
                });
                negCol.appendChild(negBtn);
            }
        }
        renderNegative();

        // Vision model that writes the video prompt for auto-caption flakes.
        const captionModelWrap = makeSearchableDropdown([], data.caption_model || "", "Select caption model...");
        const captionTA = makeTextarea(data.caption_instruction || "", "Empty uses the built-in instruction for this family", 2);
        if (anim) {
            const captionRow = document.createElement("div");
            css(captionRow, "display:flex;gap:8px;align-items:flex-start;");
            const cmCol = document.createElement("div");
            css(cmCol, "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;");
            cmCol.appendChild(makeComfyLabel("Caption model"));
            cmCol.appendChild(captionModelWrap.container);
            attachModelPicker(captionModelWrap, "text_encoders", "None");
            const ciCol = document.createElement("div");
            css(ciCol, "flex:2;min-width:0;display:flex;flex-direction:column;gap:4px;");
            ciCol.appendChild(makeComfyLabel("Caption instruction"));
            css(captionTA, "background:#1a1a1a;color:#ddd;border:1px solid #333;padding:8px;border-radius:6px;font-size:13px;width:100%;box-sizing:border-box;font-family:inherit;outline:none;");
            attachAutoGrow(captionTA);
            ciCol.appendChild(captionTA);
            captionRow.append(cmCol, ciCol);
            content.appendChild(captionRow);
        }

        // LoRAs and flake links applied whenever the preset is used, edited
        // like the flake editor's fields.
        const presetLoras = JSON.parse(JSON.stringify(data.loras || []));
        const presetLinks = normalizeLinks(data);
        function addListSection(label) {
            const box = document.createElement("div");
            css(box, "display:flex;flex-direction:column;gap:6px;");
            content.appendChild(makeComfyLabel(label));
            content.appendChild(box);
            return box;
        }
        renderLoraList(addListSection("LoRAs"), presetLoras, { family, lowFile: animSpec?.folder === "wan22" });
        if (!anim) renderLinkList(addListSection("Flake Links"), presetLinks, () => pickFlakeTarget(family));

        if (mode === "edit") {
            const delBtn = makeButton("Delete");
            css(delBtn, delBtn.style.cssText + "background:#5a2a2a;border-color:#7a3a3a;color:#fdd;margin-right:auto;");
            delBtn.addEventListener("click", async () => {
                if (!window.confirm(`Delete preset '${name}'?`)) return;
                try {
                    await fetch(`/flakes/presets/delete?name=${encodeURIComponent(name)}`, { method: "DELETE" });
                    invalidatePresets();
                    close({ deleted: true, name });
                } catch (err) {
                    window.alert(`Delete failed: ${err.message}`);
                }
            });
            footer.appendChild(delBtn);
        }

        const cancelBtn = makeButton("Cancel");
        cancelBtn.addEventListener("click", async () => {
            if (dirty && !window.confirm("Are you sure you want to cancel? Unsaved changes will be lost.")) return;
            close(undefined);
        });
        footer.appendChild(cancelBtn);

        saveBtn.addEventListener("click", async () => {
            const flakeLinks = serializeLinks(presetLinks);
            const ordered = anim ? {
                display_name: (nameInput.value || "").trim() || undefined,
                filename_prefix: (filenamePrefixInput.value || "").trim() || undefined,
                ...Object.fromEntries(Object.entries(animModels).map(([k, w]) => [k, w.element.value || null])),
                text_encoder: teWrap.element.value || null,
                clip_type: ctDD.element.value || null,
                vae: vaeWrap.element.value || null,
                steps: stepsSlider.getValue(),
                cfg: cfgSlider.getValue(),
                sampler: samplerDD.element.value,
                scheduler: schedDD.element.value,
                ...Object.fromEntries(Object.entries(animNumbers).map(([k, sl]) => [k, sl.getValue()])),
                resolution: resolutionDD.element.value,
                prompt: { positive: promptState.positive, negative: promptState.negative ?? "" },
                caption_model: captionModelWrap.element.value || undefined,
                caption_instruction: captionTA.value.trim() || undefined,
                loras: presetLoras.length ? serializeLoras(presetLoras) : undefined,
            } : {
                display_name: (nameInput.value || "").trim() || undefined,
                filename_prefix: (filenamePrefixInput.value || "").trim() || undefined,
                checkpoint: ckptWrap.element.value,
                checkpoint_url: ckptUrlInput.value || "",
                diffusion_model: dmWrap.element.value || null,
                clip_skip: -Math.abs(csSlider.getValue()),
                vae: vaeWrap.element.value || null,
                text_encoder: teWrap.element.value || null,
                clip_type: ctDD.element.value || null,
                steps: stepsSlider.getValue(),
                cfg: cfgSlider.getValue(),
                sampler: samplerDD.element.value,
                scheduler: schedDD.element.value,
                width: wSlider.getValue(),
                height: hSlider.getValue(),
                prompt: { positive: promptState.positive, negative: promptState.negative ?? "" },
                embeddings: {
                    positive: posEmbWrap.getValues(),
                    negative: negEmbWrap.getValues(),
                },
                loras: presetLoras.length ? serializeLoras(presetLoras) : undefined,
                flake_links: flakeLinks.length ? flakeLinks : undefined,
            };
            // Drop undefined keys so the YAML stays clean
            for (const k of Object.keys(ordered)) if (ordered[k] === undefined) delete ordered[k];

            try {
                const outputPath = (pathInput.value || "").trim();
                if (!outputPath) { window.alert("Output path is required"); return; }
                const baseRootIndex = parseInt(baseRootSelect.value, 10);
                const body = {
                    name: outputPath,
                    data: ordered,
                    family: family || undefined,
                    base_root_index: Number.isFinite(baseRootIndex) ? baseRootIndex : 0,
                    output_path: outputPath,
                    kind,
                };
                if (mode !== "create") body.old_name = name;
                const r = await fetch("/flakes/presets/save", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(body),
                });
                if (!r.ok) {
                    const err = await r.json().catch(() => ({}));
                    throw new Error(err.error || `HTTP ${r.status}`);
                }
                invalidatePresets();
                const savedName = (await r.json()).name || outputPath;
                if (mode === "create") {
                    close({ created: true, name: savedName });
                } else {
                    close({ saved: true, name: savedName, oldName: name !== savedName ? name : undefined });
                }
            } catch (err) {
                window.alert(`Save failed: ${err.message || err}`);
            }
        });
        footer.appendChild(saveBtn);

        setTimeout(() => { (pathInput || ckptWrap.element).focus(); }, 0);
    });
}

const ANIM_PRESET_NODES = ["FlakeAnimPreset", "FlakeAnimPresetCombo"];
const PRESET_NODES = ["FlakeModelPreset", "FlakeModelCombo", ...ANIM_PRESET_NODES];

// /flakes/presets query for a preset node: its kind and family.
function presetQuery(n) {
    const anim = ANIM_PRESET_NODES.includes(n.type);
    const family = n.widgets?.find(w => w.name === (anim ? "family" : "model_family"))?.value || "";
    return new URLSearchParams({ kind: anim ? "anim" : "img", ...(family ? { family } : {}) }).toString();
}

export async function refreshPresetOptions() {
    try {
        const nodes = app.graph.nodes.filter(n => PRESET_NODES.includes(n.type));
        const valuesByQuery = new Map();
        for (const n of nodes) {
            const query = presetQuery(n);
            if (valuesByQuery.has(query)) continue;
            const d = await (await fetch(`/flakes/presets?${query}`, { cache: "no-store" })).json();
            const names = d.presets || [];
            valuesByQuery.set(query, names.length ? ["Select a preset...", ...names] : ["No model preset is selected"]);
        }

        for (const n of nodes) {
            const pw = n.widgets?.find(w => w.name === "preset");
            if (!pw || !pw.options) continue;
            const newValues = valuesByQuery.get(presetQuery(n));
            pw.options.values = newValues;

            // Update the widget value list that ComfyUI/LiteGraph uses internally
            if (pw.options.values) {
                pw.options.values = newValues;
            }

            // Try multiple ways to find the <select> element in case ComfyUI wraps it
            let selectEl = pw.inputEl || pw.element;
            if (!selectEl || selectEl.tagName !== "SELECT") {
                // Search within the node's DOM for the select
                const widgetEl = n.widgets?.find(w => w.name === "preset")?.inputEl;
                if (widgetEl && widgetEl.tagName === "SELECT") {
                    selectEl = widgetEl;
                }
            }
            if (!selectEl || selectEl.tagName !== "SELECT") {
                // Last resort: search the node's HTML element
                if (n.htmlEl) {
                    selectEl = n.htmlEl.querySelector('select');
                }
            }

            if (selectEl && selectEl.tagName === "SELECT") {
                selectEl.replaceChildren();
                for (const v of newValues) {
                    const opt = document.createElement("option");
                    opt.value = v;
                    opt.textContent = v;
                    selectEl.appendChild(opt);
                }
                if (!newValues.includes(pw.value)) {
                    pw.value = newValues[0] || "";
                }
                selectEl.value = pw.value;
            }

            // Force ComfyUI to redraw the widget
            if (pw.callback) {
                try { pw.callback(pw.value); } catch { /* ignore */ }
            }
            if (n.setDirtyCanvas) {
                n.setDirtyCanvas(true, true);
            }

            // Trigger preset UI re-render if the node has a custom renderer
            if (n._preset_render) {
                try { n._preset_render(); } catch { /* ignore */ }
            }
        }
    } catch (err) {
        console.error("[flakes] failed to refresh preset options:", err);
    }
}

export function addPresetButtonToParent(parent) {
    if (!parent || parent.querySelector(".flake-preset-new-btn")) return false;

    const btn = document.createElement("button");
    btn.className = "flake-preset-new-btn";
    btn.title = "Create or edit model preset";
    btn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24"
             fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 5v14M5 12h14"/>
        </svg>`;
    css(btn, `
        display:inline-flex;align-items:center;justify-content:center;
        width:32px;height:32px;padding:0;margin:0;
        background:#1f1f1f;color:#aaa;
        border:none;border-left:1px solid #444;
        border-radius:0 6px 6px 0;
        cursor:pointer;flex-shrink:0;
        transition:background 0.15s ease;
    `);
    btn.addEventListener("mouseenter", () => { btn.style.background = "#2a2a2a"; });
    btn.addEventListener("mouseleave", () => { btn.style.background = "#1f1f1f"; });
    btn.addEventListener("click", handlePresetButton);
    btn.addEventListener("dblclick", (e) => e.stopPropagation());
    btn.addEventListener("mousedown", (e) => e.stopPropagation());

    parent.style.display = "flex";
    parent.style.alignItems = "center";
    parent.appendChild(btn);
    return true;
}

export function attachPresetButton(node) {
    let attachedAny = false;
    const presetWidget = node.widgets?.find(w => w.name === "preset");
    if (!presetWidget) return false;

    let presetEl = presetWidget.element || presetWidget.inputEl;
    if (presetEl?.parentElement) {
        if (addPresetButtonToParent(presetEl.parentElement)) attachedAny = true;
    }
    const byAria = document.querySelectorAll('[aria-label="preset"]');
    for (const el of byAria) {
        const parent = el.parentElement;
        if (parent && addPresetButtonToParent(parent)) attachedAny = true;
    }
    const allSelects = document.querySelectorAll("select");
    for (const sel of allSelects) {
        const firstOpt = sel.options[0];
        if (!firstOpt) continue;
        const text = firstOpt.text || firstOpt.label || firstOpt.value || "";
        if (!text.includes("Select a preset") && !text.includes("No model preset")) continue;
        if (sel.parentElement && addPresetButtonToParent(sel.parentElement)) attachedAny = true;
    }
    return attachedAny;
}

export async function handlePresetButton(e) {
    if (e) e.stopPropagation();
    let current = "";
    let currentFamily = "";
    for (const n of app.graph.nodes) {
        if (n.type !== "FlakeModelPreset") continue;
        const pw = n.widgets?.find(w => w.name === "preset");
        const fw = n.widgets?.find(w => w.name === "model_family");
        if (pw) { current = pw.value || ""; }
        if (fw) { currentFamily = fw.value || ""; }
        if (pw) break;
    }
    const isPlaceholder = !current || current === "Select a preset..." || current === "No model preset is selected";

    if (isPlaceholder) {
        const result = await openPresetEditModal({
            mode: "create",
            family: currentFamily,
            data: {
                checkpoint: "",
                checkpoint_url: "",
                clip_skip: -2,
                vae: "",
                prompt: { positive: "", negative: "" },
                embeddings: [],
            },
        });
        if (result) refreshPresetOptions();
    } else {
        let data;
        try {
            data = await fetchPreset(current);
        } catch (err) {
            window.alert(`Failed to load preset '${current}': ${err.message || err}`);
            return;
        }
        const result = await openPresetEditModal({
            mode: "edit",
            name: current,
            data,
            family: currentFamily,
        });
        if (result) refreshPresetOptions();
    }
}
