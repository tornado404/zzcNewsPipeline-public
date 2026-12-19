const $ = id => document.getElementById(id);
const defaultOrigin = "http://127.0.0.1:3088";
const message = text => { $("message").textContent = text || ""; };
let state = {}, busy = false, checking = false, generation = 0;
const connected = () => $("connection").dataset.state === "online";

function localOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) ||
      url.pathname !== "/" || url.search || url.hash || url.username || url.password)
    throw Error("请输入本机工作台地址");
  return url.origin;
}

async function request(action, payload = {}, origin = state.origin, token = state.token) {
  let response;
  try {
    response = await fetch(localOrigin(origin) + "/news/extension", {
      method: "POST", redirect: "error", credentials: "omit",
      signal: AbortSignal.timeout(action === "capture" ? 90000 : 6000),
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: JSON.stringify({ action, payload }),
    });
  } catch {
    throw Error("工作台未响应，素材已保留。请启动「文章工作台」。");
  }
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw Error("请检查服务地址，并确认 DSH 已启用文章工作台插件");
  const result = await response.json();
  if (!response.ok) throw Object.assign(Error(result.error || "连接失败"), { status: response.status });
  return result;
}

function connection(kind, text) {
  $("connection").dataset.state = kind;
  $("connection").textContent = text;
  $("disconnect").disabled = !state.token || busy;
  if (kind === "unpaired") $("settings").open = true;
}

async function save(changes) {
  await chrome.storage.local.set(changes);
  Object.assign(state, changes);
}

function controls() {
  const pending = state.pending;
  $("open").href = state.origin + "/news/";
  $("send").disabled = busy || (!pending && !state.excerpts.length);
  $("send").textContent = pending ? "重试已确认的素材" :
    state.excerpts.some(e => e.x) ? "保存素材，核对原文" : "确认素材并生成角度";
  $("pending").textContent = pending ?
    "有 " + pending.excerpts.length + " 条已确认的素材等待回执。取消等待会保留素材，不能撤回已送达的任务。" : "";
  $("cancel").hidden = !pending;
  $("cancel").disabled = $("pair").disabled = busy;
  $("disconnect").disabled = !state.token || busy;
}

async function run(fn) {
  if (busy) return;
  busy = true;
  generation++;
  controls();
  message("");
  try { await fn(); }
  catch (error) {
    if (error.status === 401) {
      await save({ token: null });
      connection("unpaired", error.message);
    }
    message(error.message);
  } finally { busy = false; controls(); }
}

// All panels and the service worker use the same extension-origin lock.
const edit = fn => navigator.locks.request("zzc-materials", async () => {
  const { excerpts = [] } = await chrome.storage.local.get("excerpts");
  return fn(excerpts);
});

function renderExcerpts() {
  $("excerpts").replaceChildren();
  for (const entry of state.excerpts) {
    const box = document.createElement("div");
    box.className = "excerpt";
    const link = document.createElement("a");
    link.textContent = entry.title || entry.url;
    link.href = entry.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const text = document.createElement("p");
    text.textContent = entry.text;
    const note = document.createElement("textarea");
    note.placeholder = "备注";
    note.maxLength = 2000;
    note.value = entry.note;
    const remove = document.createElement("button");
    remove.textContent = "删除";
    const change = deleting => edit(async excerpts => {
      const i = excerpts.findIndex(e => e.capturedAt === entry.capturedAt && e.url === entry.url && e.text === entry.text);
      if (i < 0) return;
      if (deleting) excerpts.splice(i, 1);
      else excerpts[i].note = note.value;
      await save({ excerpts });
    }).catch(e => message(e.message));
    note.oninput = () => change(false);
    remove.onclick = () => change(true);
    box.append(link, text, note, remove);
    $("excerpts").append(box);
  }
  controls();
}

async function openTask(id) {
  const url = new URL("/news/?article=" + encodeURIComponent(id), state.origin);
  const tabs = await chrome.tabs.query({ url: url.protocol + "//" + url.hostname + "/news/*" });
  const tab = tabs.find(t => t.url && new URL(t.url).origin === state.origin &&
    /^\/news\/?$/.test(new URL(t.url).pathname));
  if (!tab) return chrome.tabs.create({ url: url.href });
  try { await chrome.tabs.sendMessage(tab.id, { article: id }); }
  catch { await chrome.tabs.update(tab.id, { url: url.href }); }
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

function renderTask() {
  const task = state.task;
  const area = $("task");
  area.replaceChildren();
  if (!task) { area.textContent = "还没有提交素材"; return; }
  const labels = {
    uploaded: task.error ? "生成角度失败，可重试" : "素材已导入，请核对原文",
    angles_queued: "等待生成角度", generating_angles: "正在生成角度",
    choose_angle: "请选择写作角度", writing: "正在生成图文", preview: "图文预览已就绪",
    revising: "正在修改", preparing: "正在填写草稿", submitting: "正在提交",
    needs_login: "需要登录", needs_attention: "需要处理", uncertain: "请核对发布结果",
    reviewing: "审核中", published: "已发布", submitted_manually: "人工已发布 · 未核实", withdrawn: "已撤回",
  };
  for (const line of [labels[task.status] || task.status, ...(task.angles || []), task.error].filter(Boolean)) {
    const p = document.createElement("p");
    p.textContent = line;
    area.append(p);
  }
  const link = document.createElement("a");
  link.textContent = "打开对应稿件";
  link.href = state.origin + "/news/?article=" + encodeURIComponent(task.id);
  link.onclick = event => { event.preventDefault(); run(() => openTask(task.id)); };
  area.append(link);
  if (task.status === "uploaded") {
    const retry = document.createElement("button");
    retry.textContent = task.error ? "重试生成" : "已核对，生成三个角度";
    retry.onclick = () => run(async () => {
      await save({ task: await request("retry", { id: task.id }) });
      renderTask();
    });
    area.append(retry);
  }
}

async function send(confirmed) {
  if (!state.token) throw Error("请先连接工作台");
  // Persist an immutable request before the first POST. A lost reply must
  // never allocate another id or silently submit subsequently edited notes.
  const pending = await edit(async excerpts => {
    const saved = (await chrome.storage.local.get("pending")).pending;
    if (confirmed && saved?.id !== confirmed.id) return null;
    if (saved) return saved;
    if (!excerpts.length) throw Error("请先加入素材");
    const item = { id: crypto.randomUUID(), excerpts, origin: state.origin };
    await save({ pending: item });
    return item;
  });
  if (!pending) return;
  if (pending.origin && pending.origin !== state.origin)
    throw Error("请连接原工作台或取消等待后再提交");
  const task = confirmed || await request("capture", { id: pending.id, excerpts: pending.excerpts });
  await edit(async excerpts => {
    if ((await chrome.storage.local.get("pending")).pending?.id !== pending.id) return;
    for (const sent of pending.excerpts) {
      const i = excerpts.findIndex(e => JSON.stringify(e) === JSON.stringify(sent));
      if (i >= 0) excerpts.splice(i, 1);
    }
    await save({ task, pending: null, excerpts });
  });
  renderTask();
  connection("online", "已连接 · " + state.origin);
  message("");
}

$("send").onclick = () => run(send);
$("cancel").onclick = () => run(() => edit(() => save({ pending: null })));
$("pair").onclick = () => run(async () => {
  const origin = localOrigin($("origin").value.trim());
  if (state.pending && origin !== state.origin) throw Error("请先处理原工作台的待确认素材");
  const result = await request("pair", { code: $("code").value.trim() }, origin, origin === state.origin ? state.token : null);
  if (!/^[a-f0-9]{64}$/.test(result.token)) throw Error("配对响应无效");
  await save({ origin, token: result.token, task: origin === state.origin ? state.task || null : null });
  $("code").value = "";
  $("settings").open = false;
  connection("online", "已连接 · " + origin);
  renderTask();
});
$("disconnect").onclick = () => run(async () => {
  try { await request("disconnect"); }
  catch (error) { if (error.status !== 401) throw error; }
  await save({ token: null });
  connection("unpaired", "已解除连接，未提交的素材已保留");
});
$("captureX").onclick = () => run(async () => {
  const sourceId = new URLSearchParams(location.search).get("source");
  const tab = sourceId ? await chrome.tabs.get(Number(sourceId)).catch(() => null) :
    (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab?.url || !/^https:\/\/(x\.com|twitter\.com)\//i.test(tab.url)) throw Error("请在 X 帖子详情页点击扩展，或在页面右键采集");
  $("captureX").disabled = true;
  message("正在展开正文并加载评论…");
  try {
    const result = await chrome.runtime.sendMessage({ action: "capture-x", tabId: tab.id });
    if (!result?.ok) throw Error(result?.error || "采集没有返回结果，请重试");
    message("已采集正文和 " + result.replies + " 条可见评论" +
      (result.completion === "limit" ? "（已达采集上限）" : "") + (result.warning ? "；" + result.warning : ""));
  } finally { $("captureX").disabled = false; }
});
$('captureVideo').onclick = () => run(async () => {
  if (!state.token) throw Error('请先连接工作台');
  const sourceId = new URLSearchParams(location.search).get("source");
  const tab = sourceId ? await chrome.tabs.get(Number(sourceId)).catch(() => null) :
    (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab?.id || !/^https:\/\/(x\.com|twitter\.com)\//i.test(tab.url || '')) throw Error('请切换到 X 原帖详情页');
  $('captureVideo').disabled = true;
  try {
    const [entry] = await chrome.scripting.executeScript({target:{tabId:tab.id},files:['x-video-extract.js']});
    if (!entry?.result) throw Error('未确认原帖；请刷新详情页，或到 DSH 直接导入视频');
    // Adjacent timeline cards do not prove a reply relationship.
    const task = await request('video_capture',{post:entry.result});
    const link = document.createElement('a');
    link.href = state.origin + '/news/?article=' + encodeURIComponent(task.id);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = '打开 DSH，确认或补充视频';
    link.onclick = event => { event.preventDefault(); run(() => openTask(task.id)); };
    $('videoTask').replaceChildren(link);
    message("已保存原帖；未核实评论归属，未下载视频。");
  } finally { $('captureVideo').disabled = false; }
});

async function poll() {
  if (busy || checking) return;
  const ticket = generation;
  checking = true;
  try {
    if (!state.token || !connected()) {
      const response = await fetch(state.origin + "/news/health", {
        redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(4000),
      });
      const info = await response.json().catch(() => ({}));
      if (ticket !== generation) return;
      if (!response.ok || info.plugin !== "zzc-news") {
        connection("offline", "请检查服务地址及 DSH 文章插件，正在自动重连。");
        return;
      }
      if (!state.token) {
        connection("unpaired", "工作台已启动，请配对");
        return;
      }
    }
    await request("ping");
    if (ticket !== generation) return;
    connection("online", "已连接 · " + state.origin);
    if (state.pending) {
      // Only reconcile a lost response automatically. A request that never
      // arrived still requires a deliberate retry, especially after re-pairing.
      const { id } = state.pending;
      const known = await request("status", { id }).catch(e => {
        if (e.status !== 404) throw e;
      });
      if (ticket === generation && known && state.pending?.id === id) await run(() => send(known));
    } else if (state.task) {
      const task = await request("status", { id: state.task.id });
      if (ticket === generation && JSON.stringify(task) !== JSON.stringify(state.task)) {
        await save({ task });
        renderTask();
      }
    }
  } catch (error) {
    if (ticket !== generation) return;
    if (error.status === 401) {
      await save({ token: null });
      connection("unpaired", error.message);
    }
    else if (error.status === 404 && connected()) message("此工作台找不到上次任务，请检查服务地址和数据目录。");
    else connection("offline", "工作台未连接 · 正在自动重连。请双击「文章工作台」或检查地址。");
  } finally { checking = false; }
}
$("refresh").onclick = poll;
(async () => {
  state = await chrome.storage.local.get(null);
  state.origin = localOrigin(state.origin || defaultOrigin);
  state.excerpts ||= [];
  $("origin").value = state.origin;
  $("settings").open = !state.token;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    for (const [key, change] of Object.entries(changes)) state[key] = change.newValue;
    if (changes.excerpts) {
      const active = document.activeElement;
      if (active?.tagName !== "TEXTAREA") renderExcerpts();
      else if (changes.excerpts.newValue.length !== changes.excerpts.oldValue?.length)
        active.addEventListener("blur", renderExcerpts, { once: true });
    }
    if (changes.task) renderTask();
    if (changes.origin || changes.token) generation++;
    if (changes.origin) $("origin").value = state.origin;
    if (changes.captureError?.newValue) message(changes.captureError.newValue);
    if (changes.captureNotice?.newValue) message("已采集 " + changes.captureNotice.newValue);
    controls();
  });
  renderExcerpts();
  renderTask();
  await poll();
  setInterval(poll, 3000);
})().catch(error => message(error.message));
