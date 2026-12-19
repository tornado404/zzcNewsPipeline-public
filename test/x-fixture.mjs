export const compose = "https://x.com/compose/articles";
export const editor = `
<a data-testid="AppTabBar_Profile_Link" href="/tester">Profile</a>
<main><button aria-label="create" onclick="openEditor()">Write</button>
<section hidden>
<input type="file" accept="image/png" data-testid="fileInput">
<button hidden data-testid="applyButton" onclick="applyCover(this)">Apply</button>
<img width="500">
<textarea maxlength="100" placeholder="Add a title"></textarea>
<div data-testid="composer" contenteditable="true"></div>
<button onclick="document.querySelector('dialog').showModal()">Publish</button>
</section></main>
<dialog><button onclick="publishDraft()">Publish</button></dialog>
<script>
function openEditor(){
  history.pushState(null,'','/compose/articles/edit/123');
  document.querySelector('section').hidden=false;
}
const composer=document.querySelector('[contenteditable]');
composer.onpaste=async e=>{
  e.preventDefault();
  const file=e.clipboardData.files[0];
  if(!file){
    composer.replaceChildren(...e.clipboardData.getData('text/plain').split(/\\n+/).map(line=>{
      const p=document.createElement('p');p.textContent=line;return p;
    }));
    return;
  }
  const range=getSelection().getRangeAt(0).cloneRange();
  const result=await fetch('/mock-upload/'+file.name,{method:"POST",body:file});
  const img=new Image();
  img.src=await result.text();
  range.insertNode(img);
};
const input=document.querySelector('input');
input.onchange=()=>document.querySelector('[data-testid=applyButton]').hidden=false;
function applyCover(button){
  document.querySelector('img').src=URL.createObjectURL(input.files[0]);
  setTimeout(() => {
    document.querySelector('img').src="https://pbs.twimg.com/media/saved.png";
  }, 1400);
  button.hidden=true;
}
function publishDraft(){
  document.querySelector('dialog').close();
  window.posted({html:composer.innerHTML,title:document.querySelector('textarea').value,body:document.querySelector('[contenteditable]').innerText,bytes:input.files[0].size});
}
</script>`;

// Browser requests stay inside the test. Serve the actual uploaded bytes so
// a repeated cover or a swapped file cannot pass just by using the right name.
export async function mockXMedia(context, cover) {
  const files = new Map([["saved.png", cover]]);
  await context.route("https://x.com/mock-upload/*", async route => {
    const request = route.request();
    const name = new URL(request.url()).pathname.split("/").at(-1);
    files.set(name, request.postDataBuffer());
    await route.fulfill({ body: "https://pbs.twimg.com/media/" + name });
  });
  await context.route("https://pbs.twimg.com/media/*", route => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1);
    const body = files.get(name);
    if (!body) return route.abort();
    return route.fulfill({ contentType: "image/png", body });
  });
  return files;
}
