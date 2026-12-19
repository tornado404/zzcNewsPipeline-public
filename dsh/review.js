function node(tag, value, cls) {
  const el = document.createElement(tag);
  if (value != null) el.textContent = value;
  if (cls) el.className = cls;
  return el;
}

const date = (v) => new Date(v.createdAt).toLocaleString("zh-CN", { hour12: false });

function chooser(label, versions, current, onChange, describe) {
  const wrapper = node("label", label, "review-select");
  const input = node("select");
  input.setAttribute("aria-label", label);
  for (const v of versions) {
    const name = describe(v);
    input.append(new Option(name, String(v.version), false, v.version === current));
  }
  input.onchange = () => onChange(Number(input.value));
  wrapper.append(input);
  return wrapper;
}

function markup(html) {
  const body = node("div", null, "markdown");
  // The server renders these strings with raw HTML and remote images disabled.
  body.innerHTML = html;
  return body;
}

function illustration(v, image, entry, slide) {
  const img = node("img", null, "illustration");
  img.alt = slide ? v.title + " · 轮播第 " + slide + " 张" : entry ? v.title + " · 第 " + entry.after + " 段配图" : v.title + " · 封面";
  const frame = node("figure", null, "review-figure");
  frame.append(img);
  if (entry) frame.dataset.imageId = entry.id;
  const caption = node("figcaption", slide ? (slide === 1 ? "轮播 1 · 首图" : "轮播 " + slide) : entry ? "第 " + entry.after + " 段后" : "封面", "muted");
  const download = node("a", "下载");
  caption.append(" · ",download);
  frame.append(caption);
  image(v,entry?.id).then((src) => {
    img.src = download.href = src;
    download.download = (entry?.id || "cover")+"-v"+v.version+(src.startsWith("data:image/png")?".png":".jpg");
  }).catch(() => {
    frame.replaceChildren(node("figcaption", "配图加载失败，请刷新后重试。", "error"));
  });
  return frame;
}

function wordFigure(entry, sourceImage) {
  const fig = node("figure", null, "review-figure");
  fig.dataset.imageId = entry.id;
  const img = node("img", null, "illustration");
  img.alt = entry.caption || "来源原图";
  img.loading = "lazy";
  fig.append(img);
  if (entry.caption) fig.append(node("figcaption", entry.caption, "muted"));
  sourceImage(entry.id).then(src => { img.src = src; }).catch(() => {
    img.replaceWith(node("p", "来源原图加载失败，不应提交。", "error"));
  });
  return fig;
}

function snapshot(v, image, sources, sourceImage, channel) {
  const card = node("article", null, "review-paper");
  card.append(node("span", channel === "xiaohongshu" ? "图文笔记预览" : channel === "x" ? "英文长文预览" : "文章预览", "paper-label"), node("h1", v.title));
  if (channel === "xiaohongshu") {
    card.append(illustration(v, image, undefined, 1));
    for (const [index, entry] of [...(v.illustrations || [])].sort((a,b)=>a.after-b.after).entries())
      card.append(illustration(v, image, entry, index+2));
    const body = node("div", null, "x-body");
    for (const paragraph of v.paragraphs) body.append(node("p",paragraph));
    card.append(body);
    return card;
  }
  const byId = new Map(sources.map(x => [x.id, x]));
  if (channel === "x") card.lang = "en";
  const sourceCover=byId.get(v.coverImageId);
  card.append(sourceCover ? wordFigure(sourceCover,sourceImage) : illustration(v,image));
  if (channel !== "x" && !v.bodyImages?.length && !v.illustrations?.length) {
    card.append(markup(v.bodyHtml));
    return card;
  }
  const body = node("div", null, channel==="x"?"x-body":"markdown");
  const originals = v.bodyImages || [];
  const pending = originals.filter(x => !Number.isInteger(x.after));
  for (let i=0;i<=v.paragraphs.length;i++) {
    if(i) {
      if(channel==="x") body.append(node("p",v.paragraphs[i-1]));
      else body.append(...markup(v.blockHtml[i-1]).childNodes);
    }
    for (const x of originals.filter(x=>x.after===i))
      if(byId.has(x.id)) body.append(wordFigure(byId.get(x.id),sourceImage));
    for (const x of v.illustrations || [])
      if (x.after===i) body.append(illustration(v,image,x));
  }
  if (pending.length) {
    const placement = node("section", null, "diff-block removed");
    placement.append(node("h3", pending.length + " 张 来源原图待定位（不会自动丢弃）"));
    for (const x of pending) if (byId.has(x.id)) placement.append(wordFigure(byId.get(x.id), sourceImage));
    body.append(placement);
  }
  card.append(body);
  return card;
}

function diffBlock(kind, label, content) {
  const block = node("section", null, "diff-block " + kind);
  block.append(node("h3", label), content);
  return block;
}

async function showDiff(panel, base, v, compare, image) {
  const result = node("div", null, "review-diff");
  result.append(node("p", "正在比较两个版本…", "muted"));
  result.setAttribute("aria-live", "polite");
  panel.append(result);
  try {
    const delta = await compare(base.version, v.version);
    result.replaceChildren();
    const count = (kind) => delta.changes.filter((c) => c.kind === kind)
      .reduce((sum, c) => sum + c.count, 0);
    const summary = [
      delta.titleChanged ? "标题有改动" : "标题未变",
      "正文：−" + count("removed") + " / +" + count("added") + " 段",
      delta.imageChanged ? "封面有改动" : "封面未变",
      ...(delta.sourceImagesChanged ? ["正文原图有变化"] : []),
      ...(delta.illustrationsChanged ? ["正文配图或位置有变化"] : []),
    ];
    result.append(node("p", summary.join(" · "), "diff-summary"));
    if (delta.titleChanged) {
      result.append(
        diffBlock("removed", "− v" + base.version + " 标题", node("p", base.title)),
        diffBlock("added", "+ v" + v.version + " 标题", node("p", v.title)),
      );
    }
    for (const c of delta.changes) {
      const added = c.kind === "added";
      const end = c.start + c.count - 1;
      const range = end === c.start ? String(c.start) : c.start + "–" + end;
      result.append(diffBlock(
        c.kind,
        (added ? "+ v" + v.version + " 新增" : "− v" + base.version + " 移除") + " · 第 " + range + " 段",
        markup(c.html),
      ));
    }
    if (delta.illustrationsChanged) {
      const grid = node("div",null,"image-compare");
      for(const item of [base,v]){
        const figures=node("div");
        for(const picture of item.illustrations || []) figures.append(illustration(item,image,picture));
        grid.append(diffBlock(item===base?"removed":"added","v"+item.version+" 正文配图",figures));
      }
      result.append(grid);
    }
    if (delta.imageChanged) {
      const grid = node("div", null, "image-compare");
      grid.append(
        diffBlock("removed", "v" + base.version + " 配图", illustration(base, image)),
        diffBlock("added", "v" + v.version + " 配图", illustration(v, image)),
      );
      result.append(grid);
    }
  } catch (error) {
    result.replaceChildren(node("p", error.message, "error"));
  }
}

export function createReview({ article, state, image, sourceImage, compare, editor, actions }) {
  const root = node("section", null, "review");
  const versions = article.versions;
  const latest = versions.at(-1);
  const actionPanel = actions();
  const rail = node("aside", null, "editorial-rail");
  rail.setAttribute("aria-label", "稿件操作");
  const tools = node("div", null, "review-tools");
  const revision = actionPanel?.querySelector(".revision-tools"), publishing = actionPanel?.querySelector(".publishing-tools");
  let workflow;
  let focusMode;
  if (revision && publishing) {
    workflow = node("div", null, "workflow-steps");
    workflow.setAttribute("role","group");
    workflow.setAttribute("aria-label","稿件工作流程");
    function step(tag, number, label, detail) {
      const item = node(tag, null, "workflow-step");
      const count = node("span",number,"step-number");
      const name = node("span",null,"step-caption");
      name.append(node("strong",label),node("small",detail));
      if(tag==="button") {
        item.type = "button";
        item.setAttribute("aria-label", label==="审稿"?"修改":label);
      }
      count.setAttribute("aria-hidden","true");
      item.append(count,name);
      return item;
    }
    const topic = step("div","✓","选题","已确定共享角度");
    const revise = step("button","02","审稿","预览、核对、调整");
    const publish = step("button","03","发布","勾选渠道，确认版本");
    workflow.append(topic,revise,publish);
    const heading = node("h2");
    heading.tabIndex = -1;
    const context = node("p",null,"task-description");
    const key = node("span",null,"task-index");
    const front = node("div",null,"task-heading");
    front.append(key,heading,context);
    function toggle(publishingMode) {
      state.publish = publishingMode;
      revise.setAttribute("aria-pressed",String(!publishingMode));
      publish.setAttribute("aria-pressed",String(publishingMode));
      revision.hidden = publishingMode;
      publishing.hidden = !publishingMode;
      if (editor) editor.hidden = publishingMode;
      tools.dataset.mode = publishingMode ? "publish" : "revise";
      key.textContent = publishingMode ? "发布检查" : "审稿操作";
      heading.textContent = publishingMode ? "发布到多平台" : "调整这篇稿件";
      context.textContent = publishingMode
        ? "勾选平台后，核对版本再提交。"
        : "提交修改意见后生成新版本，不影响原稿。";
    }
    toggle(!!state.publish);
    focusMode = () => {
      heading.focus({preventScroll:true});
      rail.scrollIntoView({block:"start"});
    };
    const choose = (mode) => {
      toggle(mode);
      if (matchMedia("(max-width:940px)").matches) focusMode();
    };
    revise.onclick = () => choose(false);
    publish.onclick = () => choose(true);
    tools.append(front,actionPanel);
    if (editor) tools.append(editor);
    rail.append(tools);
  } else if(actionPanel) {
    tools.append(node("h2","发布状态"), actionPanel);
    rail.append(tools);
  }
  function redraw() {
    const v = versions.find((x) => x.version === state.version) ?? latest;
    const older = versions.filter((x) => x.version < v.version).reverse();
    const base = older.find((x) => x.version === state.base) ?? older[0];
    if (!base) state.compare = false;
    root.replaceChildren();
    const toolbar = node("div", null, "review-toolbar");
    const banner = node("div", null, "review-banner");
    banner.append(
      node("strong", "v" + v.version, "version-badge"),
      node("span", article.channel === "xiaohongshu"
        ? "轮播 " + (1 + (v.illustrations?.length || 0)) + " 张 · 首图在前"
        : "封面 1 张 · 正文插图 " + ((v.illustrations?.length || 0)+(v.bodyImages?.length || 0))+" 张"),
      node("span", v === latest ? "当前版本" : "历史版本"),
    );
    const controls = node("div", null, "review-controls");
    controls.append(chooser("查看版本", [...versions].reverse(), v.version, (value) => {
      state.version = value === latest.version ? undefined : value;
      state.base = undefined;
      redraw();
    }, (x) => "v" + x.version + (x === latest ? " · 最新" : "")));
    if (base) {
      const compareButton = node("button", state.compare ? "返回预览" : "对照版本");
      compareButton.onclick = () => {
        state.compare = !state.compare;
        redraw();
      };
      controls.append(compareButton);
    }
    toolbar.append(banner, controls);
    const time = node("time", date(v));
    time.dateTime = v.createdAt;
    const note = node("div", null, "review-note");
    note.append(time, node("span", v.instruction ? "修改意见：" + v.instruction : "初稿"));
    if(workflow && v === latest && !(state.compare && base)) root.append(workflow);
    root.append(toolbar);
    if(v.instruction) {
      const history = node("details", null, "review-history");
      history.append(node("summary","查看本版修改意见"), note);
      root.append(history);
    }
    if (state.compare && base) {
      const filters = node("div", null, "review-controls compare-filter");
      filters.append(chooser("对照基准", older, base.version, (value) => {
        state.base = value;
        redraw();
      }, (x) => "v" + x.version));
      filters.append(node("span", "→ v" + v.version, "muted"));
      root.append(filters);
      void showDiff(root, base, v, compare, image);
    } else {
      const layout = node("div", null, "review-layout");
      layout.append(snapshot(v, image, article.sourceImages || [], sourceImage, article.channel));
      if (v === latest && actionPanel) {
        layout.append(rail);
        if(revision && publishing) {
          const jump = node("button","审稿与发布 ↓","jump-tools");
          jump.onclick = () => {
            focusMode();
          };
          controls.append(jump);
        }
      }
      root.append(layout);
      if (v !== latest) root.append(node("p", "历史版本只读。切回最新版本才能修改或发布。", "muted"));
    }
  }
  redraw();
  return root;
}
