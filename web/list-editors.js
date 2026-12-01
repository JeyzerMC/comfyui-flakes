import {
    css, makeSmallButton, makeComfyInput, makeComfyDropdown, makeSearchableDropdown, makeTextarea, attachAutoGrow, makeHoverRemoveWrapper,
    makeComfyNumberInput, makeComfyValueSlider, makeLabel, familyFolder, variantDefaultsOf, variantDropdownOptions,
} from "./utils.js";
import { fetchLoras, fetchLoraNames, fetchOptionNames, fetchFlake, getCoverUrl, THUMB } from "./api.js";
import { openFileBrowser, openFileLoadPicker } from "./pickers.js";

// LoRA and flake-link list editors shared by the flake and model preset editors.

// Transient menu anchored to a ☰ handle or button. `items` is [{ label, onClick }].
// Opens below the anchor, or above it when there is more room there.
export function openFieldMenu(anchorEl, items) {
    const menu = document.createElement("div");
    css(menu, "display:flex;flex-direction:column;gap:2px;background:#1e1e1e;border:1px solid #444;border-radius:4px;padding:4px;box-shadow:0 4px 12px rgba(0,0,0,0.5);position:fixed;z-index:10000;");
    function cleanup() {
        document.removeEventListener("click", onOutside, true);
        document.removeEventListener("keydown", onKey);
        if (menu.parentElement) menu.remove();
    }
    function onOutside(e) {
        if (menu.contains(e.target)) return;
        cleanup();
        // A click on the anchor only closes the menu instead of reopening it.
        if (anchorEl.contains(e.target)) e.stopPropagation();
    }
    function onKey(e) { if (e.key === "Escape") cleanup(); }
    for (const o of items) {
        const it = document.createElement("button");
        it.textContent = o.label;
        css(it, "flex-shrink:0;text-align:left;padding:4px 8px;background:#2a2a2a;color:#ddd;border:1px solid #444;border-radius:3px;cursor:pointer;font-size:12px;");
        it.addEventListener("click", (e) => { e.stopPropagation(); cleanup(); o.onClick(); });
        menu.appendChild(it);
    }
    document.body.appendChild(menu);
    const rect = anchorEl.getBoundingClientRect();
    const vh = window.innerHeight;
    const below = vh - rect.bottom - 8;
    const above = rect.top - 8;
    const up = menu.offsetHeight > below && above > below;
    const room = up ? above : below;
    if (menu.offsetHeight > room) {
        menu.style.maxHeight = `${room}px`;
        menu.style.overflow = "auto";
    }
    const h = menu.offsetHeight;
    const top = up ? rect.top - 4 - h : rect.bottom + 4;
    menu.style.top = `${Math.max(4, Math.min(top, vh - h - 4))}px`;
    menu.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 4))}px`;
    // Defer so the opening click doesn't immediately close it.
    setTimeout(() => document.addEventListener("click", onOutside, true), 0);
    document.addEventListener("keydown", onKey);
}

// ☰ handle for a schedulable card (LoRA / prompt / flake link, #372).
export function makeScheduleHandle(entry, rerender) {
    const handle = document.createElement("span");
    handle.textContent = "☰";
    css(handle, "cursor:pointer;color:#666;font-size:12px;user-select:none;");
    handle.title = "Options";
    handle.addEventListener("click", (e) => {
        e.stopPropagation();
        openFieldMenu(handle, [scheduleMenuItem(entry, rerender)]);
    });
    return handle;
}

function scheduleMenuItem(entry, rerender) {
    if (entry.schedule) {
        return { label: "Remove Hook Scheduler", onClick: () => { delete entry.schedule; rerender(); } };
    }
    return {
        label: "Add Hook Scheduler",
        onClick: () => { entry.schedule = [{ start: 0.0, strength: 1.0 }, { start: 0.5, strength: 0.0 }]; rerender(); },
    };
}

// Keyframe editor for `entry.schedule` (#372): a 0-100% timeline showing the
// strength of each segment plus Start % / Strength rows. Start is stored as a
// fraction; strength holds until the next keyframe and is 1.0 before the first.
export function makeSchedulePanel(entry) {
    const panel = document.createElement("div");
    css(panel, "display:flex;flex-direction:column;gap:4px;background:#1e1e1e;border:1px solid #333;border-radius:4px;padding:6px;");
    const fmt = (v) => String(Math.round(v * 100) / 100);
    function draw() {
        panel.replaceChildren();
        const kfs = entry.schedule;
        kfs.sort((a, b) => a.start - b.start);
        const maxStrength = Math.max(1, ...kfs.map(k => k.strength));
        const bar = document.createElement("div");
        css(bar, "position:relative;height:18px;background:#141414;border:1px solid #333;border-radius:3px;overflow:hidden;");
        const segments = [{ start: 0, strength: 1.0 }, ...kfs];
        segments.forEach((k, i) => {
            const end = i + 1 < segments.length ? segments[i + 1].start : 1;
            if (end <= k.start) return;
            const seg = document.createElement("div");
            const alpha = 0.15 + 0.75 * Math.min(1, k.strength / maxStrength);
            css(seg, `position:absolute;top:0;bottom:0;left:${k.start * 100}%;width:${(end - k.start) * 100}%;background:rgba(74,158,255,${k.strength > 0 ? alpha : 0});border-left:1px solid #444;box-sizing:border-box;font-size:10px;color:#ddd;display:flex;align-items:center;justify-content:center;overflow:hidden;white-space:nowrap;`);
            seg.textContent = fmt(k.strength);
            seg.title = `${fmt(k.start * 100)}% – ${fmt(end * 100)}%: strength ${fmt(k.strength)}`;
            bar.appendChild(seg);
        });
        panel.appendChild(bar);

        kfs.forEach((k, i) => {
            const row = document.createElement("div");
            css(row, "display:flex;gap:6px;align-items:center;");
            const startLbl = document.createElement("span");
            startLbl.textContent = "Start %";
            css(startLbl, "font-size:11px;color:#888;white-space:nowrap;");
            row.appendChild(startLbl);
            const startIn = makeComfyNumberInput(fmt(k.start * 100), "0", 1);
            startIn.min = "0";
            startIn.max = "100";
            css(startIn, startIn.style.cssText + "flex:1;min-width:0;padding:3px 6px;font-size:12px;");
            startIn.addEventListener("change", () => {
                const v = parseFloat(startIn.value);
                k.start = Number.isFinite(v) ? Math.min(100, Math.max(0, v)) / 100 : k.start;
                draw();
            });
            row.appendChild(startIn);
            const strLbl = document.createElement("span");
            strLbl.textContent = "Strength";
            css(strLbl, "font-size:11px;color:#888;white-space:nowrap;");
            row.appendChild(strLbl);
            const strIn = makeComfyNumberInput(fmt(k.strength), "1", 0.05);
            strIn.min = "0";
            css(strIn, strIn.style.cssText + "flex:1;min-width:0;padding:3px 6px;font-size:12px;");
            strIn.addEventListener("change", () => {
                const v = parseFloat(strIn.value);
                k.strength = Number.isFinite(v) ? Math.max(0, v) : k.strength;
                draw();
            });
            row.appendChild(strIn);
            const rm = makeSmallButton("✕");
            rm.title = "Remove keyframe";
            if (kfs.length === 1) rm.style.visibility = "hidden";
            rm.addEventListener("click", () => { kfs.splice(i, 1); draw(); });
            row.appendChild(rm);
            panel.appendChild(row);
        });

        const addBtn = makeSmallButton("+ Keyframe");
        addBtn.style.alignSelf = "flex-start";
        addBtn.addEventListener("click", () => {
            const last = kfs[kfs.length - 1];
            kfs.push({ start: last ? (last.start + 1) / 2 : 0, strength: 1.0 });
            draw();
        });
        panel.appendChild(addBtn);
    }
    draw();
    return panel;
}

// Open the load picker (search bar + folders + flakes) and return the chosen
// flake name, or null. `exclude` keeps a flake from linking to itself.
export async function pickFlakeTarget(family, exclude, kind = "img") {
    try {
        const list = await (await fetch(`/flakes/list?${new URLSearchParams({ family: family || "", kind })}`)).json();
        const flakes = (list.flakes || []).filter(n => n !== exclude);
        const res = await openFileLoadPicker({
            flakes,
            directories: list.directories || [],
            family: family || "",
            kind,
            displayNames: list.display_names || {},
            tagNames: list.tag_names || {},
            favorites: list.favorites || [],
            folderCovers: list.folder_covers || {},
        });
        return res && res.name ? res.name : null;
    } catch { return null; }
}

// LoRA cards for `loras`. `tagName` enables the tag-name checkbox (#274);
// `onOutputTag` adds a toggle putting the LoRA's name in the output stem and
// path, and is called when that changes (#458).
// `onFirstPath` is called when the first LoRA's file changes.
// `loraDir()` gives the folder the LoRA picker opens in (the flake's own
// path, e.g. img/anima/characters); defaults to the family folder.
// `lowFile` adds a LOW file (`path_low`) under the HIGH one, sharing the
// strength (Wan 2.2 animate flakes, #431).
export function renderLoraList(box, loras, { family, tagName = false, onOutputTag, onFirstPath, loraDir, showAdd = true, defaultStrength = 1.0, lowFile = false } = {}) {
    const folder = familyFolder(family);
    // File row for `lora[key]`; only the first LoRA's `path` calls onFirstPath.
    function makePathRow(lora, i, key, label) {
        const pathRow = document.createElement("div");
        css(pathRow, "display:flex;gap:4px;align-items:center;");
        if (label) {
            const tag = document.createElement("span");
            tag.textContent = label;
            css(tag, "flex:0 0 32px;font-size:10px;color:#888;");
            pathRow.appendChild(tag);
        }
        const fileLabel = (v) => v ? v.replace(/\.safetensors?$/i, "").split(/[\\/]/).pop() : "No LoRA selected";
        const firstPath = (v) => { if (i === 0 && key === "path" && v) onFirstPath?.(v); };

        const loraWrap = makeSearchableDropdown([], lora[key] || "", "Select LoRA...");
        loraWrap.container.style.display = "none";
        (async () => {
            try {
                const names = await fetchLoras();
                for (const l of names) loraWrap.datalist.appendChild(Object.assign(document.createElement("option"), { value: l }));
            } catch { /* ignore */ }
        })();

        const pathBox = document.createElement("div");
        css(pathBox, "flex:1;background:#1a1a1a;color:#ddd;border:1px solid #333;padding:6px 8px;border-radius:6px;font-size:13px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;height:32px;box-sizing:border-box;display:flex;align-items:center;");
        pathBox.textContent = fileLabel(lora[key]);
        pathBox.title = lora[key] || "";

        const pathEditBtn = makeSmallButton("...");
        pathEditBtn.title = "Type manually";

        pathBox.addEventListener("click", async () => {
            const result = await openFileBrowser({ type: "loras", defaultPath: loraDir?.() || (folder ? `img/${folder}` : "") });
            if (result && result.file) {
                lora[key] = result.file;
                pathBox.textContent = fileLabel(lora[key]);
                pathBox.title = lora[key] || "";
                loraWrap.element.value = lora[key];
                firstPath(lora[key]);
            }
        });

        pathEditBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            pathBox.style.display = "none";
            pathEditBtn.style.display = "none";
            loraWrap.container.style.display = "block";
            loraWrap.element.focus();
        });

        const commitTyped = () => {
            const val = loraWrap.element.value;
            lora[key] = val;
            pathBox.textContent = fileLabel(val);
            pathBox.title = val;
            pathBox.style.display = "block";
            pathEditBtn.style.display = "inline-block";
            loraWrap.container.style.display = "none";
            firstPath(val);
        };
        loraWrap.element.addEventListener("change", commitTyped);
        loraWrap.element.addEventListener("blur", () => setTimeout(commitTyped, 200));

        pathRow.appendChild(pathBox);
        pathRow.appendChild(pathEditBtn);
        pathRow.appendChild(loraWrap.container);

        if (lora[key]) {
            const clearBtn = makeSmallButton("✕");
            css(clearBtn, "color:#f88;");
            clearBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                lora[key] = "";
                pathBox.textContent = "No LoRA selected";
                pathBox.title = "";
                loraWrap.element.value = "";
            });
            pathRow.appendChild(clearBtn);
        }
        return pathRow;
    }

    // Free-text name field suggesting display names already used in flakes.
    function makeLoraNameInput(value, placeholder) {
        const dd = makeSearchableDropdown([], value, placeholder);
        fetchLoraNames().then(names => {
            for (const n of names) dd.datalist.appendChild(Object.assign(document.createElement("option"), { value: n }));
        }).catch(() => {});
        return dd;
    }

    function renderLoras() {
        box.replaceChildren();
        for (let i = 0; i < loras.length; i++) {
            const lora = loras[i];
            const card = document.createElement("div");
            css(card, "background:#252525;padding:10px;border-radius:6px;display:flex;flex-direction:column;gap:6px;border:1px solid #333;");

            const header = document.createElement("div");
            css(header, "display:flex;gap:6px;align-items:center;");

            header.appendChild(makeScheduleHandle(lora, renderLoras));

            const title = document.createElement("span");
            const titleText = lora.name ? `LoRA: ${lora.name}` : "LoRA";
            title.textContent = titleText;
            css(title, "flex:1;font-size:12px;font-weight:500;color:#aaa;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;");
            header.appendChild(title);

            if (lora.url) {
                const linkIcon = document.createElement("a");
                linkIcon.textContent = "\uD83D\uDD17";
                css(linkIcon, "font-size:12px;text-decoration:none;cursor:pointer;color:#4a9eff;");
                linkIcon.addEventListener("click", (e) => {
                    e.stopPropagation();
                    window.open(lora.url, "_blank");
                });
                header.appendChild(linkIcon);
            }

            const editBtn = document.createElement("button");
            editBtn.innerHTML = lora._editing ? "&#9652;" : "&#9662;";
            css(editBtn, "background:transparent;color:#888;border:none;padding:0;font-size:14px;cursor:pointer;line-height:1;display:flex;align-items:center;justify-content:center;height:20px;width:20px;");
            editBtn.title = "Edit name and URL";
            editBtn.addEventListener("click", () => {
                lora._editing = !lora._editing;
                renderLoras();
            });
            header.appendChild(editBtn);

            const removeBtn = makeSmallButton("\u2715");
            removeBtn.addEventListener("click", () => {
                loras.splice(i, 1);
                renderLoras();
            });
            header.appendChild(removeBtn);

            card.appendChild(header);

            if (lora._editing) {
                const editRow = document.createElement("div");
                css(editRow, "display:flex;flex-direction:column;gap:4px;");
                const nameDD = makeLoraNameInput(lora.name || "", "Display name");
                const nameInput = nameDD.element;
                nameInput.addEventListener("change", () => {
                    lora.name = nameInput.value;
                    if (lora._tag_output) onOutputTag?.();
                    renderLoras();
                });
                const urlInput = makeComfyInput(lora.url || "", "https://civitai.com/models/...");
                urlInput.addEventListener("change", () => {
                    lora.url = urlInput.value;
                    renderLoras();
                });
                editRow.appendChild(makeLabel("Name"));
                editRow.appendChild(nameDD.container);
                if (lowFile) {
                    const lowNameDD = makeLoraNameInput(lora.name_low || "", "Display name of the LOW file");
                    lowNameDD.element.addEventListener("change", () => { lora.name_low = lowNameDD.element.value; });
                    editRow.appendChild(makeLabel("LOW name"));
                    editRow.appendChild(lowNameDD.container);
                }
                if (tagName || onOutputTag) {
                    const tagRow = document.createElement("div");
                    css(tagRow, "display:flex;align-items:center;gap:6px;margin-top:2px;");
                    const addToggle = (text, key, onChange) => {
                        const chk = document.createElement("input");
                        chk.type = "checkbox";
                        chk.checked = !!lora[key];
                        css(chk, "cursor:pointer;margin:0;");
                        const lbl = document.createElement("label");
                        lbl.textContent = text;
                        css(lbl, "font-size:11px;color:#aaa;cursor:pointer;");
                        const toggle = () => { lora[key] = chk.checked; onChange?.(); };
                        chk.addEventListener("change", toggle);
                        lbl.addEventListener("click", () => { chk.checked = !chk.checked; toggle(); });
                        tagRow.append(chk, lbl);
                        return chk;
                    };
                    // Tag-name checkbox (#274): append this LoRA's name to the grid display name.
                    if (tagName) {
                        const tagChk = addToggle("Tag flake with this LoRA's name", "tag_name");
                        // Typing a name into an empty field turns tagging on unless it was set explicitly (#459).
                        nameInput.addEventListener("input", () => {
                            if (lora.tag_name !== undefined || lora.name) return;
                            lora.tag_name = tagChk.checked = true;
                        });
                    }
                    if (onOutputTag) {
                        // _tag_output is runtime-only and stripped on save.
                        const spacer = document.createElement("span");
                        css(spacer, "flex:1;");
                        tagRow.appendChild(spacer);
                        addToggle("Add to output path", "_tag_output", onOutputTag);
                    }
                    editRow.appendChild(tagRow);
                }
                editRow.appendChild(makeLabel("URL"));
                editRow.appendChild(urlInput);
                card.appendChild(editRow);
            }

            card.appendChild(makePathRow(lora, i, "path", lowFile ? "HIGH" : ""));
            if (lowFile) card.appendChild(makePathRow(lora, i, "path_low", "LOW"));

            const strSlider = makeComfyValueSlider(lora.strength ?? 1.0, -10, 10, 0.05, (v) => {
                lora.strength = v;
            });
            card.appendChild(strSlider);
            if (lora.schedule) card.appendChild(makeSchedulePanel(lora));

            box.appendChild(card);
        }

        if (showAdd) {
            const addBtn = makeSmallButton("+ Add LoRA");
            addBtn.addEventListener("click", () => {
                // Open new LoRA entries expanded (name + URL visible).
                // _editing is runtime-only and stripped on save.
                loras.push({ name: "", url: "", path: "", strength: defaultStrength, _editing: true });
                renderLoras();
            });
            box.appendChild(addBtn);
        }
    }
    renderLoras();
}

export function serializeLoras(loras) {
    return loras.map(l => ({
        name: l.name || "",
        url: l.url || "",
        path: l.path || "",
        ...(l.name_low ? { name_low: l.name_low } : {}),
        ...(l.path_low ? { path_low: l.path_low } : {}),
        strength: l.strength ?? 1.0,
        ...(l.tag_name ? { tag_name: true } : {}),
        ...(l.schedule?.length ? { schedule: l.schedule } : {}),
    }));
}

// Flake links as { target, variant, lora_strengths, schedule? }, with the
// legacy single `flake_link` normalized into the list (#234).
export function normalizeLinks(data) {
    return (Array.isArray(data.flake_links)
        ? data.flake_links
        : (data.flake_link ? [data.flake_link] : [])
    ).filter(l => l && l.target).map(l => ({
        target: String(l.target || ""),
        variant: { ...(l.variant || {}) },
        lora_strengths: Array.isArray(l.lora_strengths) ? [...l.lora_strengths] : [],
        variant_loras: JSON.parse(JSON.stringify(l.variant_loras || {})),
        ...(Array.isArray(l.schedule) ? { schedule: l.schedule.map(k => ({ ...k })) } : {}),
    }));
}

// `title` shows the linked flake's yaml name once it loads.
function renderOneLinkOverrides(link, box, title) {
    box.replaceChildren();
    if (!link.target) return;
    (async () => {
        let linkedData;
        try {
            linkedData = await fetchFlake(link.target);
        } catch {
            const err = document.createElement("div");
            err.textContent = `Target not found: ${link.target}`;
            css(err, "font-size:11px;color:#f99;");
            box.appendChild(err);
            return;
        }
        if (linkedData.name) title.textContent = linkedData.name;
        const variants = linkedData.variants || linkedData.options || {};
        if (Object.keys(variants).length > 0) {
            const vLabel = document.createElement("div");
            vLabel.textContent = "Variant choice override (saved on this flake)";
            css(vLabel, "font-size:11px;color:#aaa;font-weight:500;");
            box.appendChild(vLabel);
            const targetDefaults = variantDefaultsOf(variants);
            for (const [group, choices] of Object.entries(variants)) {
                const targetDefault = targetDefaults[group];
                const row = document.createElement("div");
                css(row, "display:flex;gap:8px;align-items:center;");
                const gLabel = document.createElement("span");
                gLabel.textContent = group;
                css(gLabel, "flex:0 0 120px;font-size:12px;color:#bbb;");
                row.appendChild(gLabel);
                // The target's default choice shows as "<choice> (default)" = "" (#419).
                const v = link.variant?.[group] || "";
                const dd = makeComfyDropdown(variantDropdownOptions(Object.keys(choices), targetDefault), v === targetDefault ? "" : v);
                // Strengths of the chosen (or the target's default) choice LoRAs (#414).
                const vlBox = document.createElement("div");
                css(vlBox, "display:flex;flex-direction:column;gap:6px;");
                const renderVl = () => {
                    vlBox.replaceChildren();
                    const choice = link.variant?.[group] || targetDefault;
                    const choiceLoras = choices[choice]?.loras;
                    if (!Array.isArray(choiceLoras)) return;
                    choiceLoras.forEach((lr, i) => {
                        const vrow = document.createElement("div");
                        css(vrow, "display:flex;gap:8px;align-items:center;padding-left:128px;");
                        const nm = document.createElement("span");
                        nm.textContent = lr.name || String(lr.path || `LoRA ${i + 1}`).split(/[\\/]/).pop().replace(/\.[^.]+$/, "");
                        css(nm, "flex:0 0 160px;font-size:12px;color:#bbb;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;");
                        vrow.appendChild(nm);
                        const slider = makeComfyValueSlider(link.variant_loras?.[group]?.[choice]?.[i] ?? lr.strength ?? 1.0, -10, 10, 0.05, (v) => {
                            const slots = (((link.variant_loras ||= {})[group] ||= {})[choice] ||= []);
                            while (slots.length <= i) slots.push(null);
                            slots[i] = v;
                        });
                        slider.style.flex = "1";
                        vrow.appendChild(slider);
                        const resetBtn = makeSmallButton("↺");
                        resetBtn.title = "Use linked flake's default strength";
                        resetBtn.addEventListener("click", () => {
                            const slots = link.variant_loras?.[group]?.[choice];
                            if (slots) slots[i] = null;
                            renderVl();
                        });
                        vrow.appendChild(resetBtn);
                        vlBox.appendChild(vrow);
                    });
                };
                dd.element.addEventListener("change", () => {
                    link.variant = link.variant || {};
                    if (dd.element.value) link.variant[group] = dd.element.value;
                    else delete link.variant[group];
                    renderVl();
                });
                css(dd.container, "flex:1;min-width:0;");
                row.appendChild(dd.container);
                box.append(row, vlBox);
                renderVl();
            }
        }
        // Linked flake's LoRAs — the modern `loras` list, or a
        // legacy single LoRA stored as `path`/`strength` (#300).
        // Without the legacy fallback, a single-LoRA target shows
        // no override sliders at all.
        const loras = (Array.isArray(linkedData.loras) && linkedData.loras.length)
            ? linkedData.loras
            : (linkedData.path ? [{ name: "", path: linkedData.path, strength: linkedData.strength ?? 1.0 }] : []);
        if (loras.length > 0) {
            const lLabel = document.createElement("div");
            lLabel.textContent = "LoRA strength overrides";
            css(lLabel, "font-size:11px;color:#aaa;font-weight:500;margin-top:4px;");
            box.appendChild(lLabel);
            link.lora_strengths = link.lora_strengths || [];
            while (link.lora_strengths.length < loras.length) link.lora_strengths.push(null);
            loras.forEach((lr, i) => {
                const row = document.createElement("div");
                css(row, "display:flex;gap:8px;align-items:center;");
                const nm = document.createElement("span");
                nm.textContent = lr.name || lr.path || `LoRA ${i + 1}`;
                css(nm, "flex:0 0 160px;font-size:12px;color:#bbb;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;");
                row.appendChild(nm);
                const cur = link.lora_strengths[i];
                const defaultStrength = lr.strength ?? 1.0;
                const initial = (cur === null || cur === undefined) ? defaultStrength : cur;
                // makeSmallValueSlider returns a bare element (not {container}).
                // The old `.container` access made css() throw, so the
                // sliders never rendered — only the label did (#307).
                // Range matches the grid override dropdown (-10..10).
                // Uses the larger makeComfyValueSlider for readability (#312).
                const slider = makeComfyValueSlider(initial, -10, 10, 0.05, (v) => {
                    link.lora_strengths[i] = v;
                });
                slider.style.flex = "1";
                row.appendChild(slider);
                const resetBtn = makeSmallButton("↺");
                resetBtn.title = "Use linked flake's default strength";
                resetBtn.addEventListener("click", () => {
                    link.lora_strengths[i] = null;
                    renderOneLinkOverrides(link, box);
                });
                row.appendChild(resetBtn);
                box.appendChild(row);
            });
        }
    })();
}

// Flake link cards (#234) appended to `host`: the linked flake's cover (sized
// like a variant choice image) and name, Change (via `pickTarget`), remove and
// drag to reorder, then overrides of the target's variant choices and LoRA
// strengths, and its schedule. `rerender` redraws the owning list.
export function renderLinkCards(host, links, pickTarget, rerender) {
    const drag = { idx: null };
    links.forEach((link, li) => {
        const card = document.createElement("div");
        css(card, "background:#252525;padding:8px;border-radius:6px;border:1px solid #333;display:flex;gap:8px;align-items:flex-start;");
        const cover = document.createElement("div");
        css(cover, `flex:0 0 160px;height:234px;border-radius:4px;border:1px solid #333;background:#1a1a1a url("${getCoverUrl(link.target, THUMB)}") center/cover no-repeat;`);
        const body = document.createElement("div");
        css(body, "flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;");
        card.append(cover, body);
        const header = document.createElement("div");
        css(header, "display:flex;gap:8px;align-items:center;");
        const handle = makeScheduleHandle(link, rerender);
        makeReorderable(handle, card, links, li, host, drag, rerender);
        header.appendChild(handle);
        // The file stem until the yaml `name` loads; stems often differ from it.
        const title = document.createElement("span");
        title.textContent = link.target ? link.target.split("/").pop() : "(no target)";
        title.title = link.target || "";
        css(title, "flex:1;font-size:12px;font-weight:500;color:#cdd;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;");
        header.appendChild(title);
        const changeBtn = makeSmallButton("Change");
        changeBtn.addEventListener("click", async () => {
            const picked = await pickTarget();
            if (picked && picked !== link.target) {
                link.target = picked;
                link.variant = {};
                link.lora_strengths = [];
                link.variant_loras = {};
                rerender();
            }
        });
        header.appendChild(changeBtn);
        const removeBtn = makeSmallButton("✕");
        removeBtn.addEventListener("click", () => { links.splice(li, 1); rerender(); });
        header.appendChild(removeBtn);
        body.appendChild(header);
        const ovrBox = document.createElement("div");
        css(ovrBox, "display:flex;flex-direction:column;gap:6px;");
        body.appendChild(ovrBox);
        renderOneLinkOverrides(link, ovrBox, title);
        if (link.schedule) body.appendChild(makeSchedulePanel(link));
        host.appendChild(card);
    });
}

export function renderLinkList(box, links, pickTarget) {
    function renderLinks() {
        box.replaceChildren();
        renderLinkCards(box, links, pickTarget, renderLinks);
        const addBtn = makeSmallButton("+ Add flake link");
        addBtn.addEventListener("click", async () => {
            const picked = await pickTarget();
            if (picked) {
                links.push({ target: picked, variant: {}, lora_strengths: [] });
                renderLinks();
            }
        });
        box.appendChild(addBtn);
    }
    renderLinks();
}

export function serializeLinks(links) {
    const outLinks = [];
    for (const link of links) {
        if (!link || !link.target) continue;
        const out = { target: link.target };
        const variant = link.variant ? Object.fromEntries(Object.entries(link.variant).filter(([, v]) => v)) : {};
        if (Object.keys(variant).length > 0) out.variant = variant;
        // Drop trailing nulls to keep the yaml clean.
        let strengths = (link.lora_strengths || []).slice();
        while (strengths.length && (strengths[strengths.length - 1] === null || strengths[strengths.length - 1] === undefined)) {
            strengths.pop();
        }
        if (strengths.length > 0) out.lora_strengths = strengths;
        const variantLoras = {};
        for (const [g, choices] of Object.entries(link.variant_loras || {})) {
            for (const [c, slots] of Object.entries(choices || {})) {
                const kept = (slots || []).slice();
                while (kept.length && (kept[kept.length - 1] === null || kept[kept.length - 1] === undefined)) kept.pop();
                if (kept.length) (variantLoras[g] ||= {})[c] = kept;
            }
        }
        if (Object.keys(variantLoras).length > 0) out.variant_loras = variantLoras;
        if (link.schedule?.length) out.schedule = link.schedule;
        outLinks.push(out);
    }
    return outLinks;
}

// Drag `handle` to move `card` (items[i]) within `host` (#477). `drag` holds
// the dragged index and is shared by the cards of one render. Only our own
// drags stop propagating, so parent variant choice cards keep their reorder.
function makeReorderable(handle, card, items, i, host, drag, rerender) {
    const clearIndicators = () => {
        for (const ind of host.querySelectorAll(":scope > .reorder-drop-indicator")) ind.remove();
    };
    handle.draggable = true;
    handle.style.cursor = "grab";
    handle.title = handle.title ? `Drag to reorder • click for ${handle.title.toLowerCase()}` : "Drag to reorder";
    handle.addEventListener("dragstart", (e) => {
        e.stopPropagation();
        drag.idx = i;
        card.style.opacity = "0.4";
        e.dataTransfer.effectAllowed = "move";
    });
    handle.addEventListener("dragend", (e) => {
        e.stopPropagation();
        drag.idx = null;
        card.style.opacity = "";
        clearIndicators();
    });
    card.addEventListener("dragover", (e) => {
        if (drag.idx === null) return;
        e.stopPropagation();
        if (drag.idx === i) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        clearIndicators();
        const indicator = document.createElement("div");
        indicator.className = "reorder-drop-indicator";
        css(indicator, "height:2px;background:#2a6acf;border-radius:1px;margin:2px 0;");
        const rect = card.getBoundingClientRect();
        const above = (e.clientY - rect.top) < rect.height / 2;
        host.insertBefore(indicator, above ? card : card.nextSibling);
    });
    card.addEventListener("dragleave", (e) => {
        const rect = card.getBoundingClientRect();
        if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) clearIndicators();
    });
    card.addEventListener("drop", (e) => {
        if (drag.idx === null) return;
        e.stopPropagation();
        e.preventDefault();
        clearIndicators();
        const src = drag.idx;
        drag.idx = null;
        if (src === i) return;
        const rect = card.getBoundingClientRect();
        let dst = (e.clientY - rect.top) < rect.height / 2 ? i : i + 1;
        if (src < dst) dst--;
        if (dst === src) return;
        items.splice(dst, 0, ...items.splice(src, 1));
        rerender();
    });
}

// Option rows (#464): the `prompt_options` of a flake or variant choice, each a
// name, a positive prompt and whether it is on by default.
export function renderOptionList(box, options) {
    const taCss = "background:#1a1a1a;color:#ddd;border:1px solid #333;padding:6px 8px;border-radius:6px;font-size:13px;width:100%;box-sizing:border-box;font-family:inherit;outline:none;";

    function renderOptions() {
        box.replaceChildren();
        const drag = { idx: null };
        options.forEach((opt, i) => {
            const card = document.createElement("div");
            css(card, "background:#252525;padding:6px;border-radius:6px;border:1px solid #333;display:flex;flex-direction:column;gap:6px;");
            const header = document.createElement("div");
            css(header, "display:flex;gap:8px;align-items:center;");
            const dragHandle = document.createElement("span");
            dragHandle.textContent = "☰";
            css(dragHandle, "color:#666;font-size:12px;padding:0 4px;user-select:none;");
            makeReorderable(dragHandle, card, options, i, box, drag, renderOptions);
            const nameInput = makeComfyInput(opt.name || "", "Name, e.g. decorations");
            nameInput.addEventListener("input", () => { opt.name = nameInput.value; });
            const onWrap = document.createElement("label");
            css(onWrap, "display:flex;align-items:center;gap:4px;font-size:11px;color:#aaa;white-space:nowrap;cursor:pointer;");
            const onChk = document.createElement("input");
            onChk.type = "checkbox";
            onChk.checked = !!opt.default;
            css(onChk, "width:14px;height:14px;cursor:pointer;margin:0;");
            onChk.addEventListener("change", () => { opt.default = onChk.checked; });
            onWrap.append(onChk, "On by default");
            const removeBtn = makeSmallButton("✕");
            removeBtn.addEventListener("click", () => {
                options.splice(i, 1);
                renderOptions();
            });
            header.append(dragHandle, nameInput, onWrap, removeBtn);
            const promptRow = document.createElement("div");
            css(promptRow, "display:flex;gap:6px;align-items:flex-start;");
            // Prompts wrap and grow like the flake prompt fields (#475).
            const posInput = makeTextarea(opt.positive || "", "Positive prompt", 1);
            css(posInput, taCss);
            posInput.addEventListener("input", () => { opt.positive = posInput.value; });
            attachAutoGrow(posInput);
            promptRow.appendChild(posInput);
            // Optional negative (#467), added like a flake prompt's.
            if (opt.negative != null) {
                const negInput = makeTextarea(opt.negative, "Negative prompt", 1);
                css(negInput, taCss);
                negInput.addEventListener("input", () => { opt.negative = negInput.value; });
                attachAutoGrow(negInput);
                const negRemove = makeSmallButton("✕");
                negRemove.title = "Remove negative prompt";
                negRemove.addEventListener("click", () => {
                    delete opt.negative;
                    renderOptions();
                });
                promptRow.append(negInput, negRemove);
            } else {
                const negBtn = makeSmallButton("+ Negative");
                negBtn.style.whiteSpace = "nowrap";
                negBtn.addEventListener("click", () => {
                    opt.negative = "";
                    renderOptions();
                });
                promptRow.appendChild(negBtn);
            }
            card.append(header, promptRow);
            box.appendChild(card);
        });
        const addBtn = makeSmallButton("+ option");
        addBtn.addEventListener("click", () => {
            options.push({ name: "", positive: "" });
            renderOptions();
        });
        box.appendChild(addBtn);
    }
    renderOptions();
}

export function serializeOptions(options) {
    return options.filter(o => o?.name?.trim()).map(o => ({
        name: o.name.trim(),
        positive: (o.positive || "").trim(),
        ...(o.negative?.trim() ? { negative: o.negative.trim() } : {}),
        ...(o.default ? { default: true } : {}),
    }));
}

// Toggler input (#464): `-name` turns an upstream option off, `name` / `+name` on.
// A datalist suggests option names used in any flake for the last token,
// each as the whole completed value (#466).
let togglerListId = 0;
export function makeTogglerInput(owner) {
    const wrap = document.createElement("div");
    css(wrap, "flex:1;min-width:0;");
    const input = makeComfyInput(owner.toggler || "", "e.g. -tails, -face, +front");
    const list = document.createElement("datalist");
    list.id = `flake-toggler-names-${++togglerListId}`;
    input.setAttribute("list", list.id);
    const suggest = async () => {
        const names = await fetchOptionNames().catch(() => []);
        const [, head, sign, token] = input.value.match(/^((?:.*,)?\s*)([+-]?)\s*([^,]*)$/);
        const typed = token.trim().toLowerCase();
        list.replaceChildren(...names
            .filter(n => n.toLowerCase().startsWith(typed) && n.toLowerCase() !== typed)
            .map(n => Object.assign(document.createElement("option"), { value: `${head}${sign}${n}` })));
    };
    input.addEventListener("focus", suggest);
    input.addEventListener("input", () => {
        owner.toggler = input.value;
        suggest();
    });
    wrap.append(input, list);
    return wrap;
}

// Prompt cards (#371), shared by a flake's Prompts field and its variant
// choices (#468): positive + optional negative, each removable, with a
// schedule handle. Removing the last prompt calls onEmpty.
export function renderPromptList(box, prompts, onEmpty) {
    const taCss = "background:#1a1a1a;color:#ddd;border:1px solid #333;padding:6px;border-radius:4px;font-size:12px;width:100%;box-sizing:border-box;font-family:inherit;outline:none;";

    function removePrompt(i) {
        prompts.splice(i, 1);
        if (prompts.length) renderPrompts();
        else onEmpty();
    }

    function renderPrompts() {
        box.replaceChildren();
        if (!prompts.length) prompts.push({});
        prompts.forEach((prompt, i) => {
            const card = document.createElement("div");
            css(card, "background:#252525;padding:8px;border-radius:6px;border:1px solid #333;display:flex;flex-direction:column;gap:6px;");
            const header = document.createElement("div");
            css(header, "display:flex;gap:6px;align-items:center;");
            header.appendChild(makeScheduleHandle(prompt, renderPrompts));
            const title = document.createElement("span");
            title.textContent = `Prompt ${i + 1}`;
            css(title, "flex:1;font-size:12px;font-weight:500;color:#aaa;");
            header.appendChild(title);
            if (prompts.length > 1) {
                const removeBtn = makeSmallButton("✕");
                removeBtn.title = "Remove prompt";
                removeBtn.addEventListener("click", () => removePrompt(i));
                header.appendChild(removeBtn);
            }
            card.appendChild(header);

            const row = document.createElement("div");
            css(row, "display:flex;gap:8px;align-items:stretch;");
            card.appendChild(row);
            const posCol = document.createElement("div");
            css(posCol, "display:flex;flex-direction:column;gap:4px;min-width:0;");
            row.appendChild(posCol);
            const negCol = document.createElement("div");
            css(negCol, "display:flex;flex-direction:column;gap:4px;min-width:0;");
            row.appendChild(negCol);

            const hasNeg = prompt.negative != null;
            // Positive spans the width when alone; equal split with a
            // negative present. The "+ Negative" placeholder stays
            // compact so it never steals the positive's space (#264).
            posCol.style.flex = hasNeg ? "1 1 0" : "1 1 auto";
            negCol.style.flex = hasNeg ? "1 1 0" : "0 0 auto";

            // A positive prompt is always present by default (#332) — no
            // "+ Positive" button. Seed an empty string when missing.
            if (prompt.positive == null) prompt.positive = "";
            const posTA = makeTextarea(prompt.positive, "positive prompt", 3);
            css(posTA, taCss);
            posTA.addEventListener("change", () => { prompt.positive = posTA.value; });
            posTA.addEventListener("input", () => { prompt.positive = posTA.value; });
            attachAutoGrow(posTA);
            posCol.appendChild(makeHoverRemoveWrapper(posTA, () => {
                if (prompt.negative == null) removePrompt(i);
                else { prompt.positive = null; renderPrompts(); }
            }, "Remove positive prompt"));

            if (hasNeg) {
                const negTA = makeTextarea(prompt.negative, "negative prompt", 2);
                css(negTA, taCss);
                negTA.addEventListener("change", () => { prompt.negative = negTA.value; });
                negTA.addEventListener("input", () => { prompt.negative = negTA.value; });
                attachAutoGrow(negTA);
                negCol.appendChild(makeHoverRemoveWrapper(negTA, () => {
                    if (prompt.positive == null) removePrompt(i);
                    else { prompt.negative = null; renderPrompts(); }
                }, "Remove negative prompt"));
            } else {
                const negBtn = document.createElement("button");
                negBtn.textContent = "+ Negative";
                css(negBtn, "align-self:flex-start;cursor:pointer;border-radius:4px;font-size:13px;background:#2a2a2a;color:#999;border:1px dashed #555;transition:background 0.15s ease;user-select:none;box-sizing:border-box;white-space:nowrap;padding:6px 10px;");
                negBtn.addEventListener("mouseenter", () => { negBtn.style.background = "#333"; });
                negBtn.addEventListener("mouseleave", () => { negBtn.style.background = "#2a2a2a"; });
                negBtn.addEventListener("click", () => {
                    prompt.negative = "";
                    renderPrompts();
                });
                negCol.appendChild(negBtn);
            }
            if (prompt.schedule) card.appendChild(makeSchedulePanel(prompt));
            box.appendChild(card);
        });
        const addBtn = makeSmallButton("+ Add prompt");
        addBtn.addEventListener("click", () => {
            prompts.push({});
            renderPrompts();
        });
        box.appendChild(addBtn);
    }
    renderPrompts();
}

export function serializePrompts(prompts) {
    return prompts.map(p => {
        const out = {};
        if (p.positive != null) out.positive = p.positive;
        if (p.negative != null) out.negative = p.negative;
        if (p.schedule?.length) out.schedule = p.schedule;
        return out;
    });
}
