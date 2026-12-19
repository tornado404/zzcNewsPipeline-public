import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createWorkbench} from '../src/api.mjs';
const url='https://x.com/example/status/123';
const image='https://pbs.twimg.com/media/Test?format=png';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWb0AAAAASUVORK5CYII=','base64');
const x={author:'作者',completion:'settled',blocks:[{type:'paragraph',text:'头段'},{type:'image',url:image,text:'配图'},{type:'heading',text:'结尾'}],replies:[{author:'读者',text:'评论正文',url:'https://x.com/example/status/124'}]};
test('X source persists image bytes and exact inline ordering, no model called', async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'x-source-'));
  let hits=0;
  const app=createWorkbench({root,creative:{async createAngles(){throw Error('should not call');}},
    fetchXImage: async (url,opts)=>{ hits++;assert.equal(opts.redirect,'error'); assert.match(url,/^https:\/\/pbs\.twimg\.com\/media\//);return new Response(png,{headers:{'Content-Type':'image/png'}}); }});
  const id=randomUUID();
  const e={title:'长文章',text:'头段及结尾',url,capturedAt:new Date().toISOString(),note:'',x};
  try{
    assert.equal((await app.capture({id,excerpts:[e]})).status,'uploaded');
    await app.capture({id,excerpts:[e]}); assert.equal(hits,1);
    assert.equal((await app.dispatch('get',{id})).hasXSource,true);
    const result=await app.dispatch('x_source',{id});
    const br=result.items[0].blocks;
    assert.deepEqual(br.map(b=>b.type),['paragraph','image','heading']);
    assert.equal(result.items[0].replies[0].text,'评论正文');
    assert.equal((await app.dispatch('source_image',{id,imageId:br[1].id})).dataUrl,'data:image/png;base64,'+png.toString('base64'));
    await assert.rejects(app.capture({id:randomUUID(),excerpts:[{...e,x:{...x,blocks:[{type:'image',url:'https://127.0.0.1/media/test'}]}}]}),/链接无效/);
    assert.equal(hits,1);
  } finally { await rm(root,{recursive:true,force:true});}
});
