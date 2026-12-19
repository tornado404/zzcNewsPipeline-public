const labels = {text:"文本大模型", image:"生图大模型"};
const protocols = {
  "openai-completions":"OpenAI Chat Completions",
  "openai-responses":"OpenAI Responses",
};
const roles = Object.keys(labels);

export function modelSettingsDialog(dialog, api) {
  const grid = dialog.querySelector(".model-settings-grid");
  const status = dialog.querySelector("[data-model-status]");
  let saving = false, generation = 0;
  dialog.querySelector("[data-close-models]").onclick = () => dialog.close();
  dialog.addEventListener("close", () => { generation++; grid.replaceChildren(); status.textContent = ""; });
  dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });

  const make = (tag, title) => {
    const n = document.createElement(tag);
    if (title) n.textContent = title;
    return n;
  };
  const button = (title, click) => {
    const n = make("button", title);
    n.type = "button";
    n.onclick = click;
    return n;
  };

  function card(role, settings) {
    const value = settings[role];
    const other = roles.find(item => item !== role);
    const form = make("form");
    form.className = "model-settings-card";
    form.append(make("h3", labels[role]), make("p", value.configured ? "工作台配置已启用" : "当前使用 DSH 配置"));
    const appendLabel = (title, field) => {
      const label = make("label", title);
      label.append(field);
      form.append(label);
    };
    const input = (title, val, max, type = "text") => {
      const n = make("input");
      n.type = type;
      n.value = val || "";
      n.maxLength = max;
      n.autocomplete = type === "password" ? "new-password" : "off";
      n.required = true;
      appendLabel(title, n);
      return n;
    };
    const provider = input("供应商", value.provider, 64);
    const protocol = make("select");
    for (const [id, title] of Object.entries(protocols)) {
      if (role === "image" && id !== "openai-responses") continue;
      protocol.add(new Option(title, id));
    }
    if (value.protocol) protocol.value = value.protocol;
    appendLabel("接口协议", protocol);
    const model = input("模型 ID", value.model, 160);
    const baseURL = input("服务地址（Base URL）", value.baseURL, 512, "url");
    baseURL.placeholder = "https://example.com/v1";
    if (role === "image") {
      const hint = make("p", "生图服务须支持 image_generation 和读取图片文字。");
      hint.className = "muted";
      form.append(hint);
    }
    let keyAction = "keep";
    const editor = make("div");
    // Read-only preview contains only the server's mask, never the original key.
    const keyState = make("input");
    keyState.type = "text";
    keyState.readOnly = true;
    keyState.autocomplete = "off";
    keyState.setAttribute("aria-label", "已保存 API 密钥（脱敏）");
    keyState.onclick = () => changeKey("replace");
    keyState.onkeydown = event => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      changeKey("replace");
    };
    const key = make("input");
    key.type = "password";
    key.placeholder = "输入完整密钥";
    key.setAttribute("aria-label", "新 API 密钥");
    key.autocomplete = "new-password";
    key.maxLength = 4096;
    const change = button(value.configured ? "更换" : "输入密钥", () => changeKey("replace"));
    const remove = button("移除已保存密钥", () => changeKey("clear"));
    const hint = make("p", "按回车或点击「清空输入」可清空整框，不会保存或删除旧密钥。");
    hint.className = "muted";
    hint.id = "model-key-help-" + role;
    key.setAttribute("aria-describedby", hint.id);
    function clearEntry() {
      key.value = "";
      key.focus();
    }
    const clear = button("清空输入", clearEntry);
    key.onkeydown = event => {
      if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      clearEntry();
    };
    const cancel = button("取消密钥变更", () => changeKey("keep"));
    function changeKey(action) {
      keyAction = action;
      key.value = "";
      key.required = action === "replace";
      key.hidden = action !== "replace";
      keyState.hidden = action === "replace";
      keyState.value = action === "clear" ? "保存后移除，恢复使用 DSH 配置" : value.keyMask || "未设置";
      keyState.disabled = action === "clear";
      remove.hidden = !value.configured || action !== "keep";
      clear.hidden = hint.hidden = action !== "replace";
      change.hidden = action === "replace";
      cancel.hidden = action === "keep";
      if (action === "replace") key.focus();
    }
    editor.append(keyState, key, change, clear, remove, cancel, hint);
    form.append(make("p", "API 密钥"), editor);
    changeKey("keep");
    const actions = make("div");
    actions.className = "buttons";
    const copy = button("从" + labels[other] + "一键拷贝", () => {
      changeKey("keep");
      provider.value = settings[other].provider;
      model.value = settings[other].model;
      baseURL.value = settings[other].baseURL;
      if (Object.hasOwn(protocols, settings[other].protocol) && Array.from(protocol.options).some(o => o.value === settings[other].protocol))
        protocol.value = settings[other].protocol;
      status.textContent = value.configured && (value.provider !== provider.value || value.baseURL !== baseURL.value || value.protocol !== protocol.value)
        ? "已拷贝配置；请为新服务输入密钥，或明确移除旧密钥。"
        : "已拷贝配置；密钥未拷贝。请检查接口协议，修改后保存。";
    });
    copy.disabled = !settings[other].baseURL;
    const save = make("button", "保存" + labels[role]);
    save.type = "submit";
    actions.append(copy, save);
    form.append(actions);
    form.onsubmit = async event => {
      event.preventDefault();
      if (saving) return;
      saving = true;
      const current = generation;
      const close = dialog.querySelector("[data-close-models]");
      close.disabled = true;
      form.inert = true;
      // These forms remain mounted independently; never erase unsaved edits in the other card.
      status.textContent = "正在保存…";
      try {
        const next = await api("save_model_setting", {
          role, provider: provider.value, protocol: protocol.value, model: model.value,
          baseURL: baseURL.value, keyAction, ...(keyAction === "replace" ? {apiKey:key.value} : {}),
        });
        if (current !== generation) return;
        key.value = "";
        settings[role] = next[role];
        form.replaceWith(card(role, settings));
        const siblingCopy = grid.querySelector('button[data-copy-from="' + role + '"]');
        if (siblingCopy) siblingCopy.disabled = !next[role].baseURL;
        status.textContent = labels[role] + "已保存，下次任务生效。";
      } catch (error) {
        if (current === generation) status.textContent = error.message;
      } finally { saving = false; form.inert = false; close.disabled = false; }
    };
    copy.dataset.copyFrom = other;
    return form;
  }

  return {
    async open() {
      if (dialog.open) return;
      const current = ++generation;
      dialog.showModal();
      status.textContent = "正在读取模型设置…";
      try {
        const settings = await api("model_settings");
        if (current !== generation) return;
        grid.replaceChildren(...roles.map(role => card(role, settings)));
        status.textContent = "";
      } catch (error) {
        if (current === generation) status.textContent = error.message;
      }
    },
  };
}
