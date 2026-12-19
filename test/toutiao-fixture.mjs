// A loopback-only creator site for the browser acceptance test. All submissions
// stay in this process. It mimics the visible editor, upload and work-list UI.
import http from "node:http";
const escape = (s) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export async function fixtureSite() {
  const works = [];
  const server = http.createServer(async (req, res) => {
    const header =
      '<meta charset="utf-8"><span class="auth-avatar-name">验收测试账号</span>';
    const route = req.url.split("?")[0];
    if (req.method === "POST" && route === "/submit") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const work = JSON.parse(body);
      if (!work.title || !work.body || !work.image) {
        res.writeHead(422).end();
        return;
      }
      works.push({ ...work, id: String(100000001 + works.length) });
      res.writeHead(200).end("ok");
      return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (route.endsWith("/graphic/publish")) {
      res.end(
        '<meta charset="utf-8">' +
          `<textarea placeholder="请输入标题"></textarea>
        <div class="ProseMirror" style="min-height:100px" contenteditable="true" role="textbox"></div>
        <div class="article-cover-images-wrap"><label>选择封面<input type="file" accept="image/*"></label></div>
        <button class="publish-btn-last">预览并发布</button>
        <dialog class="byte-modal"><button class="byte-btn-primary">确认发布</button></dialog>
        <script>
        const editor=document.querySelector('.ProseMirror');
        editor.onpaste=event=>{const file=event.clipboardData.files[0];if(file){event.preventDefault();const img=new Image();img.src=URL.createObjectURL(file);img.alt=file.name;
          const range=getSelection().getRangeAt(0);
          range.insertNode(img);}};
        const input=document.querySelector('input');
        input.onchange=()=>{const img=new Image();img.src=URL.createObjectURL(input.files[0]);input.parentNode.append(img);};
        document.querySelector('.publish-btn-last').onclick=()=>document.querySelector('dialog').showModal();
        document.querySelector('.byte-btn-primary').onclick=async()=>{
          const out=await fetch('/submit',{method:'POST',body:JSON.stringify({title:document.querySelector('textarea').value,
            body:editor.innerText, html:editor.innerHTML, image:input.files[0]?.name})});
          if(out.ok)location.href='/profile_v4/graphic/articles';
        };</script>`,
      );
    } else {
      res.end(
        header +
          '<h1>作品管理</h1><ul class="article-list">' +
          works
            .map(
              (w) =>
                '<li class="article-item"><a class="article-title" href="/article/' +
                w.id +
                '">' +
                escape(w.title) +
                '</a> <span class="status">审核中</span></li>',
            )
            .join("") +
          "</ul>",
      );
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: "http://127.0.0.1:" + server.address().port,
    works,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
