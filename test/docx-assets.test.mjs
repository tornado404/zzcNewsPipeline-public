import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createWorkbench } from "../src/api.mjs";

test("DOCX imports original body images and refuses to publish them through a single-image adapter",async(t)=>{
 const root=await mkdtemp(path.join(tmpdir(),"zzc-original-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const file=path.join(root,"source.docx");
 execFileSync("python3",["-c",`
import zipfile,sys,base64
with zipfile.ZipFile(sys.argv[1],"w") as z:
 z.writestr("word/document.xml",'''<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>前言</w:t></w:r></w:p><w:p><w:r><w:drawing><a:blip r:embed="img1"/></w:drawing></w:r></w:p><w:p><w:r><w:t>图 1：原始截图</w:t></w:r></w:p><w:p><w:r><w:t>正文</w:t></w:r></w:p></w:body></w:document>''')
 z.writestr("word/_rels/document.xml.rels",'<Relationships><Relationship Id="img1" Target="media/one.png"/></Relationships>')
 z.writestr("word/media/one.png",base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAO30EQVR42mP8/x8AAwMCAO+kL+cAAAAASUVORK5CYII="))
`,file]);
 let forwarded;
 let called=0;
 const app=createWorkbench({root,creative:{
  async createAngles(){return ["甲","乙","丙"];},
  async createDraft({sourceImages}){forwarded=sourceImages;return {title:"带图稿",paragraphs:["第一段","第二段"],image:Buffer.from("not used"),imageType:"image/png"};}
 },publisher:{async publish(){called++;}}});
 let d=await app.dispatch("upload",{filename:"原文.docx",base64:(await readFile(file)).toString("base64")});
 const id=d.id;
 assert.equal(d.sourceImages.length,1);
 const [{id:imageId,caption,paragraph}]=d.sourceImages;
 assert.equal(caption,"图 1：原始截图"); assert.equal(paragraph,2);
 await app.dispatch("angles",{id});
 d=await app.dispatch("generate",{id,angleIndex:0,style:"科普解读"});
 assert.deepEqual(forwarded.map(x=>x.id),[imageId]);
 assert.deepEqual(d.versions.at(-1).bodyImages,[{id:imageId,after:null}]);
 assert.match((await app.dispatch("source_image",{id,imageId})).dataUrl,/^data:image\/png;base64,/);
 await assert.rejects(app.dispatch("publish",{id,version:1}),/尚未定位/);
 d=await app.dispatch("place_source_images",{id,version:1,placements:[{id:imageId,after:1}],coverImageId:imageId});
 assert.deepEqual(d.versions.at(-1).bodyImages,[{id:imageId,after:1}]);
 assert.equal(d.versions.at(-1).coverImageId,imageId);
 assert.match(d.versions.at(-1).blockHtml[1],/第二段/);
 await assert.rejects(app.dispatch("publish",{id,version:2}),/不能核对多张原图/);
 assert.equal(called,0);
});
