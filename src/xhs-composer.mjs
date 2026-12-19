// The caller must supply a trusted, live lease for a newly created composer.
// A blank-looking DOM or an arbitrary attribute does not establish ownership.
export function pinXhsComposer(lease, { origin, route, selectors }) {
  const { form, isCurrent } = lease;
  const one = selector => {
    const matches = form.querySelectorAll(selector);
    if (matches.length !== 1) throw Error("未能唯一核对小红书编辑器控件");
    return matches[0];
  };
  if (location.origin !== origin || location.pathname !== route || !form?.isConnected ||
      form.ownerDocument !== document || typeof isCurrent !== "function" || isCurrent() !== true)
    throw Error("无法核实小红书新建编辑器，请手动发布");
  return { lease, form, document, origin, route, selectors, controls: {
    upload: one(selectors.upload), title: one(selectors.title),
    body: one(selectors.body), media: one(selectors.media),
  } };
}

// Runs in a single renderer turn. A write cannot follow a locator into another
// document, composer or control after its verification.
export function xhsComposerStep({ pinned, expected, action, value }) {
  const { lease, form, selectors, controls } = pinned;
  const assertIdentity = () => {
    if (location.origin !== pinned.origin || location.pathname !== pinned.route ||
        document !== pinned.document || form.ownerDocument !== document || !form.isConnected ||
        lease.isCurrent() !== true)
      throw Error("小红书编辑器或原草稿已变化，已停止填写");
    for (const [name, control] of Object.entries(controls)) {
      const matches = form.querySelectorAll(selectors[name]);
      if (!control.isConnected || matches.length !== 1 || matches[0] !== control)
        throw Error("小红书编辑器控件已变化，已停止填写");
    }
  };
  const normalize = text => text.replace(/\r/g, "").replace(/\n+/g, "\n").trim();
  const assertState = () => {
    assertIdentity();
    const count = controls.media.querySelectorAll(selectors.items).length;
    if (controls.title.value !== expected.title || normalize(controls.body.innerText) !== normalize(expected.body))
      throw Error("小红书编辑器已有不同文案，已停止填写");
    if (action === "wait" && count === expected.count - 1) return false;
    if (count !== expected.count) throw Error("小红书编辑器图片数量已变化，已停止填写");
    return true;
  };
  if (!assertState()) return false;
  if (action === "upload") {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(value.base64), char => char.charCodeAt(0))], value.name, { type: value.type }));
    controls.upload.files = data.files;
    controls.upload.dispatchEvent(new Event("input", { bubbles: true }));
    // An input handler can synchronously restore a different draft.
    assertState();
    controls.upload.dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (action === "title") {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(controls.title, value);
    controls.title.dispatchEvent(new Event("input", { bubbles: true }));
  }
  if (action === "body") {
    controls.body.focus({ preventScroll: true });
    assertState();
    const data = new DataTransfer();
    data.setData("text/plain", value);
    if (controls.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }))) {
      assertState();
      if (document.activeElement !== controls.body) throw Error("小红书正文焦点已变化，已停止填写");
      document.execCommand("insertText", false, value);
    }
  }
  return true;
}
